import Foundation

public enum WorkspaceActorAction: String, Sendable { case start, stop, restart }
public enum WorkspaceTaskAction: String, Sendable { case create, update, move, restore, delete }

/// Private sessions and Group clones share the same message protocol, but
/// their owners, history cursors and attachment namespaces must never mix.
public enum WorkspaceConversation: Hashable, Sendable {
    case chet(ChetAddress, sessionID: String? = nil)
    case clone(groupID: String, cloneID: String)

    public func path(hostID: String) throws -> String {
        switch self {
        case .chet(let address, let sessionID):
            guard address.hostID == hostID else { throw WorkspaceError.invalid }
            let root = address.prefix + "/chet"
            guard let sessionID, sessionID != "main" else { return root }
            guard !sessionID.isEmpty else { throw WorkspaceError.invalid }
            return root + "/sessions/" + NativeWorkspaceClient.segment(sessionID) + "/chet"
        case .clone(let groupID, let cloneID):
            guard !groupID.isEmpty, !cloneID.isEmpty else { throw WorkspaceError.invalid }
            return NativeWorkspaceClient.groupPath(groupID) + "/clones/" + NativeWorkspaceClient.segment(cloneID)
                + "/chet"
        }
    }
}

extension NativeWorkspaceClient {
    public func createGroup(title: String, topic: String = "", path: String? = nil) async throws -> String {
        var fields: [String: JSONValue] = ["title": .string(title), "topic": .string(topic), "by": .string("user")]
        if let path, !path.isEmpty { fields["path"] = .string(path) }
        let result = try await perform("/api/v1/groups", method: "POST", body: .object(fields))
        let outer = result["group_id"]?.stringValue
        let inner = result["group"]?["group_id"]?.stringValue
        guard let id = outer ?? inner, !id.isEmpty, outer == nil || inner == nil || outer == inner else {
            throw WorkspaceError.response
        }
        return id
    }

    public func renameGroup(groupID: String, title: String) async throws {
        try await perform(
            Self.groupPath(groupID), method: "PUT", body: .object(["title": .string(title), "by": .string("user")]))
    }

    /// Replace only the submitted part of the layout. Omitted order is preserved.
    public func setArchivedGroups(_ groupIDs: [String]) async throws {
        try await perform(
            "/api/v1/group-layout", method: "PUT", body: .object(["archived": .array(groupIDs.map(JSONValue.string))]))
    }

    public func groupSettings(groupID: String, patch: [String: JSONValue]? = nil) async throws -> JSONValue {
        try await perform(
            Self.groupPath(groupID) + "/settings", method: patch == nil ? "GET" : "PUT",
            body: patch.map(JSONValue.object))
    }

    public func actors(groupID: String) async throws -> [WorkspaceActor] {
        let result = try await perform(Self.groupPath(groupID) + "/actors")
        guard let values = result["actors"]?.arrayValue else { throw WorkspaceError.response }
        return values.compactMap(WorkspaceActor.init(json:))
    }

    @discardableResult
    public func saveActor(groupID: String, actorID: String? = nil, fields: [String: JSONValue]) async throws
        -> JSONValue
    {
        let suffix = actorID.map { "/" + Self.segment($0) } ?? ""
        return try await perform(Self.groupPath(groupID) + "/actors" + suffix, method: "POST", body: .object(fields))
    }

    public func controlActor(groupID: String, actorID: String, action: WorkspaceActorAction) async throws {
        try await perform(
            Self.groupPath(groupID) + "/actors/" + Self.segment(actorID) + "/" + action.rawValue,
            method: "POST", query: [URLQueryItem(name: "by", value: "user")])
    }

    @discardableResult
    public func addChetMember(
        groupID: String, address: ChetAddress, title: String,
        defaultScope: String = "", shareMemory: Bool = false
    ) async throws -> JSONValue {
        guard address.hostID == hostID else { throw WorkspaceError.invalid }
        return try await perform(
            Self.groupPath(groupID) + "/chet_members", method: "POST",
            body: .object([
                "chet": .string(address.chetID ?? ""), "title": .string(title),
                "default_scope_key": .string(defaultScope), "memory_when_shared": .bool(shareMemory),
            ]))
    }

    public func tasks(groupID: String, query: [URLQueryItem] = []) async throws -> [WorkspaceTask] {
        let result = try await perform(Self.groupPath(groupID) + "/tasks", query: query)
        guard let rows = result["tasks"]?.arrayValue else { throw WorkspaceError.response }
        return rows.compactMap(WorkspaceTask.init(json:))
    }

    /// The server accepts task writes only as context operations. A matching
    /// receipt matters even after a 200, especially for a retried creation.
    @discardableResult
    public func changeTask(
        groupID: String, action: WorkspaceTaskAction, task: WorkspaceTask? = nil,
        fields: [String: JSONValue] = [:], contextVersion: String? = nil
    ) async throws -> JSONValue {
        let body = try Self.taskBody(action, task: task, fields: fields, contextVersion: contextVersion)
        let result = try await perform(Self.groupPath(groupID) + "/context", method: "POST", body: body)
        guard result["success"]?.boolValue == true, result["dry_run"]?.boolValue == false,
            let changes = result["changes"]?.arrayValue, changes.count == 1,
            changes[0]["index"] == .integer(0), changes[0]["op"]?.stringValue == "task." + action.rawValue,
            action != .create || changes[0]["task_id"]?.stringValue?.isEmpty == false
        else {
            throw WorkspaceError(code: "task_receipt_unconfirmed", message: "Check the current task before retrying.")
        }
        return result
    }

    static func taskBody(
        _ action: WorkspaceTaskAction, task: WorkspaceTask?, fields: [String: JSONValue], contextVersion: String? = nil
    ) throws -> JSONValue {
        let name = "task." + action.rawValue
        var op = fields
        op["op"] = .string(name)
        if action != .create {
            guard let task, task.rev >= 0 else { throw WorkspaceError.invalid }
            op["task_id"] = .string(task.id)
            op["if_task_rev"] = .integer(Int64(task.rev))
        }
        var payload: [String: JSONValue] = [
            "by": .string("user"), "ops": .array([.object(op)]), "dry_run": .bool(false),
        ]
        if let contextVersion { payload["if_version"] = .string(contextVersion) }
        return .object(payload)
    }

    public func clones(groupID: String) async throws -> [WorkspaceClone] {
        let result = try await perform(Self.groupPath(groupID) + "/clones")
        guard let list = result["clones"]?.arrayValue else { throw WorkspaceError.response }
        return list.compactMap(WorkspaceClone.init(json:))
    }

    public func createClone(groupID: String, sourceEventID: String, clientID: UUID, title: String? = nil) async throws
        -> WorkspaceClone
    {
        var data: [String: JSONValue] = [
            "id": .string(clientID.uuidString.lowercased()), "source_event_id": .string(sourceEventID),
        ]
        if let title { data["title"] = .string(title) }
        let result = try await perform(Self.groupPath(groupID) + "/clones", method: "POST", body: .object(data))
        guard let raw = result["clone"], let clone = WorkspaceClone(json: raw) else { throw WorkspaceError.response }
        return clone
    }

    public func clone(groupID: String, cloneID: String, patch: [String: JSONValue]? = nil) async throws -> JSONValue {
        try await perform(
            Self.groupPath(groupID) + "/clones/" + Self.segment(cloneID),
            method: patch == nil ? "GET" : "PATCH", body: patch.map(JSONValue.object))
    }

    public func deleteClone(groupID: String, cloneID: String) async throws {
        try await perform(Self.groupPath(groupID) + "/clones/" + Self.segment(cloneID), method: "DELETE")
    }

    public func chets() async throws -> [ChetProfile] {
        let result = try await perform("/api/v1/chets")
        guard result["chets"]?.arrayValue != nil else { throw WorkspaceError.response }
        return ChetProfile.list(hostID: hostID, result: result)
    }

    public func chetSessions(_ address: ChetAddress, create: [String: JSONValue]? = nil) async throws -> JSONValue {
        guard address.hostID == hostID else { throw WorkspaceError.invalid }
        return try await perform(
            address.prefix + "/chet/sessions", method: create == nil ? "GET" : "POST",
            body: create.map(JSONValue.object))
    }

    /// runtime: .null restores inheritance. Omitting the key leaves the override in place.
    public func changeChetSession(_ address: ChetAddress, sessionID: String, patch: [String: JSONValue]) async throws
        -> JSONValue
    {
        guard address.hostID == hostID else { throw WorkspaceError.invalid }
        try Self.validateSessionChange(sessionID, patch: patch)
        return try await perform(
            address.prefix + "/chet/sessions/" + Self.segment(sessionID), method: "PATCH", body: .object(patch))
    }

    static func validateSessionChange(_ id: String, patch: [String: JSONValue]) throws {
        guard !id.isEmpty, id != "main" || patch.keys.allSatisfy({ $0 == "title" }) else {
            throw WorkspaceError.invalid
        }
    }

    static func conversationQuery(before: String?, after: String?, limit: Int) throws -> [URLQueryItem] {
        guard before == nil || after == nil else { throw WorkspaceError.invalid }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 100))))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        if let after { query.append(URLQueryItem(name: "after", value: after)) }
        return query
    }

    public func conversationHistory(
        _ conversation: WorkspaceConversation, before: String? = nil,
        after: String? = nil, limit: Int = 60
    ) async throws -> JSONValue {
        let query = try Self.conversationQuery(before: before, after: after, limit: limit)
        return try await perform(conversation.path(hostID: hostID) + "/history", query: query)
    }

    @discardableResult
    public func conversationInput(_ conversation: WorkspaceConversation, id: UUID, request: JSONValue) async throws
        -> JSONValue
    {
        try await perform(
            conversation.path(hostID: hostID) + "/inputs", method: "POST",
            body: .object(["id": .string(id.uuidString.lowercased()), "request": request]))
    }

    public func conversationAttachment(_ conversation: WorkspaceConversation, file: WorkspaceUpload) async throws
        -> JSONValue
    {
        try await upload(conversation.path(hostID: hostID) + "/attachments", files: [file])
    }
}
