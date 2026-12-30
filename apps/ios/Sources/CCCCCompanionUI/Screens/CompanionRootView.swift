import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// iOS 伴侣客户端根视图：
/// - 当存在可直连的 Web 主机时，iPhone 用底部胶囊在 Web 工作台、Chet 与原生待处理之间切换，iPad 两者并排；
/// - 主机管理与扫码配对按需拉起原生 Sheet；
/// - 收到推送/点击小组件时直接弹出原生快办卡片；尚未配对 Web 主机或纯中继模式下自动全屏呈现原生待处理页。
public struct CompanionRootView: View {
    @Bindable var store: CompanionStore
    @Bindable var pushManager: WakePushManager
    @State private var biometric = BiometricAuthService()
    @State private var appearance = AppearanceCoordinator()
    @State private var liveActivity = LiveActivityCoordinator()
    @State private var networkPath = NetworkPathCoordinator()
    @State private var updateChecker = AppUpdateChecker()
    @State private var hasBootstrappedSession = false

    private struct PairingSheetSession: Identifiable {
        let id = UUID()
        let initialPayload: String?
    }

    @State private var activeWebHostId: String?
    @State private var webTarget: WebWorkspaceTarget?
    @State private var hostSwitchNotice: String?
    @State private var hostSwitchNoticeTask: Task<Void, Never>?
    @State private var webSession = WebWorkspaceSession()
    /// iPhone 上当前显示的页面；宽屏并排时不使用。
    @State private var page: CompanionPage = .workspace
    @State private var chetInConversation = false
    @State private var wideShowsChets = false
    /// 底部胶囊是否展开成主机列表。
    @State private var isCapsuleExpanded = false
    /// 切换页面的滑动距离：整屏宽度，含左右安全区（折叠屏外屏、横屏）。量到之前先放到屏幕外。
    @State private var pageWidth: CGFloat = 2000
    @State private var keyboard = KeyboardOverlap()
    /// 不含键盘的底部安全区。
    @State private var restingBottomInset: CGFloat = 0
    @State private var selectedRow: InboxRowModel?
    @State private var selectedGroupChat: GroupSummary?
    /// 原生待处理页在宽屏下把详情放在右侧，不再弹窗。
    /// 用 State 保存：Sheet 收起的回调来得晚，需读到当时的布局，否则展开时会清掉正在看的条目。
    @State private var showsDetailInPane = false
    /// 宽屏且已加载 Web 工作台：左侧常驻待处理，右侧是工作台。
    @State private var isInboxDocked = false
    @State private var containerWidth: CGFloat = 0
    @State private var containerHeight: CGFloat = 0
    @State private var isShowingHosts = false
    @State private var pairingSession: PairingSheetSession?

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    public init(store: CompanionStore, pushManager: WakePushManager) {
        self.store = store
        self.pushManager = pushManager
    }

    private var hasWebCapableHost: Bool {
        store.hosts.contains(where: \.supportsWebWorkspace)
    }

    private var isWide: Bool {
        horizontalSizeClass == .regular
    }

    /// 矮屏（如 iPhone Duo 外屏）的半高弹层会切掉底部操作按钮，改用能完整放下操作区的高度。
    private var detailDetents: Set<PresentationDetent> {
        containerHeight > 0 && containerHeight < 700 ? [.height(480), .large] : [.medium, .large]
    }

    private func sheetItem<Item>(_ source: Binding<Item?>) -> Binding<Item?> {
        Binding(
            get: { showsDetailInPane ? nil : source.wrappedValue },
            set: { if !showsDetailInPane { source.wrappedValue = $0 } }
        )
    }

    private var isPresentingSheet: Bool {
        selectedRow != nil || selectedGroupChat != nil || isShowingHosts || pairingSession != nil
    }

    public var body: some View {
        let _ = store.language
        ZStack(alignment: .bottom) {
            if hasWebCapableHost {
                workspaceLayout
            } else if !store.hasLoadedHosts {
                // 主机列表读完前先画骨架，避免闪一下「没有主机」
                WebWorkspaceSkeleton()
                    .padding(.bottom, workspaceBottomPadding)
                    .background(CompanionTheme.webChrome.ignoresSafeArea())
                    .accessibilityHidden(true)
            } else {
                InboxSplitView(
                    store: store,
                    isWide: isWide,
                    selectedRow: $selectedRow,
                    selectedGroup: $selectedGroupChat,
                    onOpenGroupChat: { row, group in
                        openGroupConversation(group: group, eventId: row.item.sourceEventId)
                    }
                ) {
                    NeedsYouInboxView(
                        store: store,
                        updateChecker: updateChecker,
                        isSplit: isWide,
                        selectedRowId: selectedGroupChat == nil ? selectedRow?.id : nil,
                        selectedGroupId: selectedGroupChat?.id,
                        onSelectRow: { row in
                            showDetail(row)
                        },
                        onSelectGroup: { group in
                            openGroupConversation(group: group, eventId: nil)
                        },
                        onOpenHosts: {
                            isShowingHosts = true
                        },
                        onOpenPairing: {
                            pairingSession = PairingSheetSession(initialPayload: nil)
                        }
                    )
                }
            }

            if let banner = store.banner, !isPresentingSheet {
                FeedbackBannerView(banner: banner, onDismiss: { store.dismissBanner() })
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.bottom, CompanionTheme.Spacing.lg + (showsPageCapsule ? capsuleClearance : 0))
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if biometric.isLockEnabled && !biometric.isUnlocked {
                BiometricLockOverlay(biometric: biometric)
            }
        }
        .background {
            Color.clear
                .ignoresSafeArea(.keyboard)
                .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: {
                    // 键盘弹出期间读到的安全区包含键盘高度
                    if !keyboard.isVisible { restingBottomInset = $0 }
                }
        }
        .animation(CompanionMotion.smooth, value: store.banner?.id)
        .animation(CompanionMotion.smooth, value: biometric.isUnlocked)
        .preferredColorScheme(appearance.resolvedColorScheme)
        .environment(\.locale, store.resolvedLocale)
        .sheet(item: sheetItem($selectedRow)) { row in
            ActionDetailSheet(
                row: row,
                store: store,
                onOpenGroupChat: { group in
                    let eventId = row.item.sourceEventId
                    selectedRow = nil
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(220))
                        openGroupConversation(group: group, eventId: eventId)
                    }
                }
            )
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
            .presentationDetents(detailDetents)
            .presentationDragIndicator(.visible)
        }
        .sheet(item: sheetItem($selectedGroupChat)) { group in
            QuickGroupChat(initial: group, store: store) { destination in
                guard let host = store.hosts.first(where: { $0.hostId == destination.hostId }),
                      let url = host.webWorkspaceURL(groupId: destination.groupId) else { return }
                selectedGroupChat = nil
                switchWebHost(to: host, explicitURL: url)
            }
                .preferredColorScheme(appearance.resolvedColorScheme)
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $isShowingHosts) {
            HostsManagementView(
                store: store,
                biometric: biometric,
                pushManager: pushManager,
                appearance: appearance,
                updateChecker: updateChecker,
                onOpenPairing: {
                    pairingSession = PairingSheetSession(initialPayload: nil)
                }
            )
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
            .presentationDetents([.large])
        }
        .sheet(item: $pairingSession) { session in
            PairingView(store: store, initialRawPayload: session.initialPayload)
                .preferredColorScheme(appearance.resolvedColorScheme)
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.large])
        }
        .onChange(of: isWide && !hasWebCapableHost, initial: true) { _, inPane in
            showsDetailInPane = inPane
        }
        .onChange(of: isWide && hasWebCapableHost, initial: true) { _, docked in
            isInboxDocked = docked
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width + $0.safeAreaInsets.leading + $0.safeAreaInsets.trailing
        } action: { pageWidth = $0 }
        // 连同安全区一起量，键盘弹出时高度不变
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom
        } action: { containerHeight = $0 }
        .onChange(of: hasWebCapableHost) { _, _ in
            // 切到 Web 工作台后右侧详情不再存在，避免它突然变成弹窗
            if !hasWebCapableHost { page = .workspace; wideShowsChets = false }
            guard isWide else { return }
            selectedRow = nil
            selectedGroupChat = nil
        }
        .onChange(of: store.hosts.filter(\.isRevoked).map(\.hostId)) { _, revokedIds in
            for hostId in revokedIds { WebWorkspaceSnapshotStore().remove(hostId: hostId) }
        }
        .onOpenURL { url in
            guard let link = CompanionDeepLink.parse(url) else { return }
            switch link {
            case .pair(let rawURL):
                isShowingHosts = false
                selectedRow = nil
                pairingSession = PairingSheetSession(initialPayload: rawURL)
            case .item(let hostId, let groupId, let itemId):
                isShowingHosts = false
                pairingSession = nil
                Task {
                    await openNotificationTarget(
                        NotificationRouteTarget(hostId: hostId, groupId: groupId, itemId: itemId)
                    )
                }
            case .inbox:
                isShowingHosts = false
                pairingSession = nil
                selectedRow = nil
                page = .inbox
            }
        }
        .onChange(of: pushManager.pendingRouteTarget?.id) { _, _ in
            guard let target = pushManager.consumePendingRouteTarget() else { return }
            Task { await openNotificationTarget(target) }
        }
        .task {
            appearance.start()
            let manager = pushManager
            let companionStore = store
            let coordinator = liveActivity
            manager.configure(store: companionStore)
            companionStore.onLanguageChanged = { [weak manager] _ in
                manager?.refreshInteractiveCategories()
            }
            companionStore.onSnapshotUpdated = { [weak manager] snapshot in
                manager?.syncBadge(count: snapshot.totalNeedsYouCount)
                coordinator.sync(with: snapshot)
            }
            companionStore.onNeedsYouItemsAppeared = { [weak manager, weak companionStore] newRows in
                guard let companionStore else { return }
                let badge = companionStore.totalNeedsYouCount
                for row in newRows.prefix(2) {
                    manager?.postLocalNotification(for: row, badgeCount: badge)
                }
            }
            companionStore.onHostPaired = { [weak manager] host in
                manager?.registerTokenForHost(host)
            }
            await companionStore.bootstrap()
            hasBootstrappedSession = true
            networkPath.start { [weak companionStore] in
                await companionStore?.resumeLiveSync()
            }
            if let target = manager.consumePendingRouteTarget() {
                await openNotificationTarget(target)
            }
            await updateChecker.checkIfNeeded()
        }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase != .active { store.flushDrafts() }
            switch newPhase {
            case .active:
                appearance.refreshForForeground()
                guard hasBootstrappedSession else { return }
                let companionStore = store
                networkPath.start { [weak companionStore] in
                    await companionStore?.resumeLiveSync()
                }
                Task {
                    await companionStore.resumeLiveSync()
                }
                Task {
                    await updateChecker.checkIfNeeded()
                }
            case .background:
                appearance.stop()
                networkPath.stop()
                biometric.lockIfNeeded()
                let companionStore = store
                Task {
                    await companionStore.stopLiveSync()
                }
            default:
                break
            }
        }
    }

    private var showsPageCapsule: Bool {
        hasWebCapableHost && !isWide
    }

    private var capsuleClearance: CGFloat {
        PageCapsuleMetrics.clearance(bottomSafeArea: restingBottomInset)
    }

    /// 工作台给胶囊或键盘让出的高度，取较大的一个。
    private var workspaceBottomPadding: CGFloat {
        // The offscreen WebKit workspace need not reflow for the native chat keyboard.
        let overlap = isWide || page == .workspace ? keyboard.height : 0
        return max(isWide ? 0 : capsuleClearance, overlap)
    }

    /// iPhone：工作台与待处理左右相邻，由底部胶囊切换，两页都保活。iPad：待处理在左，工作台在右。
    private var workspaceLayout: some View {
        ZStack(alignment: .bottom) {
            HStack(spacing: 0) {
                if isWide {
                    inboxPane(isDocked: true)
                        #if os(iOS)
                        .safeAreaInset(edge: .bottom) {
                            Button {
                                wideShowsChets = true
                            } label: {
                                Label("Chet", systemImage: "phone.bubble").frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                            .padding(.horizontal).padding(.vertical, 6)
                        }
                        .sheet(isPresented: $wideShowsChets) {
                            chetPane(presented: true)
                                .presentationDetents([.large])
                        }
                        #endif
                        .frame(width: InboxSidebar.width(in: containerWidth))
                    InboxSidebar.divider
                }
                workspacePane
                    .padding(.bottom, workspaceBottomPadding)
                    .ignoresSafeArea(.keyboard, edges: .bottom)
                    .background(CompanionTheme.webChrome.ignoresSafeArea())
            }
            .offset(x: isWide || page == .workspace ? 0 : -pageWidth)
            .accessibilityHidden(!isWide && page != .workspace)

            if !isWide {
                inboxPane(isDocked: false)
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        Color.clear.frame(height: capsuleClearance)
                    }
                    .offset(x: page == .inbox ? 0 : pageWidth)
                    .accessibilityHidden(page != .inbox)

                #if os(iOS)
                if page == .chet {
                    chetPane(presented: false)
                        .padding(.bottom, chetInConversation || keyboard.isVisible ? 0 : capsuleClearance)
                        .background(CompanionTheme.canvas.ignoresSafeArea())
                        .transition(.opacity)
                }
                #endif

                Color.black.opacity(isCapsuleExpanded ? 0.18 : 0)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        withAnimation(CompanionMotion.page) { isCapsuleExpanded = false }
                    }
                    .allowsHitTesting(isCapsuleExpanded)
                    .accessibilityHidden(true)

                // 键盘出现时整个移除，不只设透明，避免从半透明的键盘工具条后面透出影子
                ZStack {
                    if !keyboard.isVisible && !(page == .chet && chetInConversation) {
                        PageCapsule(
                            page: $page,
                            isExpanded: $isCapsuleExpanded,
                            store: store,
                            activeHostId: activeWebHostId,
                            onSwitchHost: { switchWebHost(to: $0, explicitURL: nil) },
                            onOpenHosts: { isShowingHosts = true }
                        ) {
                            WebWorkspaceMenuItems(
                                store: store,
                                appearance: appearance,
                                session: webSession,
                                activeHostId: activeWebHostId,
                                listsHosts: false,
                                onSwitchHost: { switchWebHost(to: $0, explicitURL: nil) },
                                onOpenHosts: { isShowingHosts = true },
                                onOpenPairing: { pairingSession = PairingSheetSession(initialPayload: nil) }
                            )
                        }
                        .transition(.opacity)
                    }
                }
                .animation(CompanionMotion.quick, value: keyboard.isVisible)
                .offset(y: PageCapsuleMetrics.height - capsuleClearance)
                .ignoresSafeArea(.keyboard, edges: .bottom)
            }
        }
        .background(CompanionTheme.groupedCanvas.ignoresSafeArea())
        .onChange(of: page) { _, page in
            dismissKeyboard()
            if page != .chet { chetInConversation = false }
        }
        .onChange(of: isWide) { _, wide in
            if wide && page == .chet { page = .workspace; wideShowsChets = true }
            if !wide && wideShowsChets { wideShowsChets = false; page = .chet }
        }
        .onChange(of: keyboard.isVisible || isWide) { _, hidesCapsule in
            if hidesCapsule { isCapsuleExpanded = false }
        }
        .onAppear { keyboard.start() }
    }

    #if os(iOS)
    private func chetPane(presented: Bool) -> some View {
        ChetHome(hosts: store.hosts.filter(\.supportsWebWorkspace), hostID: $activeWebHostId,
                 inConversation: $chetInConversation, openWorkspace: {
                    wideShowsChets = false
                    page = .workspace
                 }, openGroup: { address, groupID in
                    let webHosts = store.hosts.filter(\.supportsWebWorkspace)
                    guard let host = webHosts.first(where: { $0.hostId == activeWebHostId }) ?? webHosts.first,
                          host.hostId == address.hostID,
                          let url = host.webWorkspaceURL(groupId: groupID) else { return }
                    wideShowsChets = false
                    switchWebHost(to: host, explicitURL: url)
                 }, presented: presented)
    }
    #endif

    private var workspacePane: some View {
        WebWorkspaceView(
            store: store,
            activeHostId: $activeWebHostId,
            target: $webTarget,
            appearance: appearance,
            session: webSession,
            switchNoticeText: hostSwitchNotice,
            isInboxPresented: isWide || page != .workspace,
            isInboxDocked: isWide,
            isKeyboardVisible: keyboard.isVisible,
            onOpenInbox: {
                withAnimation(CompanionMotion.page) { page = .inbox }
            },
            onSwitchHost: { host in
                switchWebHost(to: host, explicitURL: nil)
            },
            onOpenHosts: {
                isShowingHosts = true
            },
            onOpenPairing: {
                pairingSession = PairingSheetSession(initialPayload: nil)
            },
            onOpenNativeFallbackChat: { group in
                selectedGroupChat = group
            }
        )
    }

    /// 并排时点条目在右侧打开对应对话；iPhone 上弹出详情。
    private func inboxPane(isDocked: Bool) -> some View {
        NavigationStack {
            NeedsYouInboxView(
                store: store,
                updateChecker: updateChecker,
                isSplit: isDocked,
                onSelectRow: { row in
                    showDetail(row)
                },
                onSelectGroup: { group in
                    if !isDocked && store.canChat(in: group) {
                        selectedGroupChat = group
                    } else {
                        openGroupConversation(group: group, eventId: nil)
                    }
                },
                onOpenHosts: {
                    isShowingHosts = true
                },
                onOpenPairing: {
                    pairingSession = PairingSheetSession(initialPayload: nil)
                }
            )
        }
    }

    private func dismissKeyboard() {
        #if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }

    private func showDetail(_ row: InboxRowModel) {
        if isInboxDocked,
           let host = store.hosts.first(where: { $0.hostId == row.item.hostId }),
           let url = host.webWorkspaceURL(groupId: row.item.groupId, eventId: row.item.sourceEventId)
        {
            switchWebHost(to: host, explicitURL: url)
            if row.item.kind == .doneUnread && !row.item.isResolved {
                Task { await store.markRead(item: row.item) }
            }
            return
        }
        if showsDetailInPane { selectedGroupChat = nil }
        selectedRow = row
    }

    private func openGroupConversation(group: GroupSummary, eventId: String?) {
        if let host = store.hosts.first(where: { $0.hostId == group.hostId }),
           let url = host.webWorkspaceURL(groupId: group.groupId, eventId: eventId)
        {
            switchWebHost(to: host, explicitURL: url)
            return
        }
        if showsDetailInPane { selectedRow = nil }
        selectedGroupChat = group
    }

    private func switchWebHost(to host: HostRecord, explicitURL: URL?) {
        guard host.supportsWebWorkspace else { return }
        let webHosts = store.hosts.filter(\.supportsWebWorkspace)
        let previousId = activeWebHostId ?? webHosts.first?.hostId
        let didChangeHost = previousId != host.hostId
        activeWebHostId = host.hostId
        withAnimation(CompanionMotion.page) { page = .workspace }

        if let explicitURL {
            webTarget = WebWorkspaceTarget(hostId: host.hostId, url: explicitURL)
        }

        // iPhone 的胶囊上已经写着主机名
        if didChangeHost && webHosts.count >= 2 && isWide {
            showHostSwitchNotice(host.displayName)
        }
    }

    private func showHostSwitchNotice(_ hostName: String) {
        hostSwitchNoticeTask?.cancel()
        hostSwitchNotice = L10n.f("web.switched_to_host", hostName)
        hostSwitchNoticeTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1250))
            guard !Task.isCancelled else { return }
            hostSwitchNotice = nil
        }
    }

    private func openNotificationTarget(_ target: NotificationRouteTarget) async {
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            showDetail(row)
            return
        }
        await store.refreshAll()
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            showDetail(row)
        } else if target.itemId != nil {
            store.showBanner(L10n.t("notify.item_unavailable"))
        }
    }
}
