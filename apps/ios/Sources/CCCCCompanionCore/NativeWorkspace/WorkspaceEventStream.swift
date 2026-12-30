import Foundation

/// An SSE record can span several data lines and arbitrary TCP/UTF-8 boundaries.
struct WorkspaceSSEParser {
    private var line = Data()
    private var payload = Data()
    private var name = ""
    private var id: String?
    private var sawCR = false
    private var first = true

    mutating func append(_ byte: UInt8) throws -> WorkspaceEvent? {
        if byte == 10 && sawCR {
            sawCR = false
            return nil
        }
        sawCR = byte == 13
        if byte != 10 && byte != 13 {
            guard line.count + payload.count < 4 * 1024 * 1024 else {
                throw WorkspaceError(code: "event_too_large", message: "Event exceeds the size limit.")
            }
            line.append(byte)
            return nil
        }
        if first {
            first = false
            if line.starts(with: [0xef, 0xbb, 0xbf]) { line.removeFirst(3) }
        }
        defer { line.removeAll(keepingCapacity: true) }
        if line.isEmpty {
            defer {
                name = ""
                id = nil
                payload.removeAll(keepingCapacity: true)
            }
            guard !payload.isEmpty else { return nil }
            payload.removeLast()
            let value =
                (try? JSONDecoder().decode(JSONValue.self, from: payload))
                ?? .string(String(decoding: payload, as: UTF8.self))
            return WorkspaceEvent(id: id, event: name.isEmpty ? "message" : name, data: value)
        }
        guard line.first != 58 else { return nil }
        let split = line.firstIndex(of: 58) ?? line.endIndex
        let key = String(decoding: line[..<split], as: UTF8.self)
        var value = line[split...].dropFirst()
        if value.first == 32 { value = value.dropFirst() }
        switch key {
        case "data":
            payload.append(contentsOf: value)
            payload.append(10)
        case "event": name = String(decoding: value, as: UTF8.self)
        case "id" where !value.contains(0): id = String(decoding: value, as: UTF8.self)
        default: break
        }
        return nil
    }
}

extension NativeWorkspaceClient {
    static func streamFailure(_ event: WorkspaceEvent) -> WorkspaceError? {
        guard event.event == "error" else { return nil }
        let fault = event.data["error"] ?? event.data
        let code = fault["code"]?.stringValue ?? "stream_error"
        let status = code == "auth_required" ? 401 : code == "permission_denied" ? 403 : 0
        // An error frame may carry internal replay diagnostics, even though
        // the original HTTP response was a successful connection.
        return WorkspaceError(
            status: status, code: code,
            message: status == 401 ? WorkspaceError.denied.message : "Workspace stream interrupted.")
    }

    /// One connection per subscription. A caller can refresh its snapshot on
    /// EOF/overflow and resume a group's ledger from its last processed event.
    public func events(groupID: String? = nil, lastEventID: String? = nil) -> AsyncThrowingStream<
        WorkspaceEvent, any Error
    > {
        let route = groupID.map { Self.groupPath($0) + "/ledger/stream" } ?? "/api/v1/events/stream"
        return stream(route, cursor: groupID == nil ? nil : lastEventID)
    }

    public func headlessEvents(groupID: String) -> AsyncThrowingStream<WorkspaceEvent, any Error> {
        stream(Self.groupPath(groupID) + "/headless/stream", cursor: nil)
    }

    private func stream(_ path: String, cursor: String?) -> AsyncThrowingStream<WorkspaceEvent, any Error> {
        AsyncThrowingStream(bufferingPolicy: .bufferingOldest(512)) { sink in
            let reader = Task.detached(priority: .utility) { [self] in
                let generation = await auth.revision(hostID)
                do {
                    var req = try await authorized(path)
                    req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    req.timeoutInterval = 90
                    if let cursor, !cursor.isEmpty {
                        guard HostAdminAuthStore.valid(cursor) else { throw WorkspaceError.invalid }
                        req.setValue(cursor, forHTTPHeaderField: "Last-Event-ID")
                    }
                    let observer = try await auth.observe(hostID, revision: generation) {
                        sink.finish(throwing: CancellationError())
                    }
                    defer { Task { await auth.unobserve(hostID, id: observer) } }
                    let (bytes, response) = try await network.bytes(for: req)
                    defer { bytes.task.cancel() }
                    guard let http = response as? HTTPURLResponse else { throw WorkspaceError.response }
                    guard http.statusCode == 200 else {
                        var body = Data()
                        for try await byte in bytes {
                            if body.count >= 65_536 { break }
                            body.append(byte)
                        }
                        _ = try Self.decode(body, status: http.statusCode)
                        throw WorkspaceError.response
                    }
                    guard http.mimeType == "text/event-stream" else { throw WorkspaceError.response }
                    var parser = WorkspaceSSEParser()
                    for try await byte in bytes {
                        guard let event = try parser.append(byte) else { continue }
                        try Task.checkCancellation()
                        if let failure = Self.streamFailure(event) { throw failure }
                        switch sink.yield(event) {
                        case .terminated: return
                        case .dropped:
                            throw WorkspaceError(code: "resync_required", message: "Reload the current workspace.")
                        default: break
                        }
                    }
                    sink.finish()
                } catch {
                    sink.finish(throwing: Self.transportError(error))
                    if let failure = error as? WorkspaceError, failure.status == 401 {
                        // A scoped stream can lose access even if the credential
                        // remains valid. Only an explicit session check can decide.
                        Task {
                            guard await auth.revision(hostID) == generation else { return }
                            _ = try? await session()
                        }
                    }
                }
            }
            sink.onTermination = { @Sendable _ in reader.cancel() }
        }
    }
}
