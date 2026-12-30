import Foundation
import Observation

/// 跨 Host 首页列表渲染模型（携带 Host 名称与组标题，避免列表滚动时重复查找）。
public struct InboxRowModel: Sendable, Hashable, Identifiable {
    public let item: NeedsYouItem
    public let hostName: String
    public let groupTitle: String
    public let hasPendingOfflineAction: Bool
    public let hasDraft: Bool

    public init(
        item: NeedsYouItem,
        hostName: String,
        groupTitle: String,
        hasPendingOfflineAction: Bool = false,
        hasDraft: Bool = false
    ) {
        self.item = item
        self.hostName = hostName
        self.groupTitle = groupTitle
        self.hasPendingOfflineAction = hasPendingOfflineAction
        self.hasDraft = hasDraft
    }

    public var id: String { item.id }
}

/// 顶部瞬时反馈胶囊消息。
public struct FeedbackBanner: Sendable, Equatable, Identifiable {
    public enum Tone: Sendable, Equatable {
        case neutral
        case success
        case warning
        case error
    }

    public let id: String
    public let message: String
    public let tone: Tone

    public init(id: String = UUID().uuidString, message: String, tone: Tone = .neutral) {
        self.id = id
        self.message = message
        self.tone = tone
    }
}

/// 伴侣客户端单一状态源：
/// - 跨 Host 并发拉取 `NeedsYouSummary`，单 Host 离线/撤销完全隔离；
/// - 将所有条目整理为 `Needs you` / `Working` / `Settled` 三个核心分区；
/// - 支持顶部 Host/Group 筛选与全文搜索；
/// - 一键操作先乐观更新，再经由 `OfflineActionQueue` 幂等投递，断网自动保留并在重连后冲刷；
/// - 每次刷新同步写入 `SharedSnapshotBridge` 与触发外部角标/Live Activity 回调。
@MainActor
@Observable
public final class CompanionStore {
    // MARK: - Observable State

    public private(set) var hosts: [HostRecord] = []
    /// 本机的主机列表是否已读完；读完前 `hosts` 为空不代表没有主机。
    public private(set) var hasLoadedHosts = false
    public private(set) var hostStates: [String: HostConnectionState] = [:]
    public private(set) var summaries: [String: NeedsYouSummary] = [:]
    public private(set) var pendingOfflineActions: [OfflineAction] = []
    public private(set) var isRefreshing: Bool = false
    public private(set) var lastUpdatedAt: Date?
    public private(set) var banner: FeedbackBanner?
    public var language: CompanionLanguage = CompanionLanguagePreference.current() {
        didSet {
            CompanionLanguagePreference.set(language)
            onLanguageChanged?(language)
            publishWidgetSnapshot()
        }
    }

    public var resolvedLocale: Locale {
        language.locale
    }

    // 筛选与搜索
    public var selectedHostId: String? = nil
    public var searchQuery: String = ""
    private var dismissedErrors: [String: [String: String]] = [:]
    private var archivedGroupIdsByHost: [String: Set<String>] = [:]

    // 按需懒加载的群聊上下文缓存（仅在打开详情展开时填充）
    public private(set) var threadMessagesByKey: [String: [ThreadMessage]] = [:]
    public private(set) var loadingThreadKeys: Set<String> = []
    private var cachedGroups: [String: [GroupNeedsYouCounts]] = [:]
    @ObservationIgnored private var initialRead: Task<Void, Never>?
    @ObservationIgnored private var openChat: GroupSummary?
    @ObservationIgnored private var chatRefresh: Task<Void, Never>?
    @ObservationIgnored private var threadReads: [String: (limit: Int, task: Task<Void, Never>)] = [:]
    @ObservationIgnored private var recentChats: [String: ContinuousClock.Instant] = [:]
    @ObservationIgnored private var chatOrder: [String] = []
    @ObservationIgnored private var sendingChats: Set<String> = []
    public private(set) var retryingHostIds: Set<String> = []
    /// 记录后端已明确返回 `requester_unknown` / `requester_unavailable` 的待回复条目，供 UI 就地露出「废弃」一键入口。
    public private(set) var staleRequesterItemIds: Set<String> = []
    /// 正在执行废弃操作的条目 ID（防止重复提交）。
    public private(set) var dismissingItemIds: Set<String> = []
    // 按条目 ID 自动持久化的未发送回复草稿（防切页/误下滑丢失）
    public private(set) var draftsByItemId: [String: String] = [:]
    @ObservationIgnored private var pendingDrafts: [String: String] = [:]
    @ObservationIgnored private var draftSave: Task<Void, Never>?
    @ObservationIgnored private var liveRefresh: Task<Void, Never>?
    @ObservationIgnored private var liveRefreshPending = false
    // 按群记住上次选中的收件人
    @ObservationIgnored private var lastRecipientByGroupKey: [String: String] = [:]
    // 用户自定义主机别名（合并 Rust 托管主机时保留，避免重启被覆盖）
    @ObservationIgnored private var hostAliasesById: [String: String] = [:]

    // 本地乐观完成的条目（减少操作后等待网络往返的迟滞感）
    private var optimisticallyResolvedIds: Set<String> = []
    // 记录本地已提交的动作 idempotencyKey/actionId → 对应 NeedsYouItem.id，保证 Rust 队列与列表行 1:1 对应
    @ObservationIgnored private var submittedActionTargets: [String: String] = [:]

    // 外部集成回调（用于主 App 同步系统角标、Widget 刷新、Live Activity 与新配对 Host 补报 APNs）
    @ObservationIgnored public var onSnapshotUpdated: ((CompanionWidgetSnapshot) -> Void)?
    @ObservationIgnored public var onNeedsYouItemsAppeared: (([InboxRowModel]) -> Void)?
    @ObservationIgnored public var onHostPaired: ((HostRecord) -> Void)?
    @ObservationIgnored public var onLanguageChanged: ((CompanionLanguage) -> Void)?

    /// 指示底层是否启用每 Host 独立 Ed25519 密钥（Rust `cccc-client-core` 模式）。
    public var usesPerHostDeviceKeys: Bool {
        adapter.usesPerHostDeviceKeys
    }

    // MARK: - Dependencies

    @ObservationIgnored private let adapter: CompositeClientAdapter
    @ObservationIgnored private let hostStore: HostStore
    @ObservationIgnored private let identityStore: DeviceIdentityStore
    @ObservationIgnored private let offlineQueue: OfflineActionQueue
    @ObservationIgnored private let preferencesStore: CompanionPreferencesStore
    @ObservationIgnored private let adminAuthStore: HostAdminAuthStore
    @ObservationIgnored private let snapshotDirectoryURL: URL?
    @ObservationIgnored private let seedDemoIfEmpty: Bool
    @ObservationIgnored private var notifiedQuotaWindows: [String: Date] = [:]
    @ObservationIgnored private var knownNeedsYouIds: Set<String> = []
    @ObservationIgnored private var hasCompletedInitialSync = false
    @ObservationIgnored private var hasBootstrapped = false

    public init(
        adapter: CompositeClientAdapter = CompositeClientAdapter(),
        hostStore: HostStore = HostStore(),
        identityStore: DeviceIdentityStore = DeviceIdentityStore(),
        offlineQueue: OfflineActionQueue = OfflineActionQueue(),
        adminAuthStore: HostAdminAuthStore = .shared,
        snapshotDirectoryURL: URL? = nil,
        seedDemoIfEmpty: Bool = true
    ) {
        self.adapter = adapter
        self.hostStore = hostStore
        self.identityStore = identityStore
        self.offlineQueue = offlineQueue
        self.adminAuthStore = adminAuthStore
        self.preferencesStore = CompanionPreferencesStore(directoryURL: snapshotDirectoryURL)
        self.snapshotDirectoryURL = snapshotDirectoryURL
        self.seedDemoIfEmpty = seedDemoIfEmpty
    }

    // MARK: - Lifecycle

    /// 供后台交互通知冷启动调用，确保 hosts 与托管队列在执行动作前已就绪。
    public func ensureBootstrapped() async {
        guard !hasBootstrapped else { return }
        if let initialRead {
            await initialRead.value
            return
        }
        let task = Task { await self.loadInitialHostsAndQueue() }
        initialRead = task
        await task.value
        initialRead = nil
    }

    private func loadInitialHostsAndQueue() async {
        hostAliasesById = preferencesStore.loadHostAliases()
        lastRecipientByGroupKey = preferencesStore.loadLastRecipients()
        draftsByItemId = preferencesStore.loadDrafts()

        var storedHosts = await hostStore.loadHosts()
        if let managedHosts = await adapter.loadManagedHosts(), !managedHosts.isEmpty {
            let existingById = Dictionary(uniqueKeysWithValues: storedHosts.map { ($0.hostId, $0) })
            let mergedReal = managedHosts.map { managed -> HostRecord in
                var record = managed
                if let existing = existingById[managed.hostId] {
                    if !existing.hostPublicKey.isEmpty {
                        record.hostPublicKey = existing.hostPublicKey
                    }
                    if !existing.deviceName.isEmpty {
                        record.deviceName = existing.deviceName
                    }
                }
                if let alias = hostAliasesById[managed.hostId], !alias.isEmpty {
                    record.displayName = alias
                }
                return record
            }
            storedHosts = mergedReal
            await hostStore.markDemoHostsRetired()
            try? await hostStore.saveHosts(storedHosts)
        } else {
            for idx in storedHosts.indices {
                if let alias = hostAliasesById[storedHosts[idx].hostId], !alias.isEmpty {
                    storedHosts[idx].displayName = alias
                }
            }
        }
        let demoRetired = await hostStore.hasRetiredDemoHosts()
        if storedHosts.isEmpty && seedDemoIfEmpty && !demoRetired {
            storedHosts = PreviewClientAdapter.sampleHosts()
            try? await hostStore.saveHosts(storedHosts)
        }
        for host in storedHosts where host.isRevoked { try? await adminAuthStore.clear(hostID: host.hostId) }
        hosts = storedHosts
        hasLoadedHosts = true
        dismissedErrors = preferencesStore.loadDismissedErrors()
        archivedGroupIdsByHost = preferencesStore.loadArchivedGroups()
        await reloadPendingOfflineActions()
        hasBootstrapped = true
    }

    // MARK: - Draft, Recipient & Host Alias Persistence

    public func draft(for itemId: String) -> String {
        pendingDrafts[itemId] ?? draftsByItemId[itemId] ?? ""
    }

    /// Keep keystrokes local until a pause. Explicit saves and sends still take effect immediately.
    public func editDraft(_ text: String, for itemId: String) {
        pendingDrafts[itemId] = text
        draftSave?.cancel()
        draftSave = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            guard !Task.isCancelled else { return }
            self?.flushDrafts()
        }
    }

    public func flushDrafts() {
        guard !pendingDrafts.isEmpty else { return }
        draftSave?.cancel()
        draftSave = nil
        var saved = draftsByItemId
        for (key, text) in pendingDrafts {
            saved[key] = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        }
        pendingDrafts.removeAll()
        guard saved != draftsByItemId else { return }
        draftsByItemId = saved
        preferencesStore.saveDrafts(saved)
    }

    public func saveDraft(_ text: String, for itemId: String) {
        pendingDrafts.removeValue(forKey: itemId)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            if draftsByItemId.removeValue(forKey: itemId) != nil {
                preferencesStore.saveDrafts(draftsByItemId)
            }
            return
        }
        if draftsByItemId[itemId] != text {
            draftsByItemId[itemId] = text
            preferencesStore.saveDrafts(draftsByItemId)
        }
    }

    public func clearDraft(for itemId: String) {
        pendingDrafts.removeValue(forKey: itemId)
        if draftsByItemId.removeValue(forKey: itemId) != nil {
            preferencesStore.saveDrafts(draftsByItemId)
        }
    }

    public func lastRecipient(forHostId hostId: String, groupId: String) -> String {
        let key = "\(hostId)::\(groupId)"
        let stored = lastRecipientByGroupKey[key]?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (stored?.isEmpty == false) ? stored! : "@foreman"
    }

    public func saveLastRecipient(_ recipient: String, forHostId hostId: String, groupId: String) {
        let cleaned = recipient.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return }
        let key = "\(hostId)::\(groupId)"
        if lastRecipientByGroupKey[key] != cleaned {
            lastRecipientByGroupKey[key] = cleaned
            preferencesStore.saveLastRecipients(lastRecipientByGroupKey)
        }
    }

    /// 重命名主机显示名并持久化至别名表（重连或重启合并 Rust 托管主机时保持生效）。
    public func renameHost(_ host: HostRecord, displayName: String) async {
        let trimmed = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let idx = hosts.firstIndex(where: { $0.hostId == host.hostId })
        else { return }
        hosts[idx].displayName = trimmed
        hostAliasesById[host.hostId] = trimmed
        preferencesStore.saveHostAliases(hostAliasesById)
        try? await hostStore.saveHosts(hosts)
        publishWidgetSnapshot()
        showBanner(L10n.f("banner.host_renamed", trimmed), tone: .success)
    }

    public func bootstrap() async {
        await ensureBootstrapped()
        // Let the user navigate from cached group names while the first network read runs.
        // Old approval requests must never become actionable through this preview.
        if !hasCompletedInitialSync, let cached = await adapter.cachedRefreshOutcomes(for: hosts) {
            for item in cached where item.connectionState != .revoked && summaries[item.hostId] == nil {
                guard let host = hosts.first(where: { $0.hostId == item.hostId && !$0.isRevoked }),
                      host.hasScope(.read), let summary = item.summary, summary.hostId == host.hostId else { continue }
                cachedGroups[item.hostId] = summary.groups.filter {
                    host.allowedGroups.isEmpty || host.allowedGroups.contains($0.groupId)
                }
            }
        }
        await adapter.setOnLiveEvent { [weak self] change in
            Task { @MainActor [weak self] in self?.receive(change) }
        }
        await refreshAll()
        await adapter.startLiveSync()
    }

    /// 前台恢复或网络路径切换后重建实时流并同步最新状态，防止 iOS 后台挂起 TCP 后 SSE 假死断流。
    public func resumeLiveSync() async {
        await ensureBootstrapped()
        recentChats.removeAll()
        await refreshAll()
        await adapter.startLiveSync()
    }

    public func stopLiveSync() async {
        chatRefresh?.cancel()
        chatRefresh = nil
        liveRefresh?.cancel()
        liveRefresh = nil
        liveRefreshPending = false
        await adapter.stopLiveSync()
    }

    private func receive(_ change: CompanionLiveChange) {
        switch change {
        case .inbox:
            scheduleLiveRefresh()
        case let .messages(hostId, groupId):
            recentChats.removeValue(forKey: "\(hostId)::\(groupId)")
            if openChat?.hostId == hostId && openChat?.groupId == groupId { scheduleChatRefresh() }
        case .resync:
            recentChats.removeAll()
            scheduleLiveRefresh()
            scheduleChatRefresh()
        }
    }

    // Core events announce changes to a complete snapshot. Read once per burst, including
    // another pass if an event arrived while the previous read was in flight.
    private func scheduleLiveRefresh() {
        liveRefreshPending = true
        guard liveRefresh == nil else { return }
        liveRefresh = Task { [weak self] in
            while let self, self.liveRefreshPending {
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                self.liveRefreshPending = false
                await self.syncFromManagedCache()
                guard !Task.isCancelled else { return }
            }
            self?.liveRefresh = nil
        }
    }

    /// 供主机页对单台离线主机发起原地重试连接。
    public func retryHost(_ host: HostRecord) async {
        guard !retryingHostIds.contains(host.hostId), !host.isRevoked else { return }
        retryingHostIds.insert(host.hostId)
        hostStates[host.hostId] = .syncing
        defer { retryingHostIds.remove(host.hostId) }

        let outcomes = await adapter.refreshAllHosts([host])
        await applyRefreshOutcomes(outcomes)
        await reloadPendingOfflineActions()
    }

    /// 收到 Rust `CoreEvent`（SSE 实时推送/动作状态变更）时，直接从本地 SQLite 缓存无阻塞重投影 UI。
    public func syncFromManagedCache() async {
        guard let outcomes = await adapter.cachedRefreshOutcomes(for: hosts), !Task.isCancelled else {
            return
        }
        await applyRefreshOutcomes(outcomes)
        await reloadPendingOfflineActions()
    }

    private func reloadPendingOfflineActions() async {
        if adapter.managesOfflineQueue,
           let managed = await adapter.loadManagedPendingActions(for: hosts)
        {
            if pendingOfflineActions != managed { pendingOfflineActions = managed }
        } else {
            let actions = await offlineQueue.pendingActions()
            if pendingOfflineActions != actions { pendingOfflineActions = actions }
        }
    }

    public func refreshAll() async {
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }

        // 纯 HTTP 模式先冲刷 Swift 本地离线队列；Rust 模式由核心在 refresh 时自行冲刷
        if !adapter.managesOfflineQueue {
            await flushOfflineQueue(silent: true)
        }

        for host in hosts where !host.isRevoked {
            if hostStates[host.hostId] == nil {
                hostStates[host.hostId] = .syncing
            }
        }

        let outcomes = await adapter.refreshAllHosts(hosts)
        await applyRefreshOutcomes(outcomes)
        await reloadPendingOfflineActions()
        scheduleChatRefresh()
    }

    private func applyRefreshOutcomes(_ outcomes: [HostRefreshOutcome]) async {
        var revokedIDs: [String] = []
        var newlyAppeared: [InboxRowModel] = []

        var updatedHosts = hosts
        for outcome in outcomes {
            guard updatedHosts.contains(where: { $0.hostId == outcome.hostId && !$0.isRevoked }) else { continue }
            if outcome.summary != nil || outcome.connectionState == .revoked {
                cachedGroups.removeValue(forKey: outcome.hostId)
            }
            if hostStates[outcome.hostId] != outcome.connectionState {
                hostStates[outcome.hostId] = outcome.connectionState
            }
            if let idx = updatedHosts.firstIndex(where: { $0.hostId == outcome.hostId }) {
                if let mode = outcome.transportMode {
                    updatedHosts[idx].transportMode = mode
                    // Rust 核心返回完整 HostView 时同步覆写 relay/指纹，避免清空远端中转后残留旧值
                    let normalizedRelay = outcome.relayUrl?.trimmingCharacters(in: .whitespacesAndNewlines)
                    updatedHosts[idx].relayUrl = (normalizedRelay?.isEmpty == false) ? normalizedRelay : nil
                    let normalizedFP = outcome.e2eeFingerprint?.trimmingCharacters(in: .whitespacesAndNewlines)
                    updatedHosts[idx].e2eeFingerprint = (normalizedFP?.isEmpty == false) ? normalizedFP : nil
                } else {
                    if !outcome.connectionState.isHealthy {
                        updatedHosts[idx].transportMode = .offline
                    }
                    if let relay = outcome.relayUrl {
                        updatedHosts[idx].relayUrl = relay.isEmpty ? nil : relay
                    }
                    if let fp = outcome.e2eeFingerprint {
                        updatedHosts[idx].e2eeFingerprint = fp.isEmpty ? nil : fp
                    }
                }
            }
            if outcome.connectionState == .revoked {
                if let idx = updatedHosts.firstIndex(where: { $0.hostId == outcome.hostId }) {
                    updatedHosts[idx].isRevoked = true
                    revokedIDs.append(outcome.hostId)
                }
                summaries.removeValue(forKey: outcome.hostId)
                clearChatCache(for: outcome.hostId)
            } else if let summary = outcome.summary {
                if summaries[outcome.hostId] != summary { summaries[outcome.hostId] = summary }
                if let idx = updatedHosts.firstIndex(where: { $0.hostId == outcome.hostId }) {
                    updatedHosts[idx].lastSyncedAt = Date()
                }
                let serverResolved = Set(summary.items.filter(\.isResolved).map(\.id))
                optimisticallyResolvedIds.subtract(serverResolved)
            }
        }

        if updatedHosts != hosts {
            hosts = updatedHosts
            scheduleSaveHosts()
        }
        lastUpdatedAt = Date()

        let currentNeedsYou = allRows(for: .needsYou)
        let currentIds = Set(currentNeedsYou.map(\.id))
        staleRequesterItemIds.formIntersection(currentIds)
        let now = Date()
        notifiedQuotaWindows = notifiedQuotaWindows.filter { $0.value > now }
        for row in currentNeedsYou {
            if let reset = row.item.quotaReset {
                let key = "\(row.item.hostId)::\(row.item.groupId)::\(reset.timeIntervalSince1970)"
                if reset <= now || notifiedQuotaWindows.updateValue(reset, forKey: key) != nil { continue }
            }
            if hasCompletedInitialSync && !knownNeedsYouIds.contains(row.id) {
                newlyAppeared.append(row)
            }
        }
        knownNeedsYouIds = currentIds
        hasCompletedInitialSync = true

        publishWidgetSnapshot(activeRows: currentNeedsYou)
        if !newlyAppeared.isEmpty {
            onNeedsYouItemsAppeared?(newlyAppeared)
        }
        for id in revokedIDs { try? await adminAuthStore.clear(hostID: id) }
    }

    private func scheduleSaveHosts() {
        let snapshot = hosts
        let storeRef = hostStore
        Task {
            try? await storeRef.saveHosts(snapshot)
        }
    }

    /// 收到 APNs wake-only 推送后仅精准唤醒目标 Host（若无匹配则全量刷新），统一复用完整状态投影。
    public func handleWakeNotification(payload: PushWakePayload) async {
        await ensureBootstrapped()
        guard let host = hosts.first(where: { $0.hostId == payload.hostId }) else {
            await refreshAll()
            return
        }
        let outcomes = await adapter.refreshAllHosts([host])
        await applyRefreshOutcomes(outcomes)
        await reloadPendingOfflineActions()
    }

    // MARK: - Derived Projections (Needs you / Working / Settled)

    /// Remove this alert on this device only. No runtime, permission or reply mutation.
    @discardableResult
    public func dismissMemberError(item: NeedsYouItem) -> Bool {
        guard item.kind == .memberError, !item.isResolved, !isDismissedError(item),
              summaries[item.hostId]?.items.contains(where: { $0.id == item.id && !$0.isResolved }) == true
        else { return false }
        dismissedErrors[item.hostId, default: [:]][item.errorKey] = item.errorAnchor
        preferencesStore.saveDismissedErrors(dismissedErrors)
        publishWidgetSnapshot()
        return true
    }

    private func isDismissedError(_ item: NeedsYouItem) -> Bool {
        item.isDismissed(in: dismissedErrors)
    }

    public var allGroups: [GroupSummary] {
        let hostNames = Dictionary(uniqueKeysWithValues: hosts.map { ($0.hostId, $0.displayName) })
        var result: [GroupSummary] = []
        for host in hosts where !host.isRevoked {
            let summary = summaries[host.hostId]
            guard let groups = summary?.groups ?? cachedGroups[host.hostId] else { continue }
            let hostName = hostNames[host.hostId] ?? host.displayName
            let hidden = (summary?.items ?? []).reduce(into: [String: Int]()) { counts, item in
                if isDismissedError(item) { counts[item.groupId, default: 0] += 1 }
            }
            for group in groups {
                result.append(
                    GroupSummary(
                        hostId: host.hostId,
                        hostName: hostName,
                        groupId: group.groupId,
                        title: group.title,
                        unreadCount: group.unreadCount,
                        runningCount: group.runningCount,
                        needsYouCount: max(0, group.needsYouCount - hidden[group.groupId, default: 0])
                    )
                )
            }
        }
        return result.sorted { lhs, rhs in
            if lhs.needsYouCount != rhs.needsYouCount {
                return lhs.needsYouCount > rhs.needsYouCount
            }
            if lhs.runningCount != rhs.runningCount {
                return lhs.runningCount > rhs.runningCount
            }
            return lhs.title.localizedCaseInsensitiveCompare(rhs.title) == .orderedAscending
        }
    }

    /// 按主机缓存归档列表。仅隐藏分组入口，保留待办、通知和详情跳转。
    public func updateArchivedGroups(_ groupIds: [String], forHostId hostId: String) {
        guard hosts.contains(where: { $0.hostId == hostId && $0.supportsNativeWorkspace }) else { return }
        let ids = Set(groupIds.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
        guard ids != archivedGroupIdsByHost[hostId, default: []] else { return }
        archivedGroupIdsByHost[hostId] = ids.isEmpty ? nil : ids
        preferencesStore.saveArchivedGroups(archivedGroupIdsByHost)
    }

    public var filteredGroups: [GroupSummary] {
        allGroups.filter { group in
            if let selectedHostId, group.hostId != selectedHostId { return false }
            return archivedGroupIdsByHost[group.hostId]?.contains(group.groupId) != true
        }
    }

    public var workingGroups: [GroupSummary] {
        chatGroups.filter { $0.runningCount > 0 }
    }

    /// 供「暂无待处理」空态或轻量群聊入口展示当前筛选下的全部可用工作组。
    public var chatGroups: [GroupSummary] {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return filteredGroups.filter { group in
            if !query.isEmpty {
                return group.title.localizedCaseInsensitiveContains(query)
                    || group.hostName.localizedCaseInsensitiveContains(query)
            }
            return true
        }
    }

    /// 当前筛选下暂无活跃运行任务的空闲工作组（使首页有待办时也能随时点进空闲群发指令）。
    public var idleChatGroups: [GroupSummary] {
        chatGroups.filter { $0.runningCount == 0 }
    }

    /// 查找或构造指定工作组摘要（供待办详情页一键直达群聊抽屉）。
    public func groupSummary(
        hostId: String,
        groupId: String,
        fallbackHostName: String,
        fallbackTitle: String
    ) -> GroupSummary {
        if let existing = allGroups.first(where: { $0.hostId == hostId && $0.groupId == groupId }) {
            return existing
        }
        return GroupSummary(
            hostId: hostId,
            hostName: fallbackHostName,
            groupId: groupId,
            title: fallbackTitle,
            unreadCount: 0,
            runningCount: 0,
            needsYouCount: 0
        )
    }

    public var needsYouRows: [InboxRowModel] {
        filteredRows(for: .needsYou)
    }

    public var settledRows: [InboxRowModel] {
        filteredRows(for: .settled)
    }

    /// 全局（不受筛选影响）待处理数量，用于 App 角标、小组件与 Live Activity。
    public var totalNeedsYouCount: Int {
        allRows(for: .needsYou).count
    }

    /// 条目是否仍在等用户处理（不受筛选与搜索影响）。
    public func isAwaitingUser(itemId: String) -> Bool {
        allRows(for: .needsYou).contains { $0.id == itemId }
    }

    /// 统计指定主机当前待处理数量，用于多主机工作台切换入口角标展示。
    public func needsYouCount(forHostId hostId: String) -> Int {
        allRows(for: .needsYou).filter { $0.item.hostId == hostId }.count
    }

    public var unhealthyHosts: [HostRecord] {
        hosts.filter { host in
            guard let state = hostStates[host.hostId] else { return host.isRevoked }
            return !state.isHealthy
        }
    }

    private func allRows(for bucket: InboxSectionBucket) -> [InboxRowModel] {
        let hostNames = Dictionary(uniqueKeysWithValues: hosts.map { ($0.hostId, $0.displayName) })
        var rows: [InboxRowModel] = []

        for host in hosts {
            guard let summary = summaries[host.hostId] else { continue }
            let groupTitleMap = Dictionary(uniqueKeysWithValues: summary.groups.map { ($0.groupId, $0.title) })
            let hostName = hostNames[host.hostId] ?? host.displayName

            for item in summary.items where !isDismissedError(item) {
                let effectiveBucket: InboxSectionBucket
                if item.isResolved || optimisticallyResolvedIds.contains(item.id) {
                    effectiveBucket = .settled
                } else {
                    effectiveBucket = item.kind.defaultBucket
                }
                guard effectiveBucket == bucket else { continue }

                let groupTitle = groupTitleMap[item.groupId] ?? item.groupTitleHint ?? item.groupId
                let hasPending = pendingOfflineActions.contains { action in
                    Self.offlineActionMatches(
                        action,
                        item: item,
                        mappedTargetId: submittedActionTargets[action.idempotencyKey]
                    )
                }
                rows.append(
                    InboxRowModel(
                        item: item,
                        hostName: hostName,
                        groupTitle: groupTitle,
                        hasPendingOfflineAction: hasPending,
                        hasDraft: !(draftsByItemId[item.id]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    )
                )
            }
        }

        return rows.sorted { lhs, rhs in
            if lhs.item.kind.priorityRank != rhs.item.kind.priorityRank {
                return lhs.item.kind.priorityRank < rhs.item.kind.priorityRank
            }
            let lhsDate = lhs.item.sinceDate ?? .distantPast
            let rhsDate = rhs.item.sinceDate ?? .distantPast
            return lhsDate > rhsDate
        }
    }

    /// 仅未指定条目的群链接可打开群内待办。精确链接失效时不能改指另一条审批。
    public func resolveRow(hostId: String, groupId: String, itemId: String?) -> InboxRowModel? {
        let candidates = allRows(for: .needsYou) + allRows(for: .settled)
        if let itemId {
            guard !itemId.isEmpty else { return nil }
            return candidates.first {
                $0.id == itemId &&
                    (hostId.isEmpty || $0.item.hostId == hostId) &&
                    (groupId.isEmpty || $0.item.groupId == groupId)
            }
        }
        guard !hostId.isEmpty, !groupId.isEmpty else { return nil }
        return candidates.first(where: { $0.item.hostId == hostId && $0.item.groupId == groupId })
    }

    /// 判断一条离线排队动作是否对应某个 `NeedsYouItem`（兼容 Swift 本地队列与 Rust SQLite 队列的 ID 形态）。
    public static func offlineActionMatches(
        _ action: OfflineAction,
        item: NeedsYouItem,
        mappedTargetId: String? = nil
    ) -> Bool {
        if action.targetItemId == item.id || mappedTargetId == item.id {
            return true
        }
        guard action.hostId == item.hostId && action.groupId == item.groupId else {
            return false
        }
        switch action.payload {
        case .approve(_, let approvalId, _, _, let sourceEventId, _),
             .deny(_, let approvalId, _, _, let sourceEventId, _):
            if let approvalId, !approvalId.isEmpty, approvalId == item.approvalId {
                return true
            }
            if let sourceEventId, !sourceEventId.isEmpty, sourceEventId == item.sourceEventId {
                return true
            }
            return false
        case .selectOption(let sourceEventId, _, _),
             .reply(let sourceEventId, _, _):
            if let sourceEventId, !sourceEventId.isEmpty, sourceEventId == item.sourceEventId {
                return true
            }
            return false
        case .markRead(_, let eventId):
            if let eventId, !eventId.isEmpty,
               eventId == item.sourceEventId || eventId == item.resolutionEventId
            {
                return true
            }
            return false
        }
    }

    private func filteredRows(for bucket: InboxSectionBucket) -> [InboxRowModel] {
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return allRows(for: bucket).filter { row in
            if let selectedHostId, row.item.hostId != selectedHostId {
                return false
            }
            if !query.isEmpty {
                return row.item.summary.localizedCaseInsensitiveContains(query)
                    || row.item.actorId.localizedCaseInsensitiveContains(query)
                    || row.groupTitle.localizedCaseInsensitiveContains(query)
                    || row.hostName.localizedCaseInsensitiveContains(query)
            }
            return true
        }
    }

    // MARK: - One-Tap Actions & Offline Queue

    @discardableResult
    public func approve(item: NeedsYouItem, note: String? = nil) async -> Bool {
        let action = OfflineAction(
            hostId: item.hostId,
            groupId: item.groupId,
            targetItemId: item.id,
            payload: .approve(
                actorId: item.actorId,
                approvalId: item.approvalId,
                generation: item.generation,
                interactionKind: item.interactionKind,
                sourceEventId: item.sourceEventId,
                note: note
            )
        )
        let accepted = await submitAction(action, successMessage: L10n.t("banner.approved"))
        if accepted { clearDraft(for: item.id) }
        return accepted
    }

    @discardableResult
    public func deny(item: NeedsYouItem, reason: String? = nil) async -> Bool {
        let action = OfflineAction(
            hostId: item.hostId,
            groupId: item.groupId,
            targetItemId: item.id,
            payload: .deny(
                actorId: item.actorId,
                approvalId: item.approvalId,
                generation: item.generation,
                interactionKind: item.interactionKind,
                sourceEventId: item.sourceEventId,
                reason: reason
            )
        )
        let accepted = await submitAction(action, successMessage: L10n.t("banner.denied"))
        if accepted { clearDraft(for: item.id) }
        return accepted
    }

    @discardableResult
    public func selectOption(item: NeedsYouItem, option: QuickOption, note: String? = nil) async -> Bool {
        let action = OfflineAction(
            hostId: item.hostId,
            groupId: item.groupId,
            targetItemId: item.id,
            payload: .selectOption(
                sourceEventId: item.sourceEventId,
                optionId: option.id,
                note: note
            )
        )
        let accepted = await submitAction(action, successMessage: L10n.f("banner.sent_option", option.label))
        if accepted { clearDraft(for: item.id) }
        return accepted
    }

    @discardableResult
    public func reply(to item: NeedsYouItem, text: String) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let action = OfflineAction(
            hostId: item.hostId,
            groupId: item.groupId,
            targetItemId: item.id,
            payload: .reply(
                sourceEventId: item.sourceEventId,
                actorId: item.actorId,
                text: trimmed
            )
        )
        let accepted = await submitAction(action, successMessage: L10n.t("banner.reply_sent"))
        if accepted { clearDraft(for: item.id) }
        return accepted
    }

    /// 主动向指定主机的某个工作组发送新消息（支持 `@foreman` / `@all` / 指定成员 ID，复用幂等离线队列与按群草稿）。
    @discardableResult
    public func sendGroupMessage(
        hostId: String,
        groupId: String,
        recipient: String,
        text: String
    ) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let draftKey = Self.groupChatDraftKey(hostId: hostId, groupId: groupId)
        let threadKey = "\(hostId)::\(groupId)"
        guard let host = chatHost(hostId: hostId, groupId: groupId), host.hasScope(.reply),
              sendingChats.insert(threadKey).inserted else { return false }
        defer { sendingChats.remove(threadKey) }
        // Take only the draft being submitted. A later receipt cannot distinguish
        // two successive drafts with identical text.
        if draft(for: draftKey).trimmingCharacters(in: .whitespacesAndNewlines) == trimmed {
            clearDraft(for: draftKey)
        }
        recentChats.removeValue(forKey: threadKey)
        let optimisticId = "local_\(UUID().uuidString.lowercased())"
        let optimisticMessage = ThreadMessage(
            id: optimisticId,
            sender: "user",
            isUser: true,
            text: trimmed,
            timestamp: ISO8601DateParser.format()
        )
        var existing = threadMessagesByKey[threadKey] ?? []
        existing.append(optimisticMessage)
        threadMessagesByKey[threadKey] = existing

        let action = OfflineAction(
            hostId: hostId,
            groupId: groupId,
            targetItemId: draftKey,
            payload: .reply(
                sourceEventId: nil,
                actorId: recipient.trimmingCharacters(in: .whitespacesAndNewlines),
                text: trimmed
            )
        )
        let accepted = await submitAction(action, successMessage: L10n.t("banner.message_sent"))
        if accepted {
            // Acknowledgement unlocks the composer. A slower history reply must never
            // replace another message sent in the meantime.
            Task { [weak self] in
                guard let self, self.threadMessagesByKey[threadKey]?.last?.id == optimisticId else { return }
                await self.loadGroupContextIfNeeded(hostId: hostId, groupId: groupId, limit: 24,
                                                    force: true, silent: true, preserving: optimisticMessage)
            }
        } else {
            threadMessagesByKey[threadKey]?.removeAll { $0.id == optimisticId }
            if draft(for: draftKey).isEmpty, chatHost(hostId: hostId, groupId: groupId)?.deviceId == host.deviceId {
                saveDraft(text, for: draftKey)
            }
        }
        return accepted
    }

    public static func groupChatDraftKey(hostId: String, groupId: String) -> String {
        "\(hostId)::\(groupId)::group_chat"
    }

    /// 标记指定条目已读（安全幂等，直接透传至后端 `inbox/user/read`）。
    public func markRead(item: NeedsYouItem) async {
        guard let host = hosts.first(where: { $0.hostId == item.hostId }),
              let eventId = item.sourceEventId ?? item.resolutionEventId,
              !eventId.isEmpty
        else { return }
        do {
            try await adapter.markRead(host: host, groupId: item.groupId, eventId: eventId)
            optimisticallyResolvedIds.insert(item.id)
            if let refreshed = try? await adapter.fetchNeedsYou(host: host) {
                summaries[host.hostId] = refreshed
            }
            publishWidgetSnapshot()
        } catch {
            showBanner(error.localizedDescription, tone: .warning)
        }
    }

    /// 主动或针对失效提问方废弃待回复请求（幂等安全，不塞离线队列）。
    @discardableResult
    public func dismissReplyRequest(item: NeedsYouItem) async -> Bool {
        guard item.kind == .waitingReply,
              !dismissingItemIds.contains(item.id),
              let host = hosts.first(where: { $0.hostId == item.hostId }),
              let sourceEventId = item.sourceEventId,
              !sourceEventId.isEmpty
        else {
            return false
        }

        dismissingItemIds.insert(item.id)
        defer { dismissingItemIds.remove(item.id) }

        do {
            try await adapter.cancelReplyRequest(
                host: host,
                groupId: item.groupId,
                sourceEventId: sourceEventId
            )
            completeDismissal(for: item, host: host)
            return true
        } catch let error as ClientCoreError where error.isRequestAlreadyClosed {
            // 服务端已关闭视为幂等成功，立即从列表清掉幽灵卡片
            completeDismissal(for: item, host: host)
            return true
        } catch let error as ClientCoreError where error.normalizedServerCode == "scope_denied" {
            showBanner(L10n.t("error.dismiss_host_outdated"), tone: .warning)
            return false
        } catch {
            showBanner(error.localizedDescription, tone: .error)
            return false
        }
    }

    private func completeDismissal(for item: NeedsYouItem, host: HostRecord) {
        optimisticallyResolvedIds.insert(item.id)
        staleRequesterItemIds.remove(item.id)
        clearDraft(for: item.id)
        showBanner(L10n.t("banner.request_dismissed"), tone: .success)
        publishWidgetSnapshot()
        Task { [weak self] in
            guard let self else { return }
            if let refreshed = try? await self.adapter.fetchNeedsYou(host: host) {
                self.summaries[host.hostId] = refreshed
                let stillActive = Set(self.allRows(for: .needsYou).map(\.id))
                self.staleRequesterItemIds.formIntersection(stillActive)
                self.publishWidgetSnapshot()
            }
        }
    }

    /// 支持从系统交互通知栏直接触发审批/回复（无需先切进详情页）。
    public func handleNotificationAction(
        actionIdentifier: String,
        userInfo: [String: String],
        replyText: String? = nil
    ) async {
        guard let hostId = userInfo[CompanionNotificationIdentifiers.userInfoHostId],
              let groupId = userInfo[CompanionNotificationIdentifiers.userInfoGroupId]
        else { return }

        let actorId = userInfo[CompanionNotificationIdentifiers.userInfoActorId] ?? "assistant"
        let itemId = userInfo[CompanionNotificationIdentifiers.userInfoItemId] ?? "\(hostId)::\(groupId)"
        let eventId = userInfo[CompanionNotificationIdentifiers.userInfoEventId]
        let approvalId = userInfo[CompanionNotificationIdentifiers.userInfoApprovalId]

        let payload: OfflineActionPayload?
        switch actionIdentifier {
        case CompanionNotificationIdentifiers.approveAction:
            payload = .approve(
                actorId: actorId,
                approvalId: approvalId,
                generation: userInfo[CompanionNotificationIdentifiers.userInfoGeneration],
                interactionKind: userInfo[CompanionNotificationIdentifiers.userInfoInteractionKind],
                sourceEventId: eventId,
                note: nil
            )
        case CompanionNotificationIdentifiers.denyAction:
            payload = .deny(
                actorId: actorId,
                approvalId: approvalId,
                generation: userInfo[CompanionNotificationIdentifiers.userInfoGeneration],
                interactionKind: userInfo[CompanionNotificationIdentifiers.userInfoInteractionKind],
                sourceEventId: eventId,
                reason: nil
            )
        case CompanionNotificationIdentifiers.quickReplyAction:
            if let replyText, !replyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                payload = .reply(
                    sourceEventId: eventId,
                    actorId: actorId,
                    text: replyText.trimmingCharacters(in: .whitespacesAndNewlines)
                )
            } else {
                payload = nil
            }
        default:
            payload = nil
        }

        guard let payload else { return }
        let action = OfflineAction(
            hostId: hostId,
            groupId: groupId,
            targetItemId: itemId,
            payload: payload
        )
        _ = await submitAction(action, successMessage: L10n.t("banner.action_synced"))
    }

    @discardableResult
    private func submitAction(_ action: OfflineAction, successMessage: String) async -> Bool {
        // Rust 核心自带 SQLite 离线幂等队列：直接提交并以 Rust 返回的 `.done` / `.pending` / `.failed` 为唯一真值，
        // 避免双套队列错位与离线时误弹绿色成功提示。
        if adapter.managesOfflineQueue,
           let host = hosts.first(where: { $0.hostId == action.hostId }),
           !host.isDemo
        {
            let groupPost = action.targetItemId == Self.groupChatDraftKey(hostId: action.hostId, groupId: action.groupId)
            submittedActionTargets[action.idempotencyKey] = action.targetItemId
            if !groupPost {
                optimisticallyResolvedIds.insert(action.targetItemId)
                publishWidgetSnapshot()
            }
            do {
                let receipt = try await adapter.executeAction(action, host: host)
                if let rustActionId = receipt.receipt.objectValue?["action_id"]?.stringValue, !rustActionId.isEmpty {
                    submittedActionTargets[rustActionId] = action.targetItemId
                }
                await reloadPendingOfflineActions()
                if receipt.isQueued {
                    showBanner(L10n.t("banner.queued_offline"), tone: .warning)
                } else {
                    submittedActionTargets.removeValue(forKey: action.idempotencyKey)
                    showBanner(successMessage, tone: .success)
                    if !groupPost, let refreshed = try? await adapter.fetchNeedsYou(host: host) {
                        summaries[host.hostId] = refreshed
                    }
                }
                if !groupPost { publishWidgetSnapshot() }
                return true
            } catch {
                optimisticallyResolvedIds.remove(action.targetItemId)
                submittedActionTargets.removeValue(forKey: action.idempotencyKey)
                await reloadPendingOfflineActions()
                handleActionFailure(error, targetItemId: action.targetItemId, host: host)
                if !groupPost { publishWidgetSnapshot() }
                return false
            }
        }

        // 纯 HTTP / Demo 模式：经 Swift 本地持久化队列（自带 idempotencyKey）投递
        optimisticallyResolvedIds.insert(action.targetItemId)
        pendingOfflineActions = await offlineQueue.enqueue(action)
        publishWidgetSnapshot()

        let report = await flushOfflineQueue(silent: true)
        if report.deliveredKeys.contains(action.idempotencyKey) {
            showBanner(successMessage, tone: .success)
            if let host = hosts.first(where: { $0.hostId == action.hostId }),
               let refreshed = try? await adapter.fetchNeedsYou(host: host)
            {
                summaries[host.hostId] = refreshed
                publishWidgetSnapshot()
            }
            return true
        } else if report.failedKeys.contains(action.idempotencyKey) {
            optimisticallyResolvedIds.remove(action.targetItemId)
            let reason = pendingOfflineActions
                .first(where: { $0.idempotencyKey == action.idempotencyKey })?
                .lastError ?? L10n.t("banner.action_rejected")
            let mappedError = ClientCoreError.serverRejected(statusCode: 400, code: nil, message: reason)
            let host = hosts.first(where: { $0.hostId == action.hostId })
            handleActionFailure(mappedError, targetItemId: action.targetItemId, host: host)
            publishWidgetSnapshot()
            return false
        } else {
            showBanner(L10n.t("banner.queued_offline"), tone: .warning)
            return true
        }
    }

    /// 统一处理动作被服务端拒绝后的体验收敛：
    /// - 已答复/关闭：自动静默刷新清掉幽灵卡片；
    /// - 原提问者失效：标记为可就地一键废弃并弹出三语友好提示；
    /// - 其余拒绝：展示本地化后的友好提示。
    private func handleActionFailure(_ error: any Error, targetItemId: String, host: HostRecord?) {
        if let coreError = error as? ClientCoreError {
            if coreError.isRequestAlreadyClosed {
                staleRequesterItemIds.remove(targetItemId)
                showBanner(coreError.localizedDescription, tone: .neutral)
                if let host {
                    Task { [weak self] in
                        guard let self else { return }
                        if let refreshed = try? await self.adapter.fetchNeedsYou(host: host) {
                            self.summaries[host.hostId] = refreshed
                            self.publishWidgetSnapshot()
                        }
                    }
                }
                return
            }
            if coreError.isStaleRequesterError {
                staleRequesterItemIds.insert(targetItemId)
            }
        }
        showBanner(error.localizedDescription, tone: .error)
    }

    @discardableResult
    public func flushOfflineQueue(silent: Bool = false) async -> QueueFlushReport {
        let hasOnlyManagedHosts = adapter.managesOfflineQueue && !hosts.contains(where: \.isDemo)
        if hasOnlyManagedHosts {
            let beforeCount = pendingOfflineActions.filter { $0.status == .pending }.count
            let outcomes = await adapter.refreshAllHosts(hosts)
            await applyRefreshOutcomes(outcomes)
            await reloadPendingOfflineActions()
            let afterPending = pendingOfflineActions.filter { $0.status == .pending }.count
            let failedKeys = pendingOfflineActions
                .filter { $0.status == .failed }
                .map(\.idempotencyKey)
            let deliveredCount = max(0, beforeCount - afterPending)
            if !silent {
                if deliveredCount > 0 {
                    showBanner(L10n.f("banner.synced_queued", deliveredCount), tone: .success)
                } else if !failedKeys.isEmpty {
                    showBanner(L10n.t("banner.queued_attention"), tone: .error)
                }
            }
            return QueueFlushReport(
                deliveredKeys: [],
                retriedKeys: pendingOfflineActions.filter { $0.status == .pending }.map(\.idempotencyKey),
                failedKeys: failedKeys,
                remainingCount: pendingOfflineActions.count
            )
        }

        let hostMap = Dictionary(uniqueKeysWithValues: hosts.map { ($0.hostId, $0) })
        let report = await offlineQueue.flush(hostsById: hostMap) { [adapter] action, host in
            try await adapter.executeAction(action, host: host)
        }
        pendingOfflineActions = await offlineQueue.pendingActions()
        if !silent {
            if !report.deliveredKeys.isEmpty {
                showBanner(L10n.f("banner.synced_queued", report.deliveredKeys.count), tone: .success)
            } else if !report.failedKeys.isEmpty {
                showBanner(L10n.t("banner.queued_attention"), tone: .error)
            }
        }
        return report
    }

    public func discardOfflineAction(idempotencyKey: String) async {
        if let action = pendingOfflineActions.first(where: { $0.idempotencyKey == idempotencyKey }) {
            let mappedTarget = submittedActionTargets.removeValue(forKey: idempotencyKey)
            optimisticallyResolvedIds.remove(action.targetItemId)
            if let mappedTarget {
                optimisticallyResolvedIds.remove(mappedTarget)
            }
            // 兼容冷启动后内存映射已清空的场景：按语义字段反查并恢复对应条目的乐观完成状态
            if let summary = summaries[action.hostId] {
                for item in summary.items where Self.offlineActionMatches(action, item: item, mappedTargetId: mappedTarget) {
                    optimisticallyResolvedIds.remove(item.id)
                }
            }
            if adapter.managesOfflineQueue {
                _ = await adapter.discardManagedAction(hostId: action.hostId, actionId: idempotencyKey)
                await reloadPendingOfflineActions()
                publishWidgetSnapshot()
                return
            }
        }
        pendingOfflineActions = await offlineQueue.remove(idempotencyKey: idempotencyKey)
        publishWidgetSnapshot()
    }

    // MARK: - On-Demand Group Context (Lazy Load)

    private func chatHost(hostId: String, groupId: String) -> HostRecord? {
        hosts.first { host in
            host.hostId == hostId && !host.isRevoked && host.hasScope(.read) &&
                (host.allowedGroups.isEmpty || host.allowedGroups.contains(groupId))
        }
    }

    public func canChat(in group: GroupSummary) -> Bool {
        chatHost(hostId: group.hostId, groupId: group.groupId)?.hasScope(.reply) == true
    }

    public func openGroupChat(_ group: GroupSummary) async {
        guard !Task.isCancelled, chatHost(hostId: group.hostId, groupId: group.groupId) != nil else { return }
        if let previous = openChat, previous.id != group.id { closeGroupChat(previous) }
        openChat = group
        if let last = recentChats[group.id], last.duration(to: .now) < .seconds(5),
           threadMessagesByKey[group.id] != nil { return }
        await loadGroupContextIfNeeded(hostId: group.hostId, groupId: group.groupId, limit: 24, force: true)
    }

    public func closeGroupChat(_ group: GroupSummary) {
        guard openChat?.id == group.id else { return }
        openChat = nil
        chatRefresh?.cancel()
        chatRefresh = nil
    }

    private func scheduleChatRefresh() {
        guard let group = openChat, chatRefresh == nil else { return }
        chatRefresh = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            await self?.threadReads[group.id]?.task.value
            guard !Task.isCancelled, let self, self.openChat?.id == group.id else { return }
            self.chatRefresh = nil
            await self.loadGroupContextIfNeeded(hostId: group.hostId, groupId: group.groupId,
                                                limit: 24, force: true, silent: true)
        }
    }

    private func clearChatCache(for hostId: String) {
        if let group = openChat, group.hostId == hostId { closeGroupChat(group) }
        cachedGroups.removeValue(forKey: hostId)
        let prefix = hostId + "::"
        for (key, read) in threadReads where key.hasPrefix(prefix) {
            read.task.cancel()
            threadReads.removeValue(forKey: key)
            loadingThreadKeys.remove(key)
        }
        threadMessagesByKey = threadMessagesByKey.filter { !$0.key.hasPrefix(prefix) }
        recentChats = recentChats.filter { !$0.key.hasPrefix(prefix) }
        chatOrder.removeAll { $0.hasPrefix(prefix) }
    }

    // Keep a small set of hot conversations. Freshness is independent of eviction:
    // an SSE invalidation should never leave an entry untracked.
    private func rememberChat(_ key: String) {
        chatOrder.removeAll { $0 == key }
        chatOrder.append(key)
        while chatOrder.count > 8, let index = chatOrder.firstIndex(where: {
            $0 != openChat?.id && !sendingChats.contains($0) && threadReads[$0] == nil
        }) {
            let evicted = chatOrder.remove(at: index)
            recentChats.removeValue(forKey: evicted)
            threadMessagesByKey.removeValue(forKey: evicted)
        }
    }

    public func loadGroupContextIfNeeded(
        hostId: String,
        groupId: String,
        limit: Int = 12,
        force: Bool = false,
        silent: Bool = false,
        preserving optimistic: ThreadMessage? = nil
    ) async {
        let key = "\(hostId)::\(groupId)"
        if !force && threadMessagesByKey[key] != nil { return }
        if let active = threadReads[key] {
            await active.task.value
            // A receipt needs a read that started after the send. A short
            // details read also cannot satisfy a full conversation request.
            if optimistic == nil && active.limit >= limit { return }
        }
        guard !Task.isCancelled, threadReads[key] == nil, !sendingChats.contains(key),
              let host = chatHost(hostId: hostId, groupId: groupId) else { return }
        let read = Task {
            defer {
                if !Task.isCancelled {
                    self.threadReads.removeValue(forKey: key)
                    if limit >= 24 && self.threadMessagesByKey[key] != nil { self.rememberChat(key) }
                }
            }
            await self.readGroupContext(host: host, groupId: groupId, limit: limit,
                                        silent: silent, preserving: optimistic)
        }
        threadReads[key] = (limit, read)
        await read.value
    }

    private func readGroupContext(host: HostRecord, groupId: String, limit: Int,
                                  silent: Bool, preserving optimistic: ThreadMessage?) async {
        let hostId = host.hostId
        let key = "\(hostId)::\(groupId)"
        func isCurrent() -> Bool {
            !Task.isCancelled && chatHost(hostId: hostId, groupId: groupId)?.deviceId == host.deviceId
        }

        if !silent {
            loadingThreadKeys.insert(key)
        }
        defer {
            if !silent && !Task.isCancelled {
                loadingThreadKeys.remove(key)
            }
        }

        if threadMessagesByKey[key] == nil, limit >= 24 {
            let cached = await adapter.cachedGroupMessages(host: host, groupId: groupId, limit: limit)
            guard isCurrent(), threadMessagesByKey[key] == nil else { return }
            if !cached.isEmpty { threadMessagesByKey[key] = cached }
        }
        let previous = threadMessagesByKey[key]
        do {
            var messages = try await adapter.fetchGroupContext(host: host, groupId: groupId, limit: limit)
            guard isCurrent(), !sendingChats.contains(key), threadMessagesByKey[key] == previous else { return }
            if let optimistic, !messages.contains(where: { $0.isUser && $0.text == optimistic.text }) {
                messages.append(optimistic)
            }
            if messages != previous { threadMessagesByKey[key] = messages }
            if limit >= 24 { recentChats[key] = .now }
        } catch {
            if !silent && isCurrent() {
                showBanner(error.localizedDescription, tone: .warning)
            }
        }
    }

    // MARK: - QR Pairing & Host Management

    public func completePairing(
        payload: DevicePairingPayload,
        endpoint: URL?,
        hostDisplayName: String,
        deviceName: String,
        relayAuthToken: String? = nil
    ) async throws -> HostRecord {
        let record = try await adapter.pairWithQR(
            payload: payload,
            endpoint: endpoint,
            hostDisplayName: hostDisplayName,
            deviceName: deviceName,
            relayAuthToken: relayAuthToken,
            identityStore: identityStore
        )

        // 首次配对真实 Host 后永久退场示例数据，避免演示卡片混入真实收件箱或在删空后重现
        await hostStore.markDemoHostsRetired()
        let demoIds = hosts.filter(\.isDemo).map(\.hostId)
        for demoId in demoIds {
            summaries.removeValue(forKey: demoId)
            hostStates.removeValue(forKey: demoId)
            _ = try? await hostStore.remove(hostId: demoId)
        }
        if let selectedHostId, demoIds.contains(selectedHostId) {
            self.selectedHostId = nil
        }

        hosts = try await hostStore.upsert(record)
        clearChatCache(for: record.hostId)
        hostStates[record.hostId] = .online
        showBanner(L10n.f("banner.paired_with", record.displayName), tone: .success)
        onHostPaired?(record)
        await refreshAll()
        return record
    }

    /// 配置或清空指定 Host 的远端加密中转地址与可选口令。
    public func updateHostRelay(
        host: HostRecord,
        relayUrl: String?,
        relayAuthToken: String?
    ) async throws {
        let cleanedUrl = relayUrl?.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveUrl = (cleanedUrl?.isEmpty == false) ? cleanedUrl : nil
        let cleanedToken = relayAuthToken?.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveToken = (cleanedToken?.isEmpty == false) ? cleanedToken : nil

        try await adapter.setHostRelay(
            host: host,
            relayUrl: effectiveUrl,
            relayAuthToken: effectiveToken
        )

        if let idx = hosts.firstIndex(where: { $0.hostId == host.hostId }) {
            hosts[idx].relayUrl = effectiveUrl
            try? await hostStore.saveHosts(hosts)
        }
        showBanner(
            effectiveUrl == nil ? L10n.t("banner.relay_cleared") : L10n.t("banner.relay_saved"),
            tone: .success
        )
        await refreshAll()
    }

    /// 撤销单个 Host 并清理本机凭据与待发队列；其余 Host 完全不受影响。
    public func revokeAndRemoveHost(_ host: HostRecord) async {
        if !host.isDemo && !host.isRevoked {
            try? await adapter.revokeDevice(host: host, deviceId: host.deviceId)
        }
        identityStore.deleteDeviceToken(for: host.hostId)
        clearChatCache(for: host.hostId)
        try? await adminAuthStore.clear(hostID: host.hostId)
        pendingOfflineActions = await offlineQueue.removeAll(forHostId: host.hostId)
        summaries.removeValue(forKey: host.hostId)
        hostStates.removeValue(forKey: host.hostId)
        let hostPrefix = "\(host.hostId)::"
        pendingDrafts = pendingDrafts.filter { !$0.key.hasPrefix(hostPrefix) }
        let removedDrafts = draftsByItemId.keys.filter { $0.hasPrefix(hostPrefix) }
        if !removedDrafts.isEmpty {
            for key in removedDrafts { draftsByItemId.removeValue(forKey: key) }
            preferencesStore.saveDrafts(draftsByItemId)
        }
        let removedRecipients = lastRecipientByGroupKey.keys.filter { $0.hasPrefix(hostPrefix) }
        if !removedRecipients.isEmpty {
            for key in removedRecipients { lastRecipientByGroupKey.removeValue(forKey: key) }
            preferencesStore.saveLastRecipients(lastRecipientByGroupKey)
        }
        if hostAliasesById.removeValue(forKey: host.hostId) != nil {
            preferencesStore.saveHostAliases(hostAliasesById)
        }
        if dismissedErrors.removeValue(forKey: host.hostId) != nil {
            preferencesStore.saveDismissedErrors(dismissedErrors)
        }
        if archivedGroupIdsByHost.removeValue(forKey: host.hostId) != nil {
            preferencesStore.saveArchivedGroups(archivedGroupIdsByHost)
        }
        if selectedHostId == host.hostId {
            selectedHostId = nil
        }
        if let updated = try? await hostStore.remove(hostId: host.hostId) {
            hosts = updated
        } else {
            hosts.removeAll { $0.hostId == host.hostId }
        }
        if !host.isDemo || hosts.isEmpty {
            await hostStore.markDemoHostsRetired()
        }
        await reloadPendingOfflineActions()
        publishWidgetSnapshot()
        showBanner(L10n.f("banner.disconnected", host.displayName), tone: .neutral)
    }

    public func registerAPNsTokenAcrossHosts(_ hexToken: String, sandbox: Bool) async {
        for host in hosts where !host.isRevoked && !host.isDemo {
            await registerAPNsToken(hexToken, for: host, sandbox: sandbox)
        }
    }

    public func registerAPNsToken(_ hexToken: String, for host: HostRecord, sandbox: Bool) async {
        guard !host.isRevoked && !host.isDemo else { return }
        let request = PushDeviceRegisterRequest(
            platform: .apns,
            deviceToken: hexToken,
            deviceId: host.deviceId,
            sandbox: sandbox
        )
        _ = try? await adapter.registerPushToken(host: host, request: request)
    }

    public func loadDevicePublicKeyFingerprint() -> String {
        guard let identity = try? identityStore.loadOrCreateIdentity() else {
            return L10n.t("common.unavailable")
        }
        let key = identity.publicKeyBase64
        guard key.count > 16 else { return key }
        return "\(key.prefix(8))…\(key.suffix(8))"
    }

    public func showBanner(_ message: String, tone: FeedbackBanner.Tone = .neutral) {
        let current = FeedbackBanner(message: message, tone: tone)
        banner = current
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(3.6))
            guard let self, self.banner?.id == current.id else { return }
            self.banner = nil
        }
    }

    public func dismissBanner() {
        banner = nil
    }

    // MARK: - Snapshot Sync (WidgetKit & ActivityKit)

    private func publishWidgetSnapshot(activeRows rows: [InboxRowModel]? = nil) {
        let activeRows = rows ?? allRows(for: .needsYou)
        let approvalCount = activeRows.filter { $0.item.kind == .waitingApproval }.count
        let replyCount = activeRows.filter { $0.item.kind == .waitingReply }.count
        let errorCount = activeRows.filter { $0.item.kind == .memberError }.count
        let workingCount = allGroups.filter { $0.runningCount > 0 }.count
        let onlineCount = hosts.filter { hostStates[$0.hostId]?.isHealthy == true }.count

        let topItems = activeRows.prefix(3).map { row in
            CompanionWidgetSnapshot.PreviewItem(
                id: row.id,
                hostId: row.item.hostId,
                groupId: row.item.groupId,
                hostName: row.hostName,
                groupTitle: row.groupTitle,
                actorId: row.item.actorId,
                kind: row.item.kind,
                summary: row.item.displaySummary
            )
        }

        let snapshot = CompanionWidgetSnapshot(
            updatedAt: Date(),
            totalNeedsYouCount: activeRows.count,
            waitingApprovalCount: approvalCount,
            waitingReplyCount: replyCount,
            memberErrorCount: errorCount,
            activeWorkingGroupsCount: workingCount,
            onlineHostsCount: onlineCount,
            totalHostsCount: hosts.count,
            topItems: topItems
        )
        SharedSnapshotBridge.save(snapshot, directoryURL: snapshotDirectoryURL)
        onSnapshotUpdated?(snapshot)
    }
}
