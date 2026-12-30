import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// Groups, Chet and the device inbox share one selection, never one login across hosts.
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

    @State private var navigation = NativeWorkspaceNavigation()
    @State private var loginHost: HostRecord?
    @State private var pendingLink: CompanionDeepLink?
    @State private var accountID = UUID()
    @State private var toolMenu: WorkspaceGroupContext?
    @State private var groupSheet: WorkspaceGroupSheet?
    @State private var page: CompanionPage = .workspace
    @State private var chetInConversation = false
    /// 底部胶囊是否展开成主机列表。
    @State private var isCapsuleExpanded = false
    @State private var keyboard = KeyboardOverlap()
    /// 不含键盘的底部安全区。
    @State private var restingBottomInset: CGFloat = 0
    @State private var selectedRow: InboxRowModel?
    @State private var selectedGroupChat: GroupSummary?
    /// 原生待处理页在宽屏下把详情放在右侧，不再弹窗。
    /// 用 State 保存：Sheet 收起的回调来得晚，需读到当时的布局，否则展开时会清掉正在看的条目。
    @State private var showsDetailInPane = false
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

    private var workspaceHosts: [HostRecord] {
        #if os(iOS)
        store.hosts.filter(\.supportsNativeWorkspace)
        #else
        []
        #endif
    }

    private var selectedHost: HostRecord? {
        workspaceHosts.first { $0.hostId == navigation.hostID } ?? workspaceHosts.first
    }

    private var hostSelection: Binding<String?> {
        Binding(get: { selectedHost?.hostId }, set: { navigation.select($0) })
    }

    private var avatarLoader: NativeAvatarImageDataLoader {
        let host = selectedHost
        return { url in
            guard let host, host.isSameOrigin(as: url) else { throw URLError(.unsupportedURL) }
            return try await NativeWorkspaceClient(host: host).avatarData(from: url)
        }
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
            || loginHost != nil || groupSheet != nil
    }

    private var isLocked: Bool { biometric.isLockEnabled && !biometric.isUnlocked }

    private var workspaceVisible: Bool { !isPresentingSheet && !isLocked }

    public var body: some View {
        let _ = store.language
        ZStack(alignment: .bottom) {
            if isLocked {
                BiometricLockOverlay(biometric: biometric)
            } else if !workspaceHosts.isEmpty {
                workspaceLayout
            } else if !store.hasLoadedHosts {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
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

            if let banner = store.banner, !isPresentingSheet, !isLocked {
                FeedbackBannerView(banner: banner, onDismiss: { store.dismissBanner() })
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.bottom, CompanionTheme.Spacing.lg + (showsPageCapsule ? capsuleClearance : 0))
                    .transition(.move(edge: .bottom).combined(with: .opacity))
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
                selectedGroupChat = nil
                openGroupConversation(group: destination, eventId: nil)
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
        .sheet(item: $loginHost) { host in
            NativeWorkspaceLogin(host: host) { session in
                guard host.hostId == selectedHost?.hostId, loginHost?.id == host.id else { return }
                if session.role.isSignedIn {
                    loginHost = nil
                    navigation.prepareReturn()
                } else {
                    navigation.reset()
                }
                refreshAccount()
            }
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
        }
        .confirmationDialog(
            L10n.t("common.more"), isPresented: Binding(
                get: { toolMenu != nil }, set: { if !$0 { toolMenu = nil } }
            ), presenting: toolMenu
        ) { group in
            ForEach(WorkspaceGroupTool.allCases) { tool in
                Button(L10n.t(tool.rawValue)) {
                    groupSheet = WorkspaceGroupSheet(group: group, tool: tool)
                }
            }
        }
        .sheet(item: $groupSheet) { sheet in
            sheet.content(onJump: { event in
                groupSheet = nil
                openGroup(hostID: sheet.group.client.hostID, groupID: sheet.group.groupID, eventID: event)
            }, onUpdate: {
                groupSheet = nil
                navigation.prepareReturn()
                accountID = UUID()
            })
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
        }
        .environment(\.nativeAvatarImageDataLoader, avatarLoader)
        .environment(\.nativeAvatarCacheScope, accountID)
        .onChange(of: isWide && workspaceHosts.isEmpty, initial: true) { _, inPane in
            showsDetailInPane = inPane
        }
        .onChange(of: selectedHost.map(WorkspaceHostIdentity.init), initial: true) { previous, current in
            if let previous, previous.id == current?.id { navigation.reset() }
            navigation.select(current?.id)
            if previous != nil {
                loginHost = nil
                toolMenu = nil
                groupSheet = nil
                refreshAccount()
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
        // 连同安全区一起量，键盘弹出时高度不变
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom
        } action: { containerHeight = $0 }
        .onChange(of: workspaceHosts.isEmpty) { _, empty in
            if empty { page = .workspace }
            if isWide {
                selectedRow = nil
                selectedGroupChat = nil
            }
        }
        .onOpenURL { url in
            if let link = CompanionDeepLink.parse(url) { receive(link) }
        }
        .onChange(of: isLocked) { _, locked in
            if locked {
                navigation.prepareReturn()
                closeOverlays()
            } else if let link = pendingLink {
                pendingLink = nil
                receive(link)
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
        guard !workspaceHosts.isEmpty, !isWide, !keyboard.isVisible else { return false }
        switch page {
        case .workspace: return !navigation.inGroup
        case .chet: return !chetInConversation
        case .inbox: return true
        }
    }

    private var capsuleClearance: CGFloat {
        PageCapsuleMetrics.clearance(bottomSafeArea: restingBottomInset)
    }

    // Only the visible branch owns a chat stream. Moving it offscreen would
    // leave its tasks, input responders and image decoding active.
    private var workspaceLayout: some View {
        ZStack(alignment: .bottom) {
            HStack(spacing: 0) {
                if isWide {
                    inboxPane(isDocked: true)
                        .safeAreaInset(edge: .bottom) {
                            Button {
                                page = page == .chet ? .workspace : .chet
                            } label: {
                                if page == .chet {
                                    Label(L10n.t("groups.title"), systemImage: "bubble.left.and.bubble.right")
                                } else {
                                    Label("Chet", systemImage: "phone.bubble")
                                }
                            }
                            .frame(maxWidth: .infinity)
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                            .padding(.horizontal).padding(.vertical, 6)
                        }
                        .frame(width: InboxSidebar.width(in: containerWidth))
                    InboxSidebar.divider
                }
                workspacePage
                    .id(accountID)
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        if showsPageCapsule { Color.clear.frame(height: capsuleClearance) }
                    }
            }
            if showsPageCapsule {
                if isCapsuleExpanded {
                    Color.black.opacity(0.18)
                        .ignoresSafeArea()
                        .onTapGesture { withAnimation(CompanionMotion.page) { isCapsuleExpanded = false } }
                        .accessibilityHidden(true)
                }
                PageCapsule(
                    page: $page, isExpanded: $isCapsuleExpanded, store: store,
                    activeHostId: selectedHost?.hostId,
                    onSwitchHost: { host in
                        navigation.select(host.hostId)
                        page = .workspace
                    },
                    onOpenHosts: { isShowingHosts = true }
                ) {
                    if let host = selectedHost {
                        Button(L10n.t("auth.title"), systemImage: "person.badge.key") { loginHost = host }
                    }
                    Button(L10n.t("auth.manageHosts"), systemImage: "server.rack") { isShowingHosts = true }
                    Button(L10n.t("auth.pair"), systemImage: "qrcode.viewfinder") {
                        pairingSession = PairingSheetSession(initialPayload: nil)
                    }
                }
                .offset(y: PageCapsuleMetrics.height - capsuleClearance)
                .transition(.opacity)
            }
        }
        .background(CompanionTheme.groupedCanvas.ignoresSafeArea())
        .onChange(of: page) { _, page in
            dismissKeyboard()
            if page != .chet { chetInConversation = false }
        }
        .onChange(of: showsGroups) { _, visible in
            if !visible { navigation.prepareReturn() }
        }
        .onChange(of: showsPageCapsule) { _, visible in
            if !visible { isCapsuleExpanded = false }
        }
        .onAppear { keyboard.start() }
    }

    private var showsGroups: Bool { page == .workspace || (isWide && page == .inbox) }

    @ViewBuilder private var workspacePage: some View {
        #if os(iOS)
        if showsGroups {
            let owner = selectedHost.map(WorkspaceHostIdentity.init)
            NativeGroupListView(
                hosts: workspaceHosts, activeHostID: hostSelection, target: navigation.target,
                isVisible: workspaceVisible,
                onLogin: { presentLogin($0) },
                onManage: { client, groupID in
                    guard selectedHost.map(WorkspaceHostIdentity.init) == WorkspaceHostIdentity(client.host) else { return }
                    toolMenu = WorkspaceGroupContext(client: client, groupID: groupID)
                },
                onRoute: { route in
                    guard let owner, selectedHost.map(WorkspaceHostIdentity.init) == owner else { return }
                    navigation.didNavigate(route, on: owner.id)
                },
                onArchived: { id, archived in
                    guard id == owner?.id, selectedHost.map(WorkspaceHostIdentity.init) == owner else { return }
                    store.updateArchivedGroups(Array(archived), forHostId: id)
                }
            )
        } else if page == .chet {
            ChetHome(
                hosts: workspaceHosts, hostID: hostSelection, inConversation: $chetInConversation,
                openWorkspace: { if let host = selectedHost { presentLogin(host) } },
                openGroup: { address, groupID in
                    guard selectedHost?.hostId == address.hostID else { return }
                    openGroup(hostID: address.hostID, groupID: groupID)
                },
                presented: false, isVisible: workspaceVisible
            )
        } else {
            inboxPane(isDocked: false)
        }
        #else
        EmptyView()
        #endif
    }

    private func presentLogin(_ host: HostRecord) {
        guard selectedHost.map(WorkspaceHostIdentity.init) == WorkspaceHostIdentity(host),
            workspaceVisible, toolMenu == nil else { return }
        loginHost = host
    }

    private func refreshAccount() {
        NativeActorAvatar.clearImageCache()
        #if os(iOS)
        Task { await ThreadImageCache.shared.clear() }
        #endif
        accountID = UUID()
    }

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

    private func dismissKeyboard() {
        #if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }

    private func showDetail(_ row: InboxRowModel) {
        if isWide && openGroup(hostID: row.item.hostId, groupID: row.item.groupId, eventID: row.item.sourceEventId) {
            if row.item.kind == .doneUnread && !row.item.isResolved {
                Task { await store.markRead(item: row.item) }
            }
            return
        }
        if showsDetailInPane { selectedGroupChat = nil }
        selectedRow = row
    }

    private func openGroupConversation(group: GroupSummary, eventId: String?) {
        if openGroup(hostID: group.hostId, groupID: group.groupId, eventID: eventId) { return }
        if showsDetailInPane { selectedRow = nil }
        selectedGroupChat = group
    }

    @discardableResult
    private func openGroup(hostID: String, groupID: String, eventID: String? = nil) -> Bool {
        let target = NativeWorkspaceTarget(hostID: hostID, groupID: groupID, eventID: eventID)
        guard navigation.open(target, hosts: workspaceHosts) else { return false }
        page = .workspace
        isCapsuleExpanded = false
        return true
    }

    private func closeOverlays() {
        isShowingHosts = false
        pairingSession = nil
        loginHost = nil
        groupSheet = nil
        toolMenu = nil
        selectedRow = nil
        selectedGroupChat = nil
        isCapsuleExpanded = false
    }

    private func receive(_ link: CompanionDeepLink) {
        guard !isLocked else { pendingLink = link; return }
        closeOverlays()
        switch link {
        case .pair(let rawURL):
            pairingSession = PairingSheetSession(initialPayload: rawURL)
        case .item(let hostId, let groupId, let itemId):
            Task {
                await openNotificationTarget(
                    NotificationRouteTarget(hostId: hostId, groupId: groupId, itemId: itemId)
                )
            }
        case .inbox:
            page = .inbox
        }
    }

    private func openNotificationTarget(_ target: NotificationRouteTarget) async {
        await store.ensureBootstrapped()
        let link = CompanionDeepLink.item(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId)
        guard !isLocked else { pendingLink = link; return }
        closeOverlays()
        if target.itemId == nil && openGroup(hostID: target.hostId, groupID: target.groupId) { return }
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            showDetail(row)
            return
        }
        await store.refreshAll()
        guard !isLocked else { pendingLink = link; return }
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            showDetail(row)
        } else if target.itemId != nil {
            store.showBanner(L10n.t("notify.item_unavailable"))
        }
    }
}
