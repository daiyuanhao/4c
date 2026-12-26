import CCCCCompanionCore
import SwiftUI

/// iOS 伴侣客户端根视图：整合收件箱、详情 Sheet、QR 配对、Host 管理、生物识别锁、角标/小组件同步与瞬时反馈胶囊。
public struct CompanionRootView: View {
    @Bindable var store: CompanionStore
    @Bindable var pushManager: WakePushManager
    @State private var biometric = BiometricAuthService()
    @State private var liveActivity = LiveActivityCoordinator()
    @State private var networkPath = NetworkPathCoordinator()
    @State private var updateChecker = AppUpdateChecker()
    @State private var hasBootstrappedSession = false

    private enum RootTab: Hashable {
        case needsYou
        case workspace
    }

    private struct PairingSheetSession: Identifiable {
        let id = UUID()
        let initialPayload: String?
    }

    @State private var selectedTab: RootTab = .needsYou
    @State private var webTarget: WebWorkspaceTarget?
    @State private var selectedRow: InboxRowModel?
    @State private var selectedGroupChat: GroupSummary?
    @State private var isShowingHosts = false
    @State private var pairingSession: PairingSheetSession?

    @Environment(\.scenePhase) private var scenePhase

    public init(store: CompanionStore, pushManager: WakePushManager) {
        self.store = store
        self.pushManager = pushManager
    }

    private var isPresentingSheet: Bool {
        selectedRow != nil || selectedGroupChat != nil || isShowingHosts || pairingSession != nil
    }

    public var body: some View {
        let _ = store.language
        ZStack(alignment: .bottom) {
            TabView(selection: $selectedTab) {
                NavigationStack {
                    NeedsYouInboxView(
                        store: store,
                        updateChecker: updateChecker,
                        onSelectRow: { row in
                            selectedRow = row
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
                .tabItem {
                    Label(L10n.t("tab.needs_you"), systemImage: "tray.full")
                }
                .badge(store.totalNeedsYouCount)
                .tag(RootTab.needsYou)

                WebWorkspaceView(
                    store: store,
                    target: $webTarget,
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
                .tabItem {
                    Label(L10n.t("tab.workspace"), systemImage: "bubble.left.and.bubble.right")
                }
                .tag(RootTab.workspace)
            }
            .tint(CompanionTheme.accentCharcoal)

            if let banner = store.banner, !isPresentingSheet {
                FeedbackBannerView(banner: banner, onDismiss: { store.dismissBanner() })
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if biometric.isLockEnabled && !biometric.isUnlocked {
                BiometricLockOverlay(biometric: biometric)
            }
        }
        .animation(CompanionMotion.smooth, value: store.banner?.id)
        .animation(CompanionMotion.smooth, value: biometric.isUnlocked)
        .environment(\.locale, store.resolvedLocale)
        .sheet(item: $selectedRow) { row in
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
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: $selectedGroupChat) { group in
            GroupChatSheet(group: group, store: store)
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $isShowingHosts) {
            HostsManagementView(
                store: store,
                biometric: biometric,
                pushManager: pushManager,
                updateChecker: updateChecker,
                onOpenPairing: {
                    pairingSession = PairingSheetSession(initialPayload: nil)
                }
            )
            .environment(\.locale, store.resolvedLocale)
            .presentationDetents([.large])
        }
        .sheet(item: $pairingSession) { session in
            PairingView(store: store, initialRawPayload: session.initialPayload)
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.large])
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
            }
        }
        .onChange(of: pushManager.pendingRouteTarget?.id) { _, _ in
            guard let target = pushManager.consumePendingRouteTarget() else { return }
            Task { await openNotificationTarget(target) }
        }
        .task {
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
            switch newPhase {
            case .active:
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

    private func openGroupConversation(group: GroupSummary, eventId: String?) {
        if let host = store.hosts.first(where: { $0.hostId == group.hostId }),
           let url = host.webWorkspaceURL(groupId: group.groupId, eventId: eventId)
        {
            webTarget = WebWorkspaceTarget(hostId: host.hostId, url: url)
            selectedTab = .workspace
            return
        }
        selectedGroupChat = group
    }

    private func openNotificationTarget(_ target: NotificationRouteTarget) async {
        selectedTab = .needsYou
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            selectedRow = row
            return
        }
        await store.refreshAll()
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            selectedRow = row
        }
    }
}
