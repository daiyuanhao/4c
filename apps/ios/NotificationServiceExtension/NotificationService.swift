import CCCCCompanionCore
import Foundation
import UserNotifications

/// UNNotificationServiceExtension：
/// 收到 APNs wake-only 推送（仅含主机、类型与可选的不透明标识，零正文）后，
/// 在设备端直接向已配对 daemon 拉取轻量标题/摘要并替换为原生富通知 + 交互类别（Approve/Deny/Quick Reply）。
final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttemptContent: UNMutableNotificationContent?
    private var fetchTask: Task<Void, Never>?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent)
            ?? UNMutableNotificationContent()

        lock.withLock {
            self.contentHandler = contentHandler
            self.bestAttemptContent = mutable
        }

        guard let wakePayload = parseWakePayload(from: request.content.userInfo) else {
            deliverCurrentBestAttempt()
            return
        }

        let task = Task { [weak self] in
            let enricher = WakeNotificationEnricher()
            let enriched = await enricher.enrich(wakePayload: wakePayload)
            guard !Task.isCancelled else { return }
            self?.applyAndDeliver(enriched)
        }
        lock.withLock {
            self.fetchTask = task
        }
    }

    override func serviceExtensionTimeWillExpire() {
        let task = lock.withLock { () -> Task<Void, Never>? in
            let current = fetchTask
            fetchTask = nil
            return current
        }
        task?.cancel()
        deliverCurrentBestAttempt()
    }

    private func applyAndDeliver(_ enriched: EnrichedNotificationPayload) {
        let deliverable: (UNNotificationContent, (UNNotificationContent) -> Void)? = lock.withLock {
            guard let handler = contentHandler, let mutable = bestAttemptContent else {
                return nil
            }
            contentHandler = nil
            mutable.title = enriched.title
            mutable.subtitle = enriched.subtitle
            mutable.body = enriched.body
            mutable.categoryIdentifier = enriched.categoryIdentifier
            mutable.threadIdentifier = enriched.threadIdentifier
            mutable.badge = enriched.badgeCount.map { NSNumber(value: $0) }
            var mergedInfo = mutable.userInfo
            for (key, value) in enriched.userInfo {
                mergedInfo[key] = value
            }
            mutable.userInfo = mergedInfo
            return (mutable, handler)
        }
        if let (content, handler) = deliverable {
            handler(content)
        }
    }

    private func deliverCurrentBestAttempt() {
        let deliverable: (UNNotificationContent, (UNNotificationContent) -> Void)? = lock.withLock {
            guard let handler = contentHandler, let mutable = bestAttemptContent else {
                return nil
            }
            contentHandler = nil
            return (mutable, handler)
        }
        if let (content, handler) = deliverable {
            handler(content)
        }
    }

    private func parseWakePayload(from userInfo: [AnyHashable: Any]) -> PushWakePayload? {
        PushWakePayload.parse(userInfo)
    }
}
