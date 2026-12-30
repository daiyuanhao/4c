#if os(iOS)
import CCCCCompanionCore
import Foundation

struct ThreadAttachment: Identifiable, Sendable, Equatable {
    let raw: JSONValue
    let id: String
    let title: String
    let isImage: Bool

    init?(_ value: JSONValue) {
        let hash = value.threadString("sha256")
        guard hash.utf8.count == 64, hash.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              !value.threadString("path").isEmpty else { return nil }
        raw = value
        id = hash
        title = value.threadString("title")
        isImage = value.threadString("mime_type").hasPrefix("image/")
    }
}

struct ThreadHistory: Sendable {
    let page: ChetHistoryPage
    let attachments: [String: [ThreadAttachment]]
    let latestResult: String?
    init(_ result: JSONValue, after: String?) {
        var attachments: [String: [ThreadAttachment]] = [:]
        latestResult = result.threadArray("records").last(where: { $0.threadString("kind") == "result" })?["id"]?.stringValue
        var response = result.objectValue ?? [:]
        // A file without a caption still owns a row at its original history position.
        let records = result.threadArray("records").map { item -> JSONValue in
            guard item.threadString("kind") == "input", var fields = item.objectValue,
                  let request = item["request"], var content = request.objectValue else { return item }
            let files = request.threadArray("attachments").compactMap(ThreadAttachment.init)
            if files.isEmpty { return item }
            attachments[item.threadString("id")] = files
            if request.threadString("text").isEmpty {
                content["text"] = .string(files.map(\.title).joined(separator: " · "))
                fields["request"] = .object(content)
            }
            return .object(fields)
        }
        response["records"] = .array(records)
        self.attachments = attachments
        page = ChetHistoryPage(.object(response), following: after)
    }
}

extension ChetClient {
    private func requireHost(_ thread: NativeThread) throws {
        guard thread.hostID == hostID else { throw ChetProblem.invalid }
    }

    func threads(chet: ChetAddress) async throws -> [NativeThreadSummary] {
        guard chet.hostID == hostID else { throw ChetProblem.invalid }
        let result = try await perform(chet.prefix + "/chet/sessions")
        var ids = Set<String>()
        let all = result.threadArray("sessions").compactMap { value -> NativeThreadSummary? in
            let id = value.threadString("id")
            guard let key = NativeThread(chet: chet, sessionID: id), ids.insert(id).inserted else { return nil }
            return NativeThreadSummary(thread: key, raw: value)
        }
        guard all.contains(where: { $0.thread.isMain && !$0.archived }) else { throw ChetProblem.update }
        return all
    }

    func createSession(_ chet: ChetAddress, id: UUID, title: String) async throws -> NativeThreadSummary {
        let key = id.uuidString.lowercased()
        guard chet.hostID == hostID, let thread = NativeThread(chet: chet, sessionID: key) else {
            throw ChetProblem.invalid
        }
        let response = try await perform(chet.prefix + "/chet/sessions", method: "POST",
                                         body: .object(["id": .string(key), "title": .string(title)]))
        guard let item = response["session"], let summary = NativeThreadSummary(thread: thread, raw: item)
        else { throw ChetProblem.update }
        return summary
    }

    func clones(in groupID: String) async throws -> [NativeThreadSummary] {
        guard let path = NativeThread.clonesPath(groupID) else { throw ChetProblem.invalid }
        let response = try await perform(path)
        guard let rows = response["clones"]?.arrayValue else { throw ChetProblem.update }
        var seen = Set<String>()
        return rows.compactMap { row in
            let id = row.threadString("id")
            guard let thread = NativeThread(hostID: hostID, groupID: groupID, cloneID: id),
                  seen.insert(id).inserted else { return nil }
            return NativeThreadSummary(thread: thread, raw: row)
        }
    }

    func branch(group: String, event: String, id: UUID) async throws -> NativeThreadSummary {
        let key = id.uuidString.lowercased()
        guard !event.isEmpty, let path = NativeThread.clonesPath(group),
              let thread = NativeThread(hostID: hostID, groupID: group, cloneID: key)
        else { throw ChetProblem.invalid }
        let result = try await perform(path, method: "POST",
                                       body: .object(["id": .string(key), "source_event_id": .string(event)]))
        guard let value = result["clone"], let created = NativeThreadSummary(thread: thread, raw: value),
              created.source.threadString("event_id") == event else { throw ChetProblem.update }
        return created
    }

    func detail(_ thread: NativeThread) async throws -> (NativeThreadSummary, [ThreadContextLine]) {
        try requireHost(thread)
        guard thread.isGroup else { throw ChetProblem.invalid }
        let result = try await perform(thread.resource)
        guard let row = result["clone"], let summary = NativeThreadSummary(thread: thread, raw: row)
        else { throw ChetProblem.update }
        return (summary, result.threadArray("context").compactMap(ThreadContextLine.init))
    }

    func deleteClone(_ thread: NativeThread) async throws {
        try requireHost(thread)
        guard thread.isGroup else { throw ChetProblem.invalid }
        let response = try await perform(thread.resource, method: "DELETE")
        guard response.threadString("id") == thread.sessionID, response["deleted"]?.boolValue == true
        else { throw ChetProblem.update }
    }

    func update(_ thread: NativeThread, fields: [String: JSONValue]) async throws -> NativeThreadSummary {
        try requireHost(thread)
        if thread.isMain && (fields["runtime"] != nil || fields["model"] != nil || fields["archived"] != nil) {
            throw ChetProblem.invalid
        }
        if thread.isGroup && (fields["runtime"] != nil || fields["archived"] != nil) {
            throw ChetProblem.invalid
        }
        let response = try await perform(thread.resource, method: "PATCH", body: .object(fields))
        guard let row = response[thread.isGroup ? "clone" : "session"],
              let summary = NativeThreadSummary(thread: thread, raw: row) else { throw ChetProblem.update }
        return summary
    }

    func page(_ thread: NativeThread, limit: Int = 60, before: String? = nil,
              after: String? = nil) async throws -> ThreadHistory {
        try requireHost(thread)
        guard before == nil || after == nil else { throw ChetProblem.invalid }
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        if let after { query.append(URLQueryItem(name: "after", value: after)) }
        let result = try await perform(thread.prefix + "/chet/history", query: query)
        guard result["records"]?.arrayValue != nil else { throw ChetProblem.update }
        return ThreadHistory(result, after: after)
    }

    func uploadImage(_ file: WorkspaceUpload, for thread: NativeThread) async throws -> ThreadAttachment {
        try requireHost(thread)
        do {
            let result = try await workspace.upload(thread.attachmentRoot, fields: [:], files: [file])
            guard let attachment = ThreadAttachment(result["attachment"] ?? result), attachment.isImage
            else { throw ChetProblem.invalid }
            return attachment
        } catch let error as WorkspaceError { try mapError(error) }
    }

    func send(_ text: String, id: UUID, files: [ThreadAttachment], to thread: NativeThread) async throws {
        try requireHost(thread)
        guard files.count <= 10, !text.isEmpty || !files.isEmpty else { throw ChetProblem.invalid }
        var request: [String: JSONValue] = ["text": .string(text), "context": .null]
        if !files.isEmpty { request["attachments"] = .array(files.map(\.raw)) }
        let result = try await perform(thread.prefix + "/chet/inputs", method: "POST", body: .object([
            "id": .string(id.uuidString.lowercased()), "request": .object(request)
        ]))
        guard ["inserted", "existing"].contains(result.threadString("registration")) else {
            throw ChetProblem.unavailable
        }
    }

    func status(_ thread: NativeThread) async throws -> NativeThreadStatus {
        try requireHost(thread)
        return NativeThreadStatus(try await perform(thread.prefix + "/chet/status"))
    }

    func analyst(_ thread: NativeThread) async throws -> JSONValue? {
        try requireHost(thread)
        let result = try await perform(thread.prefix + "/codex_voice/calls/active")
        guard let current = result["analyst"], !current.threadString("generation").isEmpty else { return nil }
        return current
    }

    func control(_ thread: NativeThread, generation: String, command: JSONValue?) async throws {
        try requireHost(thread)
        guard let base = thread.analyst(generation) else { throw ChetProblem.invalid }
        let result = try await perform(base + (command == nil ? "/cancel" : "/control"), method: "POST", body: command)
        if result["accepted"]?.boolValue == false || result["cancelled"]?.boolValue == false {
            throw ChetProblem.unavailable
        }
    }
}
#endif
