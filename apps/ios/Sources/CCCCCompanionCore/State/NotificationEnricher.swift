import CryptoKit
import Foundation

/// 交互式通知类别与动作标识（主 App 与 NotificationServiceExtension 共用）。
public enum CompanionNotificationIdentifiers {
    public static let approvalCategory = "NEEDS_YOU_APPROVAL"
    public static let replyCategory = "NEEDS_YOU_REPLY"
    public static let infoCategory = "NEEDS_YOU_INFO"

    public static let approveAction = "ACTION_APPROVE"
    public static let denyAction = "ACTION_DENY"
    public static let quickReplyAction = "ACTION_QUICK_REPLY"

    public static let userInfoHostId = "cccc_host_id"
    public static let userInfoGroupId = "cccc_group_id"
    public static let userInfoActorId = "cccc_actor_id"
    public static let userInfoItemId = "cccc_item_id"
    public static let userInfoEventId = "cccc_event_id"
    public static let userInfoApprovalId = "cccc_approval_id"
    public static let userInfoGeneration = "cccc_generation"
    public static let userInfoInteractionKind = "cccc_interaction_kind"
    public static let userInfoKind = "cccc_event_kind"
}

/// 通知增强结果（供 `UNNotificationServiceExtension` 与前台本地通知直接填充 `UNMutableNotificationContent`）。
public struct EnrichedNotificationPayload: Sendable, Equatable {
    public let title: String
    public let subtitle: String
    public let body: String
    public let categoryIdentifier: String
    /// nil keeps the device’s current badge when a wake no longer has a target.
    public let badgeCount: Int?
    public let threadIdentifier: String
    public let userInfo: [String: String]

    public init(
        title: String,
        subtitle: String,
        body: String,
        categoryIdentifier: String,
        badgeCount: Int?,
        threadIdentifier: String,
        userInfo: [String: String]
    ) {
        self.title = title
        self.subtitle = subtitle
        self.body = body
        self.categoryIdentifier = categoryIdentifier
        self.badgeCount = badgeCount
        self.threadIdentifier = threadIdentifier
        self.userInfo = userInfo
    }
}

extension NeedsYouItem {
    /// Same length-prefixed UTF-8 fields as ItemWake::from_item. Exclude
    /// display text and timestamps that can change while an approval is open.
    public var wakeId: String? {
        let anchor: String?
        switch kind {
        case .waitingApproval: anchor = approvalId
        case .waitingReply: anchor = sourceEventId
        case .memberError, .doneUnread: anchor = since
        }
        guard let anchor, !anchor.isEmpty else { return nil }
        let scope = kind == .waitingApproval ? generation ?? "" : ""
        let fields = [hostId, groupId, actorId, kind.rawValue, scope, anchor]
        let bytes = fields.map { "\($0.utf8.count):\($0)" }.joined().utf8
        return SHA256.hash(data: Data(bytes)).map { String(format: "%02x", $0) }.joined()
    }
}

/// 将 wake-only APNs 载荷安全地扩充为本地可读通知。
///
/// APNs 只携带主机、类型与可选的不透明标识，本组件在设备端直接向已配对的 Host 拉取轻量摘要，
/// 保证第三方推送通道永远看不到任何对话内容、组标题或成员名。
public struct WakeNotificationEnricher: Sendable {
    /// 严守 iOS `UNNotificationServiceExtension` ~25s 硬时间上限，留足安全裕量。
    public static let defaultTimeoutSeconds: TimeInterval = 15

    private let hostStore: HostStore
    private let adapter: any ClientCoreAdapter
    private let timeoutSeconds: TimeInterval
    private let preferencesStore: CompanionPreferencesStore

    public init(
        hostStore: HostStore = HostStore(),
        adapter: any ClientCoreAdapter = CompositeClientAdapter.makeDefaultLiveAdapter(),
        timeoutSeconds: TimeInterval = WakeNotificationEnricher.defaultTimeoutSeconds,
        preferencesStore: CompanionPreferencesStore = CompanionPreferencesStore()
    ) {
        self.hostStore = hostStore
        self.adapter = adapter
        self.timeoutSeconds = max(1, timeoutSeconds)
        self.preferencesStore = preferencesStore
    }

    public func enrich(wakePayload: PushWakePayload) async -> EnrichedNotificationPayload {
        _ = CompanionLanguagePreference.reloadFromStorage()
        let hosts = await hostStore.loadHosts()
        guard let host = hosts.first(where: { $0.hostId == wakePayload.hostId && !$0.isRevoked }) else {
            return fallbackPayload(for: wakePayload, hostName: nil)
        }

        guard let wakeId = wakePayload.wakeId, wakeId.utf8.count == 64 else {
            return fallbackPayload(for: wakePayload, hostName: host.displayName, inboxChanged: true)
        }
        do {
            let summary = try await fetchNeedsYouWithTimeout(host: host)
            let dismissed = preferencesStore.loadDismissedErrors()
            func active(_ item: NeedsYouItem) -> Bool {
                !item.isResolved && !item.isDismissed(in: dismissed)
            }
            let activeItems = summary.items.filter { $0.hostId == host.hostId && active($0) }
            let matches = activeItems.filter { $0.kind == wakePayload.eventKind && $0.wakeId == wakeId }
            guard summary.hostId == host.hostId, matches.count == 1, let item = matches.first else {
                return fallbackPayload(for: wakePayload, hostName: host.displayName, inboxChanged: true)
            }

            let groupTitle = summary.groups.first(where: { $0.groupId == item.groupId })?.title
                ?? item.groupTitleHint
                ?? item.groupId
            // Wake only the named host. Missing data from another host must
            // not replace the global badge with this host's partial count.
            let others = hosts.filter { !$0.isRevoked && $0.hostId != host.hostId }
            var badge: Int? = activeItems.filter { $0.kind.defaultBucket == .needsYou }.count
            if !others.isEmpty {
                let cached = await adapter.cachedRefreshOutcomes(for: others) ?? []
                for other in others {
                    guard let snapshot = cached.first(where: { $0.hostId == other.hostId })?.summary,
                          snapshot.hostId == other.hostId else {
                        badge = nil
                        break
                    }
                    let count = snapshot.items.filter {
                        $0.hostId == other.hostId && active($0) && $0.kind.defaultBucket == .needsYou
                    }.count
                    badge = badge.map { $0 + count }
                }
            }
            return Self.buildPayload(
                item: item,
                hostName: host.displayName,
                groupTitle: groupTitle,
                badgeCount: badge
            )
        } catch {
            return fallbackPayload(for: wakePayload, hostName: host.displayName)
        }
    }

    private func fetchNeedsYouWithTimeout(host: HostRecord) async throws -> NeedsYouSummary {
        let limit = timeoutSeconds
        let currentAdapter = adapter
        return try await withThrowingTaskGroup(of: NeedsYouSummary.self) { group in
            group.addTask {
                try await currentAdapter.fetchNeedsYou(host: host)
            }
            group.addTask {
                try await Task.sleep(for: .seconds(limit))
                throw ClientCoreError.hostUnreachable("Notification enrichment timed out.")
            }
            guard let first = try await group.next() else {
                throw ClientCoreError.hostUnreachable("Notification enrichment cancelled.")
            }
            group.cancelAll()
            return first
        }
    }

    public static func buildPayload(
        item: NeedsYouItem,
        hostName: String,
        groupTitle: String,
        badgeCount: Int?
    ) -> EnrichedNotificationPayload {
        let category: String
        switch item.kind {
        case .waitingApproval:
            category = CompanionNotificationIdentifiers.approvalCategory
        case .waitingReply:
            category = CompanionNotificationIdentifiers.replyCategory
        case .memberError, .doneUnread:
            category = CompanionNotificationIdentifiers.infoCategory
        }

        var info: [String: String] = [
            CompanionNotificationIdentifiers.userInfoHostId: item.hostId,
            CompanionNotificationIdentifiers.userInfoGroupId: item.groupId,
            CompanionNotificationIdentifiers.userInfoActorId: item.actorId,
            CompanionNotificationIdentifiers.userInfoItemId: item.id,
            CompanionNotificationIdentifiers.userInfoKind: item.kind.rawValue,
        ]
        if let eventId = item.sourceEventId {
            info[CompanionNotificationIdentifiers.userInfoEventId] = eventId
        }
        if let approvalId = item.approvalId {
            info[CompanionNotificationIdentifiers.userInfoApprovalId] = approvalId
        }
        if let generation = item.generation {
            info[CompanionNotificationIdentifiers.userInfoGeneration] = generation
        }
        if let interactionKind = item.interactionKind {
            info[CompanionNotificationIdentifiers.userInfoInteractionKind] = interactionKind
        }

        return EnrichedNotificationPayload(
            title: "\(hostName) · \(groupTitle)",
            subtitle: "\(item.actorId) · \(item.kind.shortLabel)",
            body: item.displaySummary,
            categoryIdentifier: category,
            badgeCount: badgeCount,
            threadIdentifier: "\(item.hostId)::\(item.groupId)",
            userInfo: info
        )
    }

    private func fallbackPayload(
        for wake: PushWakePayload,
        hostName: String?,
        inboxChanged: Bool = false
    ) -> EnrichedNotificationPayload {
        let title = hostName ?? "CCCC"
        let body: String
        switch wake.eventKind {
        case .waitingApproval:
            body = L10n.t("notify.fallback_approval")
        case .waitingReply:
            body = L10n.t("notify.fallback_reply")
        case .memberError:
            body = L10n.t("notify.fallback_error")
        case .doneUnread:
            body = L10n.t("notify.fallback_done")
        }
        return EnrichedNotificationPayload(
            title: title,
            subtitle: inboxChanged ? "" : wake.eventKind.shortLabel,
            body: inboxChanged ? L10n.t("notify.inbox_updated") : body,
            categoryIdentifier: CompanionNotificationIdentifiers.infoCategory,
            badgeCount: nil,
            threadIdentifier: wake.hostId,
            userInfo: [
                CompanionNotificationIdentifiers.userInfoHostId: wake.hostId,
                CompanionNotificationIdentifiers.userInfoKind: wake.eventKind.rawValue,
            ]
        )
    }
}
