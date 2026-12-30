import CCCCCompanionCore
import Foundation

// MARK: - Transport Protocol (Aligned 1:1 with M1 NativeWorkspaceClient)

/// 底层请求传输抽象，方法签名与 M1 `NativeWorkspaceClient.perform(_:method:body:query:)` 逐字一致。
/// Wave 2 合流时仅需一行 `extension NativeWorkspaceClient: WorkspaceToolsTransport {}` 即可无缝接入。
public protocol WorkspaceToolsTransport: Sendable {
    func perform(
        _ path: String,
        method: String,
        body: JSONValue?,
        query: [URLQueryItem]
    ) async throws -> JSONValue
}

public extension WorkspaceToolsTransport {
    func perform(
        _ path: String,
        method: String = "GET",
        body: JSONValue? = nil,
        query: [URLQueryItem] = []
    ) async throws -> JSONValue {
        try await perform(path, method: method, body: body, query: query)
    }
}

/// 闭包传输适配器，方便任意调用方或测试桩一行接入。
public struct ClosureWorkspaceToolsTransport: WorkspaceToolsTransport {
    public typealias Handler = @Sendable (String, String, JSONValue?, [URLQueryItem]) async throws -> JSONValue
    private let handler: Handler

    public init(_ handler: @escaping Handler) {
        self.handler = handler
    }

    public func perform(
        _ path: String,
        method: String,
        body: JSONValue?,
        query: [URLQueryItem]
    ) async throws -> JSONValue {
        try await handler(path, method, body, query)
    }
}


// MARK: - Domain Service Protocol

/// M4 原生工作台工具业务服务接口（任务板、成员管理、工作组管理）。
public protocol WorkspaceToolsService: Sendable {
    // Tasks
    func fetchTasks(groupID: String, query: String?, assignee: String?, attention: String?) async throws -> NativeTasksSnapshot
    func createTask(groupID: String, draft: NativeTaskDraft) async throws -> String
    func updateTask(groupID: String, taskID: String, draft: NativeTaskDraft, expectedRev: Int?, originalStatus: NativeTaskStatus) async throws
    func moveTask(groupID: String, taskID: String, status: NativeTaskStatus, expectedRev: Int?) async throws
    func deleteTask(groupID: String, taskID: String, expectedRev: Int?) async throws

    // Members & Runtimes
    func fetchActors(groupID: String) async throws -> [NativeGroupActor]
    func fetchRuntimes() async throws -> [NativeRuntimeOption]
    func fetchRuntimeModels(runtime: String, refresh: Bool) async throws -> [NativeRuntimeModelOption]
    func fetchChets() async throws -> [NativeChetOption]
    func addActor(groupID: String, input: NativeActorCreateInput) async throws -> NativeGroupActor
    func addChetMember(groupID: String, input: NativeChetMemberInput) async throws -> NativeGroupActor
    func updateActor(groupID: String, actorID: String, input: NativeActorUpdateInput) async throws
    func startActor(groupID: String, actorID: String) async throws
    func stopActor(groupID: String, actorID: String) async throws
    func restartActor(groupID: String, actorID: String) async throws
    func removeActor(groupID: String, actorID: String) async throws

    // Groups
    func fetchGroupDetail(groupID: String) async throws -> NativeGroupDetail
    func createGroup(input: NativeGroupCreateInput) async throws -> String
    func updateGroupMeta(groupID: String, title: String, topic: String) async throws
    func updateGroupSettings(groupID: String, settings: NativeGroupSettings) async throws
    func setGroupState(groupID: String, state: NativeGroupLifecycleState) async throws
    func setGroupArchived(groupID: String, archived: Bool) async throws
}

// MARK: - REST Service Implementation

/// 对接 CCCC 后端 `/api/v1/*` 的标准实现。
public final class RESTWorkspaceToolsService: WorkspaceToolsService {
    private let transport: any WorkspaceToolsTransport

    public init(transport: any WorkspaceToolsTransport) {
        self.transport = transport
    }

    private func seg(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }

    // MARK: Tasks

    public func fetchTasks(
        groupID: String,
        query: String? = nil,
        assignee: String? = nil,
        attention: String? = nil
    ) async throws -> NativeTasksSnapshot {
        var items: [URLQueryItem] = [
            URLQueryItem(name: "statuses", value: "active,planned,done"),
            URLQueryItem(name: "limit", value: "100"),
        ]
        if let q = query?.nonEmpty {
            items.append(URLQueryItem(name: "query", value: q))
        }
        if let a = assignee?.nonEmpty {
            items.append(URLQueryItem(name: "assignee", value: a))
        }
        if let att = attention?.nonEmpty {
            items.append(URLQueryItem(name: "attention", value: att))
        }

        let result = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/tasks",
            method: "GET",
            body: nil,
            query: items
        )

        let pages = result["pages"]
        let active = (pages?["active"]?["tasks"]?.arrayValue ?? []).compactMap(WorkspaceToolsJSONParser.parseTask)
        let planned = (pages?["planned"]?["tasks"]?.arrayValue ?? []).compactMap(WorkspaceToolsJSONParser.parseTask)
        let done = (pages?["done"]?["tasks"]?.arrayValue ?? []).compactMap(WorkspaceToolsJSONParser.parseTask)
        let doneTotal = pages?["done"]?["total_count"]?.intValue
            ?? result["facets"]?["status_counts"]?["done"]?.intValue
            ?? done.count
        let version = result["tasks_version"]?.nonEmptyString ?? ""

        return NativeTasksSnapshot(
            active: active,
            planned: planned,
            done: done,
            doneTotalCount: doneTotal,
            tasksVersion: version
        )
    }

    public func createTask(groupID: String, draft: NativeTaskDraft) async throws -> String {
        var op: [String: JSONValue] = [
            "op": .string("task.create"),
            "title": .string(draft.title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "status": .string(draft.status == .done || draft.status == .archived ? "planned" : draft.status.rawValue),
            "priority": .string(draft.priority.wireValue),
            "outcome": .string(draft.outcome.trimmingCharacters(in: .whitespacesAndNewlines)),
            "notes": .string(draft.notes.trimmingCharacters(in: .whitespacesAndNewlines)),
            "waiting_on": .string(draft.waitingOn.rawValue),
        ]
        if let assignee = draft.assignee?.nonEmpty {
            op["assignee"] = .string(assignee)
        }
        let nonEmptyChecklist = draft.checklist.filter { $0.text.nonEmpty != nil }
        if !nonEmptyChecklist.isEmpty {
            op["checklist"] = .array(nonEmptyChecklist.map { $0.toJSON() })
        }

        let result = try await syncContext(groupID: groupID, ops: [.object(op)])
        guard let changes = result["changes"]?.arrayValue,
              let first = changes.first,
              let createdID = first["task_id"]?.nonEmptyString
        else {
            throw WorkspaceToolsError(
                code: "task_receipt_unconfirmed",
                message: "The task change could not be confirmed."
            )
        }

        if draft.status == .done {
            let createdRev = first["rev"]?.intValue ?? 1
            try await moveTask(groupID: groupID, taskID: createdID, status: .done, expectedRev: createdRev)
        }
        return createdID
    }

    public func updateTask(
        groupID: String,
        taskID: String,
        draft: NativeTaskDraft,
        expectedRev: Int?,
        originalStatus: NativeTaskStatus
    ) async throws {
        var updateOp: [String: JSONValue] = [
            "op": .string("task.update"),
            "task_id": .string(taskID),
            "title": .string(draft.title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "priority": .string(draft.priority.wireValue),
            "assignee": draft.assignee?.nonEmpty.map { .string($0) } ?? .null,
            "outcome": .string(draft.outcome.trimmingCharacters(in: .whitespacesAndNewlines)),
            "notes": .string(draft.notes.trimmingCharacters(in: .whitespacesAndNewlines)),
            "waiting_on": .string(draft.waitingOn.rawValue),
            "checklist": .array(draft.checklist.filter { $0.text.nonEmpty != nil }.map { $0.toJSON() }),
        ]
        if let expectedRev {
            updateOp["if_task_rev"] = .integer(Int64(expectedRev))
        }

        var ops: [JSONValue] = [.object(updateOp)]
        if draft.status != originalStatus {
            ops.append(.object([
                "op": .string("task.move"),
                "task_id": .string(taskID),
                "status": .string(draft.status.rawValue),
            ]))
        }

        _ = try await syncContext(groupID: groupID, ops: ops)
    }

    public func moveTask(
        groupID: String,
        taskID: String,
        status: NativeTaskStatus,
        expectedRev: Int?
    ) async throws {
        var op: [String: JSONValue] = [
            "op": .string("task.move"),
            "task_id": .string(taskID),
            "status": .string(status.rawValue),
        ]
        if let expectedRev {
            op["if_task_rev"] = .integer(Int64(expectedRev))
        }
        _ = try await syncContext(groupID: groupID, ops: [.object(op)])
    }

    public func deleteTask(groupID: String, taskID: String, expectedRev: Int?) async throws {
        var op: [String: JSONValue] = [
            "op": .string("task.delete"),
            "task_id": .string(taskID),
        ]
        if let expectedRev {
            op["if_task_rev"] = .integer(Int64(expectedRev))
        }
        _ = try await syncContext(groupID: groupID, ops: [.object(op)])
    }

    private func syncContext(groupID: String, ops: [JSONValue]) async throws -> JSONValue {
        let body: JSONValue = .object([
            "ops": .array(ops),
            "by": .string("user"),
            "dry_run": .bool(false),
        ])
        let result = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/context",
            method: "POST",
            body: body,
            query: []
        )
        if result["success"]?.boolValue == false {
            throw WorkspaceToolsError(
                code: "task_receipt_unconfirmed",
                message: "The task change could not be confirmed."
            )
        }
        return result
    }

    // MARK: Members & Runtimes

    public func fetchActors(groupID: String) async throws -> [NativeGroupActor] {
        async let actorsResult = transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors",
            method: "GET",
            body: nil,
            query: [URLQueryItem(name: "include_unread", value: "true")]
        )
        async let groupResult: JSONValue? = try? transport.perform(
            "/api/v1/groups/\(seg(groupID))",
            method: "GET",
            body: nil,
            query: []
        )

        let localRaw = try await actorsResult
        let groupDoc = await groupResult

        var actors = (localRaw["actors"]?.arrayValue ?? []).compactMap {
            WorkspaceToolsJSONParser.parseActor($0, isRemote: false)
        }
        var seen = Set(actors.map(\.id))

        let remoteRaw = groupDoc?["group"]?["remote_actors"]?.arrayValue
            ?? groupDoc?["remote_actors"]?.arrayValue
            ?? []
        for item in remoteRaw {
            if let remote = WorkspaceToolsJSONParser.parseActor(item, isRemote: true), !seen.contains(remote.id) {
                seen.insert(remote.id)
                actors.append(remote)
            }
        }
        return actors
    }

    public func fetchRuntimes() async throws -> [NativeRuntimeOption] {
        let result = try await transport.perform("/api/v1/runtimes", method: "GET", body: nil, query: [])
        return (result["runtimes"]?.arrayValue ?? []).compactMap(WorkspaceToolsJSONParser.parseRuntimeOption)
    }

    public func fetchRuntimeModels(runtime: String, refresh: Bool) async throws -> [NativeRuntimeModelOption] {
        let query = refresh ? [URLQueryItem(name: "refresh", value: "true")] : []
        let result = try await transport.perform(
            "/api/v1/runtimes/\(seg(runtime))/models",
            method: "GET",
            body: nil,
            query: query
        )
        return (result["models"]?.arrayValue ?? []).compactMap(WorkspaceToolsJSONParser.parseRuntimeModel)
    }

    public func fetchChets() async throws -> [NativeChetOption] {
        let result = try await transport.perform("/api/v1/chets", method: "GET", body: nil, query: [])
        let list = result["chets"]?.arrayValue ?? result["items"]?.arrayValue ?? []
        return list.compactMap(WorkspaceToolsJSONParser.parseChetOption)
    }

    public func addActor(groupID: String, input: NativeActorCreateInput) async throws -> NativeGroupActor {
        var payload: [String: JSONValue] = [
            "actor_id": .string(input.actorID.trimmingCharacters(in: .whitespacesAndNewlines)),
            "role": .string(input.role.rawValue),
            "runtime": .string(input.runtime),
            "command": .string(input.command.trimmingCharacters(in: .whitespacesAndNewlines)),
            "title": .string(input.title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "env": .object([:]),
            "by": .string("user"),
        ]
        if let mode = input.runtimeMode.nonEmpty, mode != "default" {
            payload["runtime_mode"] = .string(mode)
        }
        let result = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors",
            method: "POST",
            body: .object(payload),
            query: []
        )
        if let actorJSON = result["actor"], let parsed = WorkspaceToolsJSONParser.parseActor(actorJSON) {
            return parsed
        }
        return NativeGroupActor(
            id: input.actorID,
            title: input.title,
            role: input.role,
            runtime: input.runtime,
            runtimeMode: input.runtimeMode,
            command: input.command
        )
    }

    public func addChetMember(groupID: String, input: NativeChetMemberInput) async throws -> NativeGroupActor {
        let payload: JSONValue = .object([
            "chet": .string(input.chetID),
            "title": .string(input.title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "default_scope_key": .string(input.defaultScopeKey),
            "memory_when_shared": .bool(input.memoryWhenShared),
        ])
        let result = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/chet_members",
            method: "POST",
            body: payload,
            query: []
        )
        if let actorJSON = result["actor"], let parsed = WorkspaceToolsJSONParser.parseActor(actorJSON) {
            return parsed
        }
        return NativeGroupActor(
            id: input.chetID.isEmpty ? "chet" : input.chetID,
            title: input.title,
            role: .peer,
            runtime: "chet",
            isChet: true
        )
    }

    public func updateActor(groupID: String, actorID: String, input: NativeActorUpdateInput) async throws {
        var payload: [String: JSONValue] = ["by": .string("user")]
        if let title = input.title {
            payload["title"] = .string(title.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        if let runtime = input.runtime?.nonEmpty {
            payload["runtime"] = .string(runtime)
        }
        if let mode = input.runtimeMode?.nonEmpty {
            payload["runtime_mode"] = .string(mode)
        }
        if let command = input.command {
            payload["command"] = .string(command.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        if input.applyLive {
            payload["apply_live"] = .bool(true)
            payload["discard_current_work"] = .bool(false)
        }
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors/\(seg(actorID))",
            method: "POST",
            body: .object(payload),
            query: []
        )
    }

    public func startActor(groupID: String, actorID: String) async throws {
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors/\(seg(actorID))/start",
            method: "POST",
            body: .object(["by": .string("user")]),
            query: []
        )
    }

    public func stopActor(groupID: String, actorID: String) async throws {
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors/\(seg(actorID))/stop",
            method: "POST",
            body: .object(["by": .string("user")]),
            query: []
        )
    }

    public func restartActor(groupID: String, actorID: String) async throws {
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors/\(seg(actorID))/restart",
            method: "POST",
            body: .object(["by": .string("user")]),
            query: []
        )
    }

    public func removeActor(groupID: String, actorID: String) async throws {
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/actors/\(seg(actorID))",
            method: "DELETE",
            body: nil,
            query: [URLQueryItem(name: "by", value: "user")]
        )
    }

    // MARK: Groups

    public func fetchGroupDetail(groupID: String) async throws -> NativeGroupDetail {
        async let groupCall = transport.perform("/api/v1/groups/\(seg(groupID))", method: "GET", body: nil, query: [])
        async let settingsCall: JSONValue? = try? transport.perform("/api/v1/groups/\(seg(groupID))/settings", method: "GET", body: nil, query: [])
        async let groupsListCall: JSONValue? = try? transport.perform("/api/v1/groups", method: "GET", body: nil, query: [])
        async let sharedCall: JSONValue? = try? transport.perform(
            "/api/v1/shared-groups",
            method: "GET",
            body: nil,
            query: [URLQueryItem(name: "group_id", value: groupID)]
        )
        async let connectCatalogCall: JSONValue? = try? transport.perform(
            "/api/v1/groups/\(seg(groupID))/connect/catalog",
            method: "GET",
            body: nil,
            query: []
        )

        let groupPayload = try await groupCall
        let settingsPayload = await settingsCall
        let groupsListPayload = await groupsListCall
        let sharedPayload = await sharedCall
        let connectPayload = await connectCatalogCall

        let group = groupPayload["group"] ?? groupPayload
        let title = group["title"]?.nonEmptyString ?? groupID
        let topic = group["topic"]?.stringValue ?? ""
        let stateRaw = (group["state"]?.nonEmptyString ?? "active").lowercased()
        let state = NativeGroupLifecycleState(rawValue: stateRaw) ?? .active

        let workspacePath = extractActiveWorkspacePath(from: group)
        let archivedList = groupsListPayload?["group_layout"]?["archived"]?.stringArrayValue ?? []
        let isArchived = archivedList.contains(groupID)

        let settings = settingsPayload.map(WorkspaceToolsJSONParser.parseSettings)
            ?? WorkspaceToolsJSONParser.parseSettings(group)

        let sharedStatus = parseSharedStatus(sharedPayload: sharedPayload, group: group)
        let connections = parseConnections(connectPayload: connectPayload)
        let remoteActors = (group["remote_actors"]?.arrayValue ?? []).compactMap {
            WorkspaceToolsJSONParser.parseActor($0, isRemote: true)
        }

        return NativeGroupDetail(
            id: groupID,
            title: title,
            topic: topic,
            state: state,
            workspacePath: workspacePath,
            isArchived: isArchived,
            settings: settings,
            sharedStatus: sharedStatus,
            connections: connections,
            remoteActors: remoteActors
        )
    }

    public func createGroup(input: NativeGroupCreateInput) async throws -> String {
        var payload: [String: JSONValue] = [
            "title": .string(input.title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "topic": .string(input.topic.trimmingCharacters(in: .whitespacesAndNewlines)),
            "by": .string("user"),
        ]
        if let path = input.workspacePath?.nonEmpty {
            payload["path"] = .string(path)
        }
        let result = try await transport.perform("/api/v1/groups", method: "POST", body: .object(payload), query: [])
        if let id = result["group_id"]?.nonEmptyString ?? result["group"]?["group_id"]?.nonEmptyString {
            return id
        }
        throw WorkspaceToolsError(code: "invalid_response", message: "Invalid group create response.")
    }

    public func updateGroupMeta(groupID: String, title: String, topic: String) async throws {
        let payload: JSONValue = .object([
            "title": .string(title.trimmingCharacters(in: .whitespacesAndNewlines)),
            "topic": .string(topic.trimmingCharacters(in: .whitespacesAndNewlines)),
            "by": .string("user"),
        ])
        _ = try await transport.perform("/api/v1/groups/\(seg(groupID))", method: "PUT", body: payload, query: [])
    }

    public func updateGroupSettings(groupID: String, settings: NativeGroupSettings) async throws {
        let payload: JSONValue = .object([
            "default_send_to": .string(settings.defaultSendTo),
            "mail_notice_after_seconds": .integer(Int64(max(0, settings.mailNoticeAfterSeconds))),
            "mail_notice_idle_after_seconds": .integer(Int64(max(0, settings.mailNoticeIdleAfterSeconds))),
            "reply_notice_after_seconds": .integer(Int64(max(0, settings.replyNoticeAfterSeconds))),
            "terminal_transcript_visibility": .string(settings.terminalTranscriptVisibility),
        ])
        _ = try await transport.perform("/api/v1/groups/\(seg(groupID))/settings", method: "PUT", body: payload, query: [])
    }

    public func setGroupState(groupID: String, state: NativeGroupLifecycleState) async throws {
        if state == .stopped {
            _ = try await transport.perform(
                "/api/v1/groups/\(seg(groupID))/stop",
                method: "POST",
                body: .object(["by": .string("user")]),
                query: []
            )
            return
        }
        _ = try await transport.perform(
            "/api/v1/groups/\(seg(groupID))/state",
            method: "POST",
            body: .object(["state": .string(state.rawValue), "by": .string("user")]),
            query: []
        )
    }

    public func setGroupArchived(groupID: String, archived: Bool) async throws {
        let listResult = try await transport.perform("/api/v1/groups", method: "GET", body: nil, query: [])
        let layout = listResult["group_layout"]
        let currentOrder = layout?["order"]?.stringArrayValue ?? []
        var currentArchived = layout?["archived"]?.stringArrayValue ?? []

        if archived {
            if !currentArchived.contains(groupID) {
                currentArchived.append(groupID)
            }
        } else {
            currentArchived.removeAll { $0 == groupID }
        }

        let payload: JSONValue = .object([
            "order": .array(currentOrder.map { .string($0) }),
            "archived": .array(currentArchived.map { .string($0) }),
        ])
        _ = try await transport.perform("/api/v1/group-layout", method: "PUT", body: payload, query: [])
    }

    // MARK: Private Parsers

    private func extractActiveWorkspacePath(from group: JSONValue) -> String? {
        let activeKey = group["active_scope_key"]?.nonEmptyString
        if let scopes = group["scopes"]?.arrayValue {
            if let activeKey, let match = scopes.first(where: { $0["scope_key"]?.nonEmptyString == activeKey }) {
                return match["url"]?.nonEmptyString ?? match["path"]?.nonEmptyString
            }
            if let first = scopes.first {
                return first["url"]?.nonEmptyString ?? first["path"]?.nonEmptyString
            }
        }
        return group["workspace_path"]?.nonEmptyString
    }

    private func parseSharedStatus(sharedPayload: JSONValue?, group: JSONValue) -> NativeSharedGroupStatus {
        let root = sharedPayload?["shared_group"]
            ?? sharedPayload
            ?? group["shared_group"]
        guard let root else {
            return NativeSharedGroupStatus()
        }
        let isShared =
            root["shared"]?.boolValue == true ||
            root["enabled"]?.boolValue == true ||
            root["role"]?.nonEmptyString != nil ||
            !(root["members"]?.arrayValue ?? []).isEmpty

        let role = root["role"]?.nonEmptyString
        let localHandle = root["handle"]?.nonEmptyString ?? root["local_handle"]?.nonEmptyString

        let members: [NativeSharedGroupMember] = (root["members"]?.arrayValue ?? []).compactMap { item in
            guard let handle = item["handle"]?.nonEmptyString ?? item["name"]?.nonEmptyString else { return nil }
            let id = item["id"]?.nonEmptyString ?? handle
            let memberRole = item["role"]?.nonEmptyString ?? "member"
            let online = item["online"]?.boolValue ?? (item["state"]?.nonEmptyString == "online")
            let agentCount = item["agent_count"]?.intValue ?? (item["actors"]?.arrayValue?.count ?? 0)
            return NativeSharedGroupMember(
                id: id,
                handle: handle,
                role: memberRole,
                online: online,
                agentCount: agentCount
            )
        }

        return NativeSharedGroupStatus(
            isShared: isShared,
            role: role,
            localHandle: localHandle,
            members: members
        )
    }

    private func parseConnections(connectPayload: JSONValue?) -> [NativeGroupConnectionInfo] {
        guard let connectPayload else { return [] }
        var connections: [NativeGroupConnectionInfo] = []

        for item in connectPayload["instances"]?.arrayValue ?? [] {
            guard let id = item["instance_id"]?.nonEmptyString ?? item["id"]?.nonEmptyString else { continue }
            let name = item["display_name"]?.nonEmptyString ?? item["name"]?.nonEmptyString ?? id
            let status = item["fresh"]?.boolValue == true ? "fresh" : (item["status"]?.nonEmptyString ?? "linked")
            connections.append(
                NativeGroupConnectionInfo(
                    id: "inst:\(id)",
                    displayName: name,
                    targetGroupName: nil,
                    kind: "instance",
                    status: status
                )
            )
        }

        for item in connectPayload["external_groups"]?.arrayValue ?? [] {
            guard let gid = item["target_group_id"]?.nonEmptyString ?? item["group_id"]?.nonEmptyString else { continue }
            let instanceName = item["instance_display_name"]?.nonEmptyString ?? item["instance_id"]?.nonEmptyString ?? "Remote"
            let groupTitle = item["title"]?.nonEmptyString ?? gid
            let status = item["status"]?.nonEmptyString ?? "approved"
            connections.append(
                NativeGroupConnectionInfo(
                    id: "ext:\(gid)",
                    displayName: instanceName,
                    targetGroupName: groupTitle,
                    kind: "direct",
                    status: status
                )
            )
        }

        return connections
    }
}
