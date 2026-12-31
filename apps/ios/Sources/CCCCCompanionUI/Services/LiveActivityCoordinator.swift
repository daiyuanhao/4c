import CCCCCompanionCore
import Foundation

#if os(iOS) && canImport(ActivityKit)
import ActivityKit
#endif

#if os(iOS) && canImport(WidgetKit)
import WidgetKit
#endif

#if os(iOS) && canImport(ActivityKit)
/// 跨 Host `Needs You` 锁屏/灵动岛实时活动属性。
public struct NeedsYouActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        public let totalNeedsYouCount: Int
        public let waitingApprovalCount: Int
        public let waitingReplyCount: Int
        public let memberErrorCount: Int
        public let leadHostName: String
        public let leadSummary: String
        public let leadItemId: String?
        public let leadHostId: String?
        public let leadGroupId: String?

        public init(
            totalNeedsYouCount: Int,
            waitingApprovalCount: Int,
            waitingReplyCount: Int,
            memberErrorCount: Int,
            leadHostName: String,
            leadSummary: String,
            leadItemId: String? = nil,
            leadHostId: String? = nil,
            leadGroupId: String? = nil
        ) {
            self.totalNeedsYouCount = totalNeedsYouCount
            self.waitingApprovalCount = waitingApprovalCount
            self.waitingReplyCount = waitingReplyCount
            self.memberErrorCount = memberErrorCount
            self.leadHostName = leadHostName
            self.leadSummary = leadSummary
            self.leadItemId = leadItemId
            self.leadHostId = leadHostId
            self.leadGroupId = leadGroupId
        }

        public var deepLinkURL: URL {
            if let itemId = leadItemId, !itemId.isEmpty {
                return CompanionDeepLink.itemURL(
                    itemId: itemId,
                    hostId: leadHostId ?? "",
                    groupId: leadGroupId ?? ""
                ) ?? CompanionDeepLink.inboxURL
            }
            return CompanionDeepLink.inboxURL
        }
    }

    public let scopeLabel: String

    public init(scopeLabel: String = "CCCC") {
        self.scopeLabel = scopeLabel
    }
}
#endif

/// 同步桌面小组件时间线与 ActivityKit 锁屏/灵动岛实时活动。
@MainActor
public final class LiveActivityCoordinator {
    #if os(iOS) && canImport(ActivityKit)
    private var syncTask: Task<Void, Never>?
    private var latestSnapshot: CompanionWidgetSnapshot?
    #endif

    public init() {}

    public func sync(with snapshot: CompanionWidgetSnapshot) {
        #if os(iOS) && canImport(WidgetKit)
        WidgetCenter.shared.reloadAllTimelines()
        #endif

        #if os(iOS) && canImport(ActivityKit)
        latestSnapshot = snapshot
        guard syncTask == nil else { return }
        syncTask = Task { @MainActor [weak self] in
            defer { self?.syncTask = nil }
            while let self, let pending = self.latestSnapshot {
                self.latestSnapshot = nil
                await self.apply(snapshot: pending)
            }
        }
        #endif
    }

    #if os(iOS) && canImport(ActivityKit)
    private func apply(snapshot: CompanionWidgetSnapshot) async {
        let activities = Activity<NeedsYouActivityAttributes>.activities
        let lead = snapshot.topItems.first
        let state = NeedsYouActivityAttributes.ContentState(
            totalNeedsYouCount: snapshot.totalNeedsYouCount,
            waitingApprovalCount: snapshot.waitingApprovalCount,
            waitingReplyCount: snapshot.waitingReplyCount,
            memberErrorCount: snapshot.memberErrorCount,
            leadHostName: lead?.hostName ?? L10n.t("inbox.empty_all_clear"),
            leadSummary: lead?.summary ?? L10n.t("widget.no_pending_hosts"),
            leadItemId: lead?.id,
            leadHostId: lead?.hostId,
            leadGroupId: lead?.groupId
        )

        // 归零或系统关闭实时活动权限时，立刻撤下全部已存在实例，避免在锁屏/Mac 菜单栏滞留 `0`。
        if snapshot.totalNeedsYouCount == 0 || !ActivityAuthorizationInfo().areActivitiesEnabled {
            let finalContent = ActivityContent(state: state, staleDate: nil)
            for activity in activities {
                await activity.end(finalContent, dismissalPolicy: .immediate)
            }
            return
        }

        let content = ActivityContent(
            state: state,
            staleDate: Date().addingTimeInterval(900)
        )
        if let primary = activities.first {
            await primary.update(content)
            // 若历史并发曾产生多余实例，立刻清理，保证全局仅保留 1 个。
            if activities.count > 1 {
                let finalContent = ActivityContent(state: state, staleDate: nil)
                for duplicate in activities.dropFirst() {
                    await duplicate.end(finalContent, dismissalPolicy: .immediate)
                }
            }
        } else {
            _ = try? Activity<NeedsYouActivityAttributes>.request(
                attributes: NeedsYouActivityAttributes(),
                content: content,
                pushType: nil
            )
        }
    }
    #endif
}
