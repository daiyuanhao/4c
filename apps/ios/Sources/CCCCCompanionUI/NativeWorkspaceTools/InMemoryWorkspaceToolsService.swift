import CCCCCompanionCore
import Foundation

// MARK: - In-Memory Service (Previews & Unit Testing)

/// 完整内存态服务实现，供 SwiftUI 预览与无网络测试使用。
public actor InMemoryWorkspaceToolsService: WorkspaceToolsService {
    private var tasksByGroup: [String: [NativeTaskItem]]
    private var actorsByGroup: [String: [NativeGroupActor]]
    private var groupsByID: [String: NativeGroupDetail]
    private var runtimes: [NativeRuntimeOption]
    private var modelsByRuntime: [String: [NativeRuntimeModelOption]]
    private var chets: [NativeChetOption]
    private var nextTaskNumber: Int = 100
    private var nextGroupNumber: Int = 10

    public init(
        tasksByGroup: [String: [NativeTaskItem]] = [:],
        actorsByGroup: [String: [NativeGroupActor]] = [:],
        groupsByID: [String: NativeGroupDetail] = [:],
        runtimes: [NativeRuntimeOption] = InMemoryWorkspaceToolsService.sampleRuntimes,
        modelsByRuntime: [String: [NativeRuntimeModelOption]] = InMemoryWorkspaceToolsService.sampleModels,
        chets: [NativeChetOption] = InMemoryWorkspaceToolsService.sampleChets
    ) {
        self.tasksByGroup = tasksByGroup
        self.actorsByGroup = actorsByGroup
        self.groupsByID = groupsByID
        self.runtimes = runtimes
        self.modelsByRuntime = modelsByRuntime
        self.chets = chets
    }

    public static let sampleRuntimes: [NativeRuntimeOption] = [
        NativeRuntimeOption(id: "claude", displayName: "Claude Code", available: true, recommendedCommand: "claude", supportedModes: ["default"], defaultMode: "default"),
        NativeRuntimeOption(id: "codex", displayName: "Codex", available: true, recommendedCommand: "codex", supportedModes: ["default"], defaultMode: "default"),
        NativeRuntimeOption(id: "antigravity", displayName: "Antigravity", available: true, recommendedCommand: "agy", supportedModes: ["default", "acp"], defaultMode: "acp"),
        NativeRuntimeOption(id: "gemini", displayName: "Gemini CLI", available: false, recommendedCommand: "gemini", supportedModes: ["default"], defaultMode: "default"),
    ]

    public static let sampleModels: [String: [NativeRuntimeModelOption]] = [
        "claude": WorkspaceRuntimeCommandCodec.claudePresetModels,
        "codex": [
            NativeRuntimeModelOption(id: "gpt-5.4", label: "GPT-5.4", isDefault: true, defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"]),
            NativeRuntimeModelOption(id: "gpt-5.3-codex", label: "GPT-5.3 Codex", efforts: ["low", "medium", "high"]),
        ],
        "antigravity": [
            NativeRuntimeModelOption(id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)"),
            NativeRuntimeModelOption(id: "gemini-4-neon-high", label: "Gemini Neon (High)", isDefault: true),
            NativeRuntimeModelOption(id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)"),
        ],
    ]

    public static let sampleChets: [NativeChetOption] = [
        NativeChetOption(id: "chet-main", name: "Chet", runtime: "claude", model: "opus"),
    ]

    public static func sample(groupID: String = "g_demo") -> InMemoryWorkspaceToolsService {
        let tasks: [NativeTaskItem] = [
            NativeTaskItem(
                id: "T001",
                title: "Build native iOS workspace tools",
                status: .active,
                priority: .p0,
                assignee: "ethanai-developer",
                outcome: "Native tasks board, member drawer, and group settings",
                checklist: [
                    NativeTaskChecklistItem(id: "c1", text: "Define WorkspaceToolsService", status: "done"),
                    NativeTaskChecklistItem(id: "c2", text: "Implement SwiftUI sheets", status: "in_progress"),
                ],
                linkedMessageID: "evt_001",
                rev: 2
            ),
            NativeTaskItem(
                id: "T002",
                title: "Verify shared group member status badges",
                status: .planned,
                priority: .p1,
                assignee: "design",
                waitingOn: .user,
                rev: 1
            ),
            NativeTaskItem(
                id: "T003",
                title: "Complete native workspace migration",
                status: .done,
                priority: .p1,
                assignee: "ios",
                outcome: "Pure SwiftUI workspace tools ready",
                rev: 4
            ),
        ]

        let actors: [NativeGroupActor] = [
            NativeGroupActor(
                id: "claude-1",
                title: "Foreman",
                role: .foreman,
                runtime: "claude",
                command: "claude --model opus --effort high",
                enabled: true,
                running: true,
                presenceState: .working,
                currentTaskID: "T001"
            ),
            NativeGroupActor(
                id: "ethanai-developer",
                title: "iOS Dev",
                role: .peer,
                runtime: "antigravity",
                runtimeMode: "acp",
                command: "agy --model gemini-4-neon-high",
                enabled: true,
                running: true,
                presenceState: .free,
                unreadCount: 2
            ),
            NativeGroupActor(
                id: "codex-apple",
                title: "Apple Release",
                role: .peer,
                runtime: "codex",
                command: "codex -m gpt-5.4 -c model_reasoning_effort=high",
                enabled: true,
                running: false,
                presenceState: .blocked,
                attentionReason: "Waiting for terminal approval",
                isRemote: true,
                remoteOwner: "waterbang"
            ),
        ]

        let group = NativeGroupDetail(
            id: groupID,
            title: "cccc",
            topic: "100% native iOS client",
            state: .active,
            workspacePath: "/Users/ethan/workspace/cccc",
            isArchived: false,
            settings: NativeGroupSettings(),
            sharedStatus: NativeSharedGroupStatus(
                isShared: true,
                role: "member",
                localHandle: "ethanai",
                members: [
                    NativeSharedGroupMember(id: "m1", handle: "waterbang", role: "host", online: true, agentCount: 4),
                    NativeSharedGroupMember(id: "m2", handle: "ethanai", role: "member", online: true, agentCount: 2),
                ]
            ),
            connections: [
                NativeGroupConnectionInfo(id: "inst:mac-studio", displayName: "Mac Studio", kind: "instance", status: "fresh"),
            ]
        )

        return InMemoryWorkspaceToolsService(
            tasksByGroup: [groupID: tasks],
            actorsByGroup: [groupID: actors],
            groupsByID: [groupID: group]
        )
    }

    public func fetchTasks(groupID: String, query: String?, assignee: String?, attention: String?) async throws -> NativeTasksSnapshot {
        var list = tasksByGroup[groupID] ?? []
        if let q = query?.nonEmpty?.lowercased() {
            list = list.filter {
                $0.id.lowercased().contains(q)
                || $0.title.lowercased().contains(q)
                || $0.notes.lowercased().contains(q)
                || ($0.assignee?.lowercased().contains(q) ?? false)
            }
        }
        if let a = assignee?.nonEmpty {
            list = list.filter { $0.assignee == a }
        }
        if attention == "waiting_user" {
            list = list.filter { $0.waitingOn == .user }
        }
        return NativeTasksSnapshot(
            active: list.filter { $0.status == .active },
            planned: list.filter { $0.status == .planned },
            done: list.filter { $0.status == .done },
            tasksVersion: "mem-\(list.count)"
        )
    }

    public func createTask(groupID: String, draft: NativeTaskDraft) async throws -> String {
        nextTaskNumber += 1
        let id = "T\(nextTaskNumber)"
        let item = NativeTaskItem(
            id: id,
            title: draft.title.trimmingCharacters(in: .whitespacesAndNewlines),
            status: draft.status,
            priority: draft.priority,
            assignee: draft.assignee?.nonEmpty,
            outcome: draft.outcome,
            notes: draft.notes,
            checklist: draft.checklist,
            waitingOn: draft.waitingOn,
            rev: 1
        )
        tasksByGroup[groupID, default: []].insert(item, at: 0)
        return id
    }

    public func updateTask(groupID: String, taskID: String, draft: NativeTaskDraft, expectedRev: Int?, originalStatus: NativeTaskStatus) async throws {
        guard var list = tasksByGroup[groupID], let idx = list.firstIndex(where: { $0.id == taskID }) else {
            throw WorkspaceToolsError(status: 404, code: "task_not_found", message: "Task not found.")
        }
        if let expectedRev, let currentRev = list[idx].rev, currentRev != expectedRev {
            throw WorkspaceToolsError(status: 409, code: "task_conflict", message: "Task was updated elsewhere.")
        }
        list[idx].title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        list[idx].status = draft.status
        list[idx].priority = draft.priority
        list[idx].assignee = draft.assignee?.nonEmpty
        list[idx].outcome = draft.outcome
        list[idx].notes = draft.notes
        list[idx].checklist = draft.checklist
        list[idx].waitingOn = draft.waitingOn
        list[idx].rev = (list[idx].rev ?? 0) + 1
        tasksByGroup[groupID] = list
    }

    public func moveTask(groupID: String, taskID: String, status: NativeTaskStatus, expectedRev: Int?) async throws {
        guard var list = tasksByGroup[groupID], let idx = list.firstIndex(where: { $0.id == taskID }) else {
            throw WorkspaceToolsError(status: 404, code: "task_not_found", message: "Task not found.")
        }
        if let expectedRev, let currentRev = list[idx].rev, currentRev != expectedRev {
            throw WorkspaceToolsError(status: 409, code: "task_conflict", message: "Task was updated elsewhere.")
        }
        list[idx].status = status
        list[idx].rev = (list[idx].rev ?? 0) + 1
        tasksByGroup[groupID] = list
    }

    public func deleteTask(groupID: String, taskID: String, expectedRev: Int?) async throws {
        tasksByGroup[groupID]?.removeAll { $0.id == taskID }
    }

    public func fetchActors(groupID: String) async throws -> [NativeGroupActor] {
        actorsByGroup[groupID] ?? []
    }

    public func fetchRuntimes() async throws -> [NativeRuntimeOption] {
        runtimes
    }

    public func fetchRuntimeModels(runtime: String, refresh: Bool) async throws -> [NativeRuntimeModelOption] {
        modelsByRuntime[runtime] ?? []
    }

    public func fetchChets() async throws -> [NativeChetOption] {
        chets
    }

    public func addActor(groupID: String, input: NativeActorCreateInput) async throws -> NativeGroupActor {
        let actor = NativeGroupActor(
            id: input.actorID,
            title: input.title,
            role: input.role,
            runtime: input.runtime,
            runtimeMode: input.runtimeMode,
            command: input.command,
            enabled: true,
            running: true,
            presenceState: .free
        )
        actorsByGroup[groupID, default: []].append(actor)
        return actor
    }

    public func addChetMember(groupID: String, input: NativeChetMemberInput) async throws -> NativeGroupActor {
        let actor = NativeGroupActor(
            id: input.chetID.isEmpty ? "chet" : input.chetID,
            title: input.title.isEmpty ? "Chet" : input.title,
            role: .peer,
            runtime: "chet",
            enabled: true,
            running: true,
            presenceState: .free,
            isChet: true
        )
        actorsByGroup[groupID, default: []].append(actor)
        return actor
    }

    public func updateActor(groupID: String, actorID: String, input: NativeActorUpdateInput) async throws {
        guard var list = actorsByGroup[groupID], let idx = list.firstIndex(where: { $0.id == actorID }) else { return }
        if let title = input.title { list[idx].title = title }
        if let runtime = input.runtime { list[idx].runtime = runtime }
        if let mode = input.runtimeMode { list[idx].runtimeMode = mode }
        if let command = input.command { list[idx].command = command }
        actorsByGroup[groupID] = list
    }

    public func startActor(groupID: String, actorID: String) async throws {
        guard var list = actorsByGroup[groupID], let idx = list.firstIndex(where: { $0.id == actorID }) else { return }
        list[idx].running = true
        list[idx].presenceState = .free
        list[idx].attentionReason = nil
        actorsByGroup[groupID] = list
    }

    public func stopActor(groupID: String, actorID: String) async throws {
        guard var list = actorsByGroup[groupID], let idx = list.firstIndex(where: { $0.id == actorID }) else { return }
        list[idx].running = false
        list[idx].presenceState = .stopped
        actorsByGroup[groupID] = list
    }

    public func restartActor(groupID: String, actorID: String) async throws {
        try await startActor(groupID: groupID, actorID: actorID)
    }

    public func removeActor(groupID: String, actorID: String) async throws {
        actorsByGroup[groupID]?.removeAll { $0.id == actorID }
    }

    public func fetchGroupDetail(groupID: String) async throws -> NativeGroupDetail {
        groupsByID[groupID] ?? NativeGroupDetail(id: groupID, title: groupID)
    }

    public func createGroup(input: NativeGroupCreateInput) async throws -> String {
        nextGroupNumber += 1
        let id = "g_mem_\(nextGroupNumber)"
        groupsByID[id] = NativeGroupDetail(
            id: id,
            title: input.title,
            topic: input.topic,
            state: .active,
            workspacePath: input.workspacePath
        )
        return id
    }

    public func updateGroupMeta(groupID: String, title: String, topic: String) async throws {
        var detail = groupsByID[groupID] ?? NativeGroupDetail(id: groupID, title: title)
        detail.title = title
        detail.topic = topic
        groupsByID[groupID] = detail
    }

    public func updateGroupSettings(groupID: String, settings: NativeGroupSettings) async throws {
        var detail = groupsByID[groupID] ?? NativeGroupDetail(id: groupID, title: groupID)
        detail.settings = settings
        groupsByID[groupID] = detail
    }

    public func setGroupState(groupID: String, state: NativeGroupLifecycleState) async throws {
        var detail = groupsByID[groupID] ?? NativeGroupDetail(id: groupID, title: groupID)
        detail.state = state
        groupsByID[groupID] = detail
    }

    public func setGroupArchived(groupID: String, archived: Bool) async throws {
        var detail = groupsByID[groupID] ?? NativeGroupDetail(id: groupID, title: groupID)
        detail.isArchived = archived
        groupsByID[groupID] = detail
    }
}
