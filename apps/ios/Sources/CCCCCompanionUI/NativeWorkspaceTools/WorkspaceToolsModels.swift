import CCCCCompanionCore
import Foundation

// MARK: - Error

/// M4 原生工具层统一错误类型，可无损承接 M1 `WorkspaceError` 与 HTTP/解码错误。
public struct WorkspaceToolsError: Error, LocalizedError, Sendable, Equatable {
    public let status: Int
    public let code: String
    public let message: String

    public init(status: Int = 0, code: String, message: String) {
        self.status = status
        self.code = code
        self.message = message
    }

    public var errorDescription: String? {
        message.isEmpty ? code : message
    }

    public var isConflict: Bool {
        status == 409 || code == "task_conflict" || code == "version_conflict" || code == "task_changed"
    }

    public static func from(_ error: any Error, language: CompanionLanguage = .zhHans) -> WorkspaceToolsError {
        if let toolsError = error as? WorkspaceToolsError {
            return toolsError
        }
        if let wsError = error as? WorkspaceError {
            let localized: String
            if wsError.status == 409
                || wsError.code == "task_conflict"
                || wsError.code == "version_conflict"
                || wsError.code == "task_changed"
            {
                localized = WorkspaceToolsStrings.t("tasks.conflictError", language: language)
            } else if wsError.status == 401 || wsError.code == "auth_required" {
                localized = WorkspaceToolsStrings.t("common.authRequired", language: language)
            } else if wsError.status == 403 || wsError.code == "admin_required" {
                localized = WorkspaceToolsStrings.t("common.adminRequired", language: language)
            } else if wsError.status == 400 && wsError.code == "invalid_args" {
                localized = WorkspaceToolsStrings.t("tasks.archiveInsteadHint", language: language)
            } else {
                localized = WorkspaceToolsStrings.t("common.errorGeneric", language: language)
            }
            return WorkspaceToolsError(
                status: wsError.status,
                code: wsError.code,
                message: localized
            )
        }
        let nsError = error as NSError
        return WorkspaceToolsError(
            status: nsError.code,
            code: nsError.domain,
            message: WorkspaceToolsStrings.t("common.errorGeneric", language: language)
        )
    }
}

// MARK: - Tasks

public enum NativeTaskStatus: String, CaseIterable, Sendable, Codable, Hashable, Identifiable {
    case active
    case planned
    case done
    case archived

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .active: return WorkspaceToolsStrings.t("tasks.sectionActive", language: language)
        case .planned: return WorkspaceToolsStrings.t("tasks.sectionPlanned", language: language)
        case .done: return WorkspaceToolsStrings.t("tasks.sectionDone", language: language)
        case .archived: return WorkspaceToolsStrings.t("tasks.sectionArchived", language: language)
        }
    }
}

public enum NativeTaskPriority: String, CaseIterable, Sendable, Codable, Hashable, Identifiable {
    case p0
    case p1
    case p2
    case p3
    case none

    public var id: String { rawValue }

    public var wireValue: String {
        self == .none ? "" : rawValue.uppercased()
    }

    public var shortBadge: String? {
        self == .none ? nil : rawValue.uppercased()
    }

    public var sortRank: Int {
        switch self {
        case .p0: return 0
        case .p1: return 1
        case .p2: return 2
        case .p3: return 3
        case .none: return 4
        }
    }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .p0: return WorkspaceToolsStrings.t("tasks.priorityP0", language: language)
        case .p1: return WorkspaceToolsStrings.t("tasks.priorityP1", language: language)
        case .p2: return WorkspaceToolsStrings.t("tasks.priorityP2", language: language)
        case .p3: return WorkspaceToolsStrings.t("tasks.priorityP3", language: language)
        case .none: return WorkspaceToolsStrings.t("common.none", language: language)
        }
    }

    public static func parse(_ raw: String?) -> NativeTaskPriority {
        switch (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "p0", "urgent", "critical": return .p0
        case "p1", "high": return .p1
        case "p2", "medium", "normal": return .p2
        case "p3", "low": return .p3
        default: return .none
        }
    }
}

public enum NativeTaskWaitingOn: String, CaseIterable, Sendable, Codable, Hashable, Identifiable {
    case none
    case user
    case actor
    case external

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .none: return WorkspaceToolsStrings.t("tasks.waitingNone", language: language)
        case .user: return WorkspaceToolsStrings.t("tasks.waitingUser", language: language)
        case .actor: return WorkspaceToolsStrings.t("tasks.waitingActor", language: language)
        case .external: return WorkspaceToolsStrings.t("tasks.waitingExternal", language: language)
        }
    }

    public static func parse(_ raw: String?) -> NativeTaskWaitingOn {
        NativeTaskWaitingOn(rawValue: (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) ?? .none
    }
}

public struct NativeTaskChecklistItem: Sendable, Codable, Hashable, Identifiable {
    public var id: String
    public var text: String
    public var status: String

    public init(id: String = UUID().uuidString, text: String, status: String = "pending") {
        self.id = id
        self.text = text
        self.status = status
    }

    public var isDone: Bool {
        status == "done"
    }

    public mutating func toggleDone() {
        status = isDone ? "pending" : "done"
    }

    public func toJSON() -> JSONValue {
        .object([
            "id": .string(id),
            "text": .string(text),
            "status": .string(status),
        ])
    }
}

public struct NativeTaskItem: Sendable, Hashable, Identifiable {
    public let id: String
    public var title: String
    public var status: NativeTaskStatus
    public var priority: NativeTaskPriority
    public var assignee: String?
    public var outcome: String
    public var notes: String
    public var checklist: [NativeTaskChecklistItem]
    public var waitingOn: NativeTaskWaitingOn
    public var blockedBy: [String]
    public var handoffTo: String?
    public var parentID: String?
    public var linkedMessageID: String?
    public var rev: Int?
    public var updatedAt: String?

    public init(
        id: String,
        title: String,
        status: NativeTaskStatus = .planned,
        priority: NativeTaskPriority = .none,
        assignee: String? = nil,
        outcome: String = "",
        notes: String = "",
        checklist: [NativeTaskChecklistItem] = [],
        waitingOn: NativeTaskWaitingOn = .none,
        blockedBy: [String] = [],
        handoffTo: String? = nil,
        parentID: String? = nil,
        linkedMessageID: String? = nil,
        rev: Int? = 0,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.title = title
        self.status = status
        self.priority = priority
        self.assignee = assignee
        self.outcome = outcome
        self.notes = notes
        self.checklist = checklist
        self.waitingOn = waitingOn
        self.blockedBy = blockedBy
        self.handoffTo = handoffTo
        self.parentID = parentID
        self.linkedMessageID = linkedMessageID
        self.rev = rev
        self.updatedAt = updatedAt
    }

    public var isBlocked: Bool {
        !blockedBy.isEmpty || waitingOn == .actor || waitingOn == .external
    }

    public var needsAttention: Bool {
        status != .done && status != .archived && (waitingOn == .user || isBlocked || (handoffTo?.isEmpty == false))
    }

    public var completedChecklistCount: Int {
        checklist.filter(\.isDone).count
    }
}

public struct NativeTaskDraft: Sendable, Hashable {
    public var title: String
    public var status: NativeTaskStatus
    public var priority: NativeTaskPriority
    public var assignee: String?
    public var outcome: String
    public var notes: String
    public var checklist: [NativeTaskChecklistItem]
    public var waitingOn: NativeTaskWaitingOn

    public init(
        title: String = "",
        status: NativeTaskStatus = .planned,
        priority: NativeTaskPriority = .none,
        assignee: String? = nil,
        outcome: String = "",
        notes: String = "",
        checklist: [NativeTaskChecklistItem] = [],
        waitingOn: NativeTaskWaitingOn = .none
    ) {
        self.title = title
        self.status = status
        self.priority = priority
        self.assignee = assignee
        self.outcome = outcome
        self.notes = notes
        self.checklist = checklist
        self.waitingOn = waitingOn
    }

    public init(from task: NativeTaskItem) {
        self.title = task.title
        self.status = task.status
        self.priority = task.priority
        self.assignee = task.assignee
        self.outcome = task.outcome
        self.notes = task.notes
        self.checklist = task.checklist
        self.waitingOn = task.waitingOn
    }
}

public struct NativeTasksSnapshot: Sendable, Equatable {
    public var active: [NativeTaskItem]
    public var planned: [NativeTaskItem]
    public var done: [NativeTaskItem]
    public var doneTotalCount: Int
    public var tasksVersion: String

    public init(
        active: [NativeTaskItem] = [],
        planned: [NativeTaskItem] = [],
        done: [NativeTaskItem] = [],
        doneTotalCount: Int? = nil,
        tasksVersion: String = ""
    ) {
        self.active = active
        self.planned = planned
        self.done = done
        self.doneTotalCount = doneTotalCount ?? done.count
        self.tasksVersion = tasksVersion
    }

    public var allTasks: [NativeTaskItem] {
        active + planned + done
    }
}

// MARK: - Members & Runtimes

public enum NativeActorPresenceState: String, Sendable, Hashable, CaseIterable {
    case working
    case free
    case blocked
    case stopped
    case unknown

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .working: return WorkspaceToolsStrings.t("members.stateWorking", language: language)
        case .free: return WorkspaceToolsStrings.t("members.stateFree", language: language)
        case .blocked: return WorkspaceToolsStrings.t("members.stateBlocked", language: language)
        case .stopped: return WorkspaceToolsStrings.t("members.stateStopped", language: language)
        case .unknown: return WorkspaceToolsStrings.t("members.stateUnknown", language: language)
        }
    }
}

public enum NativeActorRole: String, Sendable, Hashable, CaseIterable, Identifiable {
    case foreman
    case peer

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .foreman: return WorkspaceToolsStrings.t("members.roleForeman", language: language)
        case .peer: return WorkspaceToolsStrings.t("members.rolePeer", language: language)
        }
    }
}

public struct NativeGroupActor: Sendable, Hashable, Identifiable {
    public let id: String
    public var title: String
    public var role: NativeActorRole
    public var runtime: String
    public var runtimeMode: String
    public var command: String
    public var enabled: Bool
    public var running: Bool
    public var presenceState: NativeActorPresenceState
    public var attentionReason: String?
    public var currentTaskID: String?
    public var unreadCount: Int
    public var isRemote: Bool
    public var remoteOwner: String?
    public var isChet: Bool
    public var modelLabel: String?
    public var effortLabel: String?

    public init(
        id: String,
        title: String = "",
        role: NativeActorRole = .peer,
        runtime: String = "claude",
        runtimeMode: String = "default",
        command: String = "",
        enabled: Bool = true,
        running: Bool = false,
        presenceState: NativeActorPresenceState = .stopped,
        attentionReason: String? = nil,
        currentTaskID: String? = nil,
        unreadCount: Int = 0,
        isRemote: Bool = false,
        remoteOwner: String? = nil,
        isChet: Bool = false,
        modelLabel: String? = nil,
        effortLabel: String? = nil
    ) {
        self.id = id
        self.title = title
        self.role = role
        self.runtime = runtime
        self.runtimeMode = runtimeMode
        self.command = command
        self.enabled = enabled
        self.running = running
        self.presenceState = presenceState
        self.attentionReason = attentionReason
        self.currentTaskID = currentTaskID
        self.unreadCount = unreadCount
        self.isRemote = isRemote
        self.remoteOwner = remoteOwner
        self.isChet = isChet
        self.modelLabel = modelLabel
        self.effortLabel = effortLabel
    }

    public var displayName: String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? id : trimmed
    }

    public var effectiveModelSummary: String? {
        let parsedModel = WorkspaceRuntimeCommandCodec.readModel(runtime: runtime, command: command)
        let parsedEffort = WorkspaceRuntimeCommandCodec.readEffort(runtime: runtime, command: command)
        let model = modelLabel?.nonEmpty ?? parsedModel?.nonEmpty
        let effort = effortLabel?.nonEmpty ?? parsedEffort?.nonEmpty
        switch (model, effort) {
        case let (m?, e?): return "\(m) · \(e)"
        case let (m?, nil): return m
        case let (nil, e?): return e
        case (nil, nil): return nil
        }
    }
}

public struct NativeRuntimeOption: Sendable, Hashable, Identifiable {
    public let id: String
    public let displayName: String
    public let available: Bool
    public let recommendedCommand: String
    public let supportedModes: [String]
    public let defaultMode: String

    public init(
        id: String,
        displayName: String,
        available: Bool,
        recommendedCommand: String = "",
        supportedModes: [String] = ["default"],
        defaultMode: String = "default"
    ) {
        self.id = id
        self.displayName = displayName
        self.available = available
        self.recommendedCommand = recommendedCommand
        self.supportedModes = supportedModes
        self.defaultMode = defaultMode
    }

    public var supportsACP: Bool {
        supportedModes.contains("acp")
    }

    public var supportsDynamicModels: Bool {
        id == "claude" || id == "codex" || id == "antigravity"
    }
}

public struct NativeRuntimeModelOption: Sendable, Hashable, Identifiable {
    public let id: String
    public let label: String
    public let description: String?
    public let isDefault: Bool
    public let defaultEffort: String?
    public let efforts: [String]

    public init(
        id: String,
        label: String,
        description: String? = nil,
        isDefault: Bool = false,
        defaultEffort: String? = nil,
        efforts: [String] = []
    ) {
        self.id = id
        self.label = label
        self.description = description
        self.isDefault = isDefault
        self.defaultEffort = defaultEffort
        self.efforts = efforts
    }
}

public struct NativeChetOption: Sendable, Hashable, Identifiable {
    public let id: String
    public let name: String
    public let runtime: String?
    public let model: String?

    public init(id: String, name: String, runtime: String? = nil, model: String? = nil) {
        self.id = id
        self.name = name
        self.runtime = runtime
        self.model = model
    }
}

public struct NativeActorCreateInput: Sendable, Hashable {
    public var actorID: String
    public var title: String
    public var role: NativeActorRole
    public var runtime: String
    public var runtimeMode: String
    public var command: String

    public init(
        actorID: String,
        title: String = "",
        role: NativeActorRole = .peer,
        runtime: String = "claude",
        runtimeMode: String = "default",
        command: String = ""
    ) {
        self.actorID = actorID
        self.title = title
        self.role = role
        self.runtime = runtime
        self.runtimeMode = runtimeMode
        self.command = command
    }
}

public struct NativeActorUpdateInput: Sendable, Hashable {
    public var title: String?
    public var runtime: String?
    public var runtimeMode: String?
    public var command: String?
    public var applyLive: Bool

    public init(
        title: String? = nil,
        runtime: String? = nil,
        runtimeMode: String? = nil,
        command: String? = nil,
        applyLive: Bool = false
    ) {
        self.title = title
        self.runtime = runtime
        self.runtimeMode = runtimeMode
        self.command = command
        self.applyLive = applyLive
    }
}

public struct NativeChetMemberInput: Sendable, Hashable {
    public var chetID: String
    public var title: String
    public var defaultScopeKey: String
    public var memoryWhenShared: Bool

    public init(
        chetID: String,
        title: String,
        defaultScopeKey: String = "",
        memoryWhenShared: Bool = false
    ) {
        self.chetID = chetID
        self.title = title
        self.defaultScopeKey = defaultScopeKey
        self.memoryWhenShared = memoryWhenShared
    }
}

// MARK: - Groups, Settings, Shared & Connect

public enum NativeGroupLifecycleState: String, CaseIterable, Sendable, Hashable, Identifiable {
    case active
    case idle
    case paused
    case stopped

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .active: return WorkspaceToolsStrings.t("settings.stateActive", language: language)
        case .idle: return WorkspaceToolsStrings.t("settings.stateIdle", language: language)
        case .paused: return WorkspaceToolsStrings.t("settings.statePaused", language: language)
        case .stopped: return WorkspaceToolsStrings.t("settings.stateStopped", language: language)
        }
    }
}

public struct NativeGroupSettings: Sendable, Hashable {
    public var defaultSendTo: String
    public var mailNoticeAfterSeconds: Int
    public var mailNoticeIdleAfterSeconds: Int
    public var replyNoticeAfterSeconds: Int
    public var terminalTranscriptVisibility: String

    public init(
        defaultSendTo: String = "foreman",
        mailNoticeAfterSeconds: Int = 1800,
        mailNoticeIdleAfterSeconds: Int = 60,
        replyNoticeAfterSeconds: Int = 900,
        terminalTranscriptVisibility: String = "foreman"
    ) {
        self.defaultSendTo = defaultSendTo
        self.mailNoticeAfterSeconds = mailNoticeAfterSeconds
        self.mailNoticeIdleAfterSeconds = mailNoticeIdleAfterSeconds
        self.replyNoticeAfterSeconds = replyNoticeAfterSeconds
        self.terminalTranscriptVisibility = terminalTranscriptVisibility
    }
}

public struct NativeGroupLayout: Sendable, Hashable {
    public var order: [String]
    public var archived: [String]

    public init(order: [String] = [], archived: [String] = []) {
        self.order = order
        self.archived = archived
    }
}

public struct NativeSharedGroupMember: Sendable, Hashable, Identifiable {
    public let id: String
    public let handle: String
    public let role: String
    public let online: Bool
    public let agentCount: Int

    public init(id: String, handle: String, role: String = "member", online: Bool = false, agentCount: Int = 0) {
        self.id = id
        self.handle = handle
        self.role = role
        self.online = online
        self.agentCount = agentCount
    }
}

public struct NativeSharedGroupStatus: Sendable, Hashable {
    public let isShared: Bool
    public let role: String?
    public let localHandle: String?
    public let members: [NativeSharedGroupMember]

    public init(
        isShared: Bool = false,
        role: String? = nil,
        localHandle: String? = nil,
        members: [NativeSharedGroupMember] = []
    ) {
        self.isShared = isShared
        self.role = role
        self.localHandle = localHandle
        self.members = members
    }
}

public struct NativeGroupConnectionInfo: Sendable, Hashable, Identifiable {
    public let id: String
    public let displayName: String
    public let targetGroupName: String?
    public let kind: String
    public let status: String

    public init(
        id: String,
        displayName: String,
        targetGroupName: String? = nil,
        kind: String = "instance",
        status: String = "approved"
    ) {
        self.id = id
        self.displayName = displayName
        self.targetGroupName = targetGroupName
        self.kind = kind
        self.status = status
    }
}

public struct NativeGroupDetail: Sendable, Hashable, Identifiable {
    public let id: String
    public var title: String
    public var topic: String
    public var state: NativeGroupLifecycleState
    public var workspacePath: String?
    public var isArchived: Bool
    public var settings: NativeGroupSettings
    public var sharedStatus: NativeSharedGroupStatus
    public var connections: [NativeGroupConnectionInfo]
    public var remoteActors: [NativeGroupActor]

    public init(
        id: String,
        title: String,
        topic: String = "",
        state: NativeGroupLifecycleState = .active,
        workspacePath: String? = nil,
        isArchived: Bool = false,
        settings: NativeGroupSettings = NativeGroupSettings(),
        sharedStatus: NativeSharedGroupStatus = NativeSharedGroupStatus(),
        connections: [NativeGroupConnectionInfo] = [],
        remoteActors: [NativeGroupActor] = []
    ) {
        self.id = id
        self.title = title
        self.topic = topic
        self.state = state
        self.workspacePath = workspacePath
        self.isArchived = isArchived
        self.settings = settings
        self.sharedStatus = sharedStatus
        self.connections = connections
        self.remoteActors = remoteActors
    }
}

public enum NativeGroupTemplate: String, CaseIterable, Sendable, Hashable, Identifiable {
    case blank
    case engineering
    case research
    case operations

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .blank: return WorkspaceToolsStrings.t("groups.templateBlank", language: language)
        case .engineering: return WorkspaceToolsStrings.t("groups.templateEngineering", language: language)
        case .research: return WorkspaceToolsStrings.t("groups.templateResearch", language: language)
        case .operations: return WorkspaceToolsStrings.t("groups.templateOps", language: language)
        }
    }

    public func defaultTopic(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch (self, language.resolved) {
        case (.blank, _): return ""
        case (.engineering, .zhHans): return "功能开发、代码评审与测试验证"
        case (.engineering, .ja): return "機能開発・コードレビュー・検証"
        case (.engineering, .en): return "Feature implementation, review, and verification"
        case (.research, .zhHans): return "资料调研、方案对比与结论输出"
        case (.research, .ja): return "調査・比較検討・まとめ"
        case (.research, .en): return "Research, comparisons, and decision notes"
        case (.operations, .zhHans): return "版本发布、线上巡检与故障排查"
        case (.operations, .ja): return "リリース・監視・トラブル対応"
        case (.operations, .en): return "Releases, health checks, and incident response"
        }
    }
}

public struct NativeGroupCreateInput: Sendable, Hashable {
    public var title: String
    public var topic: String
    public var workspacePath: String?

    public init(title: String, topic: String = "", workspacePath: String? = nil) {
        self.title = title
        self.topic = topic
        self.workspacePath = workspacePath
    }
}
