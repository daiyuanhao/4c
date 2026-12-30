#if os(iOS)
import CCCCCompanionCore
import Combine
import Foundation

enum ChetProblem: String, LocalizedError {
    case login, unavailable, update, busy, stopped, microphone, voice, audio, missing, invalid, connection, sourceUnavailable
    case voiceTimeout, voiceBridge, voiceLogin, voiceLimit, noInput, audioUpload, callDisconnected
    case runtimeMissing, modelsUnavailable
    var errorDescription: String? {
        if self == .runtimeMissing { return NativeWorkspaceStrings.t("runtime.notInstalled") }
        if self == .modelsUnavailable { return NativeWorkspaceStrings.t("runtime.modelsUnavailable") }
        return self == .sourceUnavailable ? NativeWorkspaceStrings.t("chet.sourceUnavailable") : L10n.t("chet.error." + rawValue)
    }

    static func describe(_ error: any Error) -> String {
        ((error as? Self) ?? .connection).localizedDescription
    }
}

struct ThreadChangeRequiresConfirmation: Error {}

/// All transports use the host's native administrator login, including voice.
final class ChetClient: ObservableObject, Sendable {
    let workspace: NativeWorkspaceClient
    var hostID: String { workspace.hostID }

    init(client: NativeWorkspaceClient) {
        workspace = client
    }

    func socket(_ path: String) async throws -> URLSessionWebSocketTask {
        do {
            let socket = try await workspace.socket(path)
            socket.maximumMessageSize = 256 * 1024
            return socket
        } catch let error as WorkspaceError { try mapError(error) }
    }

    @discardableResult
    func perform(_ path: String, method: String = "GET", body: JSONValue? = nil,
                 query: [URLQueryItem] = []) async throws -> JSONValue {
        do {
            try Task.checkCancellation()
            return try await workspace.perform(path, method: method, body: body, query: query)
        } catch let error as WorkspaceError {
            if error.status == 409 && error.code == "codex_voice_settings_busy" && method == "PATCH" {
                throw ThreadChangeRequiresConfirmation()
            }
            try mapError(error, cursor: query.contains { $0.name == "after" })
        }
    }

    func mapError(_ error: WorkspaceError, cursor: Bool = false) throws -> Never {
        switch error.code {
        case "runtime_not_installed": throw ChetProblem.runtimeMissing
        case "runtime_models_unsupported", "runtime_models_unavailable": throw ChetProblem.modelsUnavailable
        case "codex_voice_realtime_auth_failed": throw ChetProblem.voiceLogin
        case "codex_voice_realtime_rate_limited": throw ChetProblem.voiceLimit
        case "codex_voice_realtime_timeout", "codex_voice_analyst_start_timeout": throw ChetProblem.voiceTimeout
        case "codex_voice_realtime_connection_failed": throw ChetProblem.voiceBridge
        case "codex_voice_setup_failed", "codex_voice_realtime_rejected": throw ChetProblem.voice
        case "codex_voice_recording_busy", "codex_voice_dictation_busy": throw ChetProblem.busy
        case "chet_stopped", "chet_manually_stopped": throw ChetProblem.stopped
        case "group_clone_source_remote", "group_clone_source_unsupported", "group_clone_source_missing":
            throw ChetProblem.sourceUnavailable
        case "chet_not_found", "chet_session_archived", "chet_session_not_found", "group_clone_not_found", "group_not_found": throw ChetProblem.missing
        case "chet_name_taken", "chet_invalid", "codex_voice_settings_invalid", "invalid_args": throw ChetProblem.invalid
        case "codex_voice_busy", "recording_busy": throw ChetProblem.busy
        default: break
        }
        switch error.status {
        case 401, 403: throw ChetProblem.login
        case 404, 405: throw ChetProblem.update
        case 409: throw ChetProblem.busy
        case 400, 422:
            if cursor { throw ChetProblem.invalid }
            throw ChetProblem.unavailable
        default: throw ChetProblem.unavailable
        }
    }

    func supportsCodexVoice() async -> Bool {
        guard let host = ChetAddress(hostID: hostID, chetID: nil),
              let active = try? await perform(host.calls + "/active") else { return false }
        return host.supportsCodexVoice(active)
    }

    func profiles() async throws -> [ChetProfile] {
        let result = try await perform("/api/v1/chets")
        guard result["chets"]?.arrayValue != nil else { throw ChetProblem.update }
        return ChetProfile.list(hostID: hostID, result: result)
    }

    func create(_ name: String, runtime: String) async throws {
        var settings: [String: JSONValue] = ["runtime": .string(runtime)]
        if runtime == "antigravity" { settings["runtime_mode"] = .string("acp") }
        try await perform("/api/v1/chets", method: "POST", body: .object([
            "name": .string(name), "settings": .object(settings)
        ]))
    }

    func history(_ address: ChetAddress, limit: Int = 60) async throws -> ChetHistoryPage {
        try await page(.init(main: address), limit: limit).page
    }

    func briefings(_ address: ChetAddress) async throws -> [ChetBriefing] {
        guard address.hostID == hostID else { throw ChetProblem.invalid }
        let result = try await perform(address.prefix + "/chet/personal/briefings")
        return ChetBriefing.read(result, for: address)
    }

}
#endif
