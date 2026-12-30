#if os(iOS)
import CCCCCompanionCore
import Combine
import Foundation
import WebKit

enum ChetProblem: String, LocalizedError {
    case login, unavailable, update, busy, stopped, microphone, voice, audio, missing, invalid, connection
    case voiceTimeout, voiceBridge, voiceLogin, voiceLimit, noInput, audioUpload, callDisconnected
    var errorDescription: String? { L10n.t("chet.error." + rawValue) }

    static func describe(_ error: any Error) -> String {
        ((error as? Self) ?? .connection).localizedDescription
    }
}

private final class ChetNetworkPolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// Chet requires the workspace's administrator login. Pairing alone never grants it.
final class ChetClient: ObservableObject, Sendable {
    let endpoint: ChetEndpoint
    private let session: URLSession

    init(endpoint: ChetEndpoint) {
        self.endpoint = endpoint
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 25
        session = URLSession(configuration: configuration, delegate: ChetNetworkPolicy(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    // Only WebKit's cookie store needs the UI actor. Decode history and status off it.
    @MainActor private func request(_ path: String, query: [URLQueryItem] = [], socket: Bool = false) async throws -> URLRequest {
        guard let url = endpoint.url(path: path, query: query, socket: socket) else { throw ChetProblem.invalid }
        var request = URLRequest(url: url)
        request.setValue(endpoint.origin, forHTTPHeaderField: "Origin")
        let jar = WKWebsiteDataStore.default().httpCookieStore
        let cookies = await jar.allCookies().filter { cookie in
            cookie.name == endpoint.cookieName && cookie.domain.lowercased() == endpoint.base.host?.lowercased()
                && cookie.path == "/" && cookie.isHTTPOnly
                && (!cookie.isSecure || endpoint.base.scheme == "https")
                && (cookie.expiresDate.map { $0 > Date() } ?? true)
        }
        if !cookies.isEmpty {
            for (key, value) in HTTPCookie.requestHeaderFields(with: cookies) {
                request.setValue(value, forHTTPHeaderField: key)
            }
        }
        return request
    }

    func socket(_ path: String) async throws -> URLSessionWebSocketTask {
        let upgrade = try await request(path, socket: true)
        try Task.checkCancellation()
        let socket = session.webSocketTask(with: upgrade)
        socket.maximumMessageSize = 256 * 1024
        return socket
    }

    @discardableResult
    func perform(_ path: String, method: String = "GET", body: JSONValue? = nil,
                 query: [URLQueryItem] = []) async throws -> JSONValue {
        var req = try await request(path, query: query)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = try JSONEncoder().encode(body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw ChetProblem.connection }
        let payload = try? JSONDecoder().decode(JSONValue.self, from: data)
        if (200...299).contains(http.statusCode), payload?["ok"]?.boolValue == true,
           let result = payload?["result"] { return result }
        switch payload?["error"]?["code"]?.stringValue {
        case "codex_voice_realtime_auth_failed": throw ChetProblem.voiceLogin
        case "codex_voice_realtime_rate_limited": throw ChetProblem.voiceLimit
        case "codex_voice_realtime_timeout", "codex_voice_analyst_start_timeout": throw ChetProblem.voiceTimeout
        case "codex_voice_realtime_connection_failed": throw ChetProblem.voiceBridge
        case "codex_voice_setup_failed", "codex_voice_realtime_rejected": throw ChetProblem.voice
        case "codex_voice_recording_busy", "codex_voice_dictation_busy": throw ChetProblem.busy
        case "chet_stopped", "chet_manually_stopped": throw ChetProblem.stopped
        case "chet_not_found": throw ChetProblem.missing
        case "chet_name_taken", "chet_invalid", "codex_voice_settings_invalid", "invalid_args": throw ChetProblem.invalid
        case "codex_voice_busy", "recording_busy": throw ChetProblem.busy
        default: break
        }
        switch http.statusCode {
        case 401, 403: throw ChetProblem.login
        case 404, 405: throw ChetProblem.update
        case 409: throw ChetProblem.busy
        case 400, 422:
            if query.contains(where: { $0.name == "after" }) { throw ChetProblem.invalid }
            throw ChetProblem.unavailable
        default: throw ChetProblem.unavailable
        }
    }

    func supportsCodexVoice() async -> Bool {
        guard let host = ChetAddress(hostID: endpoint.hostID, chetID: nil),
              let active = try? await perform(host.calls + "/active") else { return false }
        return host.supportsCodexVoice(active)
    }

    func profiles() async throws -> [ChetProfile] {
        let result = try await perform("/api/v1/chets")
        guard result["chets"]?.arrayValue != nil else { throw ChetProblem.update }
        return ChetProfile.list(hostID: endpoint.hostID, result: result)
    }

    func create(_ name: String, runtime: String) async throws {
        var settings: [String: JSONValue] = ["runtime": .string(runtime)]
        if runtime == "antigravity" { settings["runtime_mode"] = .string("acp") }
        try await perform("/api/v1/chets", method: "POST", body: .object([
            "name": .string(name), "settings": .object(settings)
        ]))
    }

    func history(_ address: ChetAddress, limit: Int = 60, before: String? = nil,
                 after: String? = nil) async throws -> ChetHistoryPage {
        guard address.hostID == endpoint.hostID, before == nil || after == nil else { throw ChetProblem.invalid }
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        if let after { query.append(URLQueryItem(name: "after", value: after)) }
        let result = try await perform(address.prefix + "/chet/history", query: query)
        guard result["records"]?.arrayValue != nil else { throw ChetProblem.update }
        return ChetHistoryPage(result, following: after)
    }

    func briefings(_ address: ChetAddress) async throws -> [ChetBriefing] {
        guard address.hostID == endpoint.hostID else { throw ChetProblem.invalid }
        let result = try await perform(address.prefix + "/chet/personal/briefings")
        return ChetBriefing.read(result, for: address)
    }

    func send(_ text: String, id: UUID, to address: ChetAddress) async throws {
        guard address.hostID == endpoint.hostID else { throw ChetProblem.invalid }
        let result = try await perform(address.prefix + "/chet/inputs", method: "POST", body: .object([
            "id": .string(id.uuidString.lowercased()),
            "request": .object(["text": .string(text), "context": .null])
        ]))
        guard ["inserted", "existing"].contains(result["registration"]?.stringValue ?? "") else {
            throw ChetProblem.unavailable
        }
    }
}
#endif
