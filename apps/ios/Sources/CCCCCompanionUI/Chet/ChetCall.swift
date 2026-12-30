#if os(iOS)
import AVFoundation
import CCCCCompanionCore
import Observation

/// A call never changes host, Chet or generation, including while it is connecting.
@MainActor @Observable
final class ChetCall: Identifiable {
    let id = UUID()
    let profile: ChetProfile
    private let client: ChetClient
    private let audio = ChetAudio()
    private(set) var connectedAt: Date?
    private(set) var ended = false
    private(set) var muted = false
    private(set) var speaker = false
    private(set) var caption = ""
    private(set) var speaking = false
    private(set) var silentInput = false
    private(set) var error: ChetProblem?
    private(set) var level = 0.0
    @ObservationIgnored private var events: URLSessionWebSocketTask?
    @ObservationIgnored private var media: URLSessionWebSocketTask?
    @ObservationIgnored private var resource: String?
    @ObservationIgnored private var jobs: [Task<Void, Never>] = []
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var started = false
    @ObservationIgnored private var savedTurns = Set<String>()
    @ObservationIgnored private var lastMeter = Date.distantPast
    @ObservationIgnored private var inputWatch = ChetMicrophoneWatch(now: ProcessInfo.processInfo.systemUptime)

    init(profile: ChetProfile, client: ChetClient) {
        self.profile = profile
        self.client = client
    }

    func start() async {
        let address = profile.id
        guard !started, !ended else { return }
        guard address.hostID == client.endpoint.hostID else { stop(.invalid); return }
        started = true
        do {
            let active = try await client.perform(address.calls + "/active")
            guard address.accepts(active) else { throw ChetProblem.update }
            guard active["call"] == .null else { throw ChetProblem.busy }
            guard address.supportsCodexVoice(active) else { throw ChetProblem.voice }
            guard !ended else { return }
            guard await AVAudioApplication.requestRecordPermission() else { throw ChetProblem.microphone }
            guard !ended else { return }
            let result = try await client.perform(address.calls, method: "POST", body: .object([
                "client_session_id": .string(id.uuidString), "provider": .string("codex"),
                "transport": .string("bridge")
            ]))
            guard address.accepts(result), let call = result["call"],
                  let generation = call["generation"]?.stringValue, let path = address.call(generation)
            else { throw ChetProblem.update }
            if ended {
                _ = try? await client.perform(path, method: "DELETE")
                return
            }
            resource = path
            guard call["mode"]?.stringValue == "assistant", call["transport"]?.stringValue == "bridge"
            else { throw ChetProblem.update }
            timeout = Task { [weak self] in
                try? await Task.sleep(for: .seconds(24))
                if !Task.isCancelled { self?.stop(.voiceTimeout) }
            }
            let control = try await client.socket(path + "/events")
            guard !ended else { control.cancel(); return }
            events = control
            control.resume()
            let ready = try await Self.readJSON(control)
            guard ready["type"]?.stringValue == "ready",
                  ready["call"]?["generation"]?.stringValue == generation,
                  ready["call"]?["connected"]?.boolValue == true else { throw ChetProblem.connection }

            let bridge = try await client.socket(path + "/media")
            guard !ended else { bridge.cancel(); return }
            media = bridge
            bridge.resume()
            let connected = try await Self.readJSON(bridge)
            guard connected["type"]?.stringValue == "cccc.bridge_ready" else { throw Self.bridgeError(connected) }
            guard !ended else { return }
            let input: AsyncStream<Data>
            do { input = try audio.start() } catch { throw (error as? ChetProblem) ?? .audio }
            timeout?.cancel()
            connectedAt = Date()
            inputWatch = ChetMicrophoneWatch(now: ProcessInfo.processInfo.systemUptime)
            run { [weak self] in
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(1))
                    guard let self, !self.ended else { return }
                    try self.checkInput()
                }
            }
            run {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(15))
                    try await Self.send(.object(["type": .string("heartbeat")]), on: control)
                }
            }
            run { [weak self] in
                for await frame in input {
                    guard let self, !self.ended, !Task.isCancelled else { break }
                    guard !self.muted else { continue }
                    self.inputWatch.sending(frame, now: ProcessInfo.processInfo.systemUptime)
                    if !self.speaking { self.meter(frame) }
                    try await bridge.send(.data(frame))
                    self.inputWatch.sent()
                }
            }
            run { [weak self] in
                while !Task.isCancelled {
                    let message = try await Self.readJSON(control)
                    guard let self, !self.ended else { break }
                    try await self.handleControl(message, bridge: bridge)
                }
            }
            run { [weak self] in
                while !Task.isCancelled {
                    let message = try await bridge.receive()
                    guard let self, !self.ended else { break }
                    switch message {
                    case .data(let frame):
                        self.audio.play(frame)
                        if self.speaking { self.meter(frame) }
                    case .string(let text):
                        let event = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
                        try await self.handleProvider(event, control: control)
                    @unknown default: break
                    }
                }
            }
        } catch let error as URLError where error.code == .timedOut {
            if !ended { stop(.voiceTimeout) }
        } catch {
            if !ended { stop((error as? ChetProblem) ?? .connection) }
        }
    }

    private func run(_ block: @escaping @MainActor () async throws -> Void) {
        jobs.append(Task { [weak self] in
            do { try await block() }
            catch {
                guard let self, !Task.isCancelled, !self.ended else { return }
                self.stop((error as? ChetProblem) ?? .callDisconnected)
            }
        })
    }

    private static func bridgeError(_ event: JSONValue) -> ChetProblem {
        event["code"]?.stringValue == "bridge_timeout" ? .voiceTimeout : .voiceBridge
    }

    private func checkInput() throws {
        let action = inputWatch.check(now: ProcessInfo.processInfo.systemUptime, muted: muted)
        if silentInput != (action == .silence) { silentInput = action == .silence }
        switch action {
        case .restart:
            do { try audio.restartCapture() } catch { throw ChetProblem.noInput }
        case .noInput: throw ChetProblem.noInput
        case .blocked: throw ChetProblem.audioUpload
        case .healthy, .silence: break
        }
    }

    private static func readJSON(_ socket: URLSessionWebSocketTask) async throws -> JSONValue {
        guard case .string(let text) = try await socket.receive() else { throw ChetProblem.connection }
        return try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    private static func send(_ message: JSONValue, on socket: URLSessionWebSocketTask) async throws {
        let data = try JSONEncoder().encode(message)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private func handleControl(_ message: JSONValue, bridge: URLSessionWebSocketTask) async throws {
        switch message["type"]?.stringValue {
        case "provider_command":
            // The host may withdraw a default-Chet notification before it is spoken.
            // Check its reservation at submission time, just as the workspace does.
            let resultID = message["result_id"]?.stringValue
            var command = message["message"]
            if let resultID {
                guard profile.id.chetID == nil, let resource else { throw ChetProblem.invalid }
                let reply = try await client.perform(resource + "/notification-output", method: "POST",
                                                     body: .object(["result_id": .string(resultID)]))
                guard !ended, reply["message"] != .null else { return }
                command = reply["message"]
            }
            guard let command, command.objectValue != nil else { throw ChetProblem.voice }
            for frame in ChetVoiceCommands.frames(command) {
                try Task.checkCancellation()
                try await Self.send(frame, on: bridge)
            }
            if let resultID, let events {
                try await Self.send(.object(["type": .string("notification_output_submitted"),
                                             "result_id": .string(resultID)]), on: events)
            }
        case "analyst_working": caption = L10n.t("chet.working")
        case "error": throw ChetProblem.voice
        case "ended", "stopped": stop()
        default: break
        }
    }

    private func handleProvider(_ event: JSONValue, control: URLSessionWebSocketTask) async throws {
        switch event["type"]?.stringValue {
        case "cccc.bridge_error": throw Self.bridgeError(event)
        case "error": throw ChetProblem.voice
        case "input_audio_buffer.speech_started":
            speaking = false
            audio.interrupt()
        case "turn.created":
            speaking = event["turn"]?["role"]?.stringValue == "assistant"
            if !speaking { audio.interrupt() }
            caption = ""
        case "input_transcript.added", "output_transcript.added":
            if let snippet = event["item"]?["text"]?.stringValue {
                caption = String((caption + snippet).suffix(240))
            }
        case "turn.done":
            guard let turn = event["turn"], let role = turn["role"]?.stringValue,
                  role == "user" || role == "assistant" else { return }
            speaking = false
            guard let text = turn["transcript"]?.stringValue, !text.isEmpty else { return }
            caption = String(text.suffix(240))
            guard let turnID = turn["id"]?.stringValue, !turnID.isEmpty, text.utf8.count <= 32768 else { return }
            guard savedTurns.insert(turnID).inserted else { return }
            try await Self.send(.object([
                "type": .string("transcript"), "id": .string(UUID().uuidString.lowercased()),
                "role": .string(role), "turn_id": .string(turnID), "seq": .integer(Int64(savedTurns.count)),
                "text": .string(text), "complete": .bool(true), "final_update": .bool(true)
            ]), on: control)
        case "delegation.created":
            try await Self.send(.object(["type": .string("provider_event"), "event": event]), on: control)
        default: break
        }
    }

    private func meter(_ data: Data) {
        guard Date().timeIntervalSince(lastMeter) > 0.065 else { return }
        lastMeter = Date()
        var sum = 0.0
        data.withUnsafeBytes { raw in
            for offset in stride(from: 0, to: data.count - 1, by: 2) {
                let value = Double(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: offset, as: Int16.self))) / 32768
                sum += value * value
            }
        }
        level = min(1, sqrt(sum / Double(max(1, data.count / 2))) * 6)
    }

    func toggleMute() {
        muted.toggle()
        if muted {
            level = 0
            silentInput = false
        }
    }

    func toggleSpeaker() {
        do {
            try audio.setSpeaker(!speaker)
            speaker.toggle()
        } catch { stop(.audio) }
    }

    func stop(_ problem: ChetProblem? = nil) {
        guard !ended else { return }
        ended = true
        error = problem
        timeout?.cancel()
        jobs.forEach { $0.cancel() }
        jobs.removeAll()
        audio.stop()
        media?.cancel(with: .normalClosure, reason: nil)
        events?.cancel(with: .normalClosure, reason: nil)
        if let resource {
            Task { [client] in _ = try? await client.perform(resource, method: "DELETE") }
        }
    }
}
#endif
