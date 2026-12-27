import CCCCCompanionCore
import SwiftUI

/// iOS 伴侣客户端根视图：
/// - 当存在可直连的 Web 主机时，全屏纯净呈现完整 Web 工作台（无底部 TabBar、无双层顶栏）；
/// - 跨主机待处理、主机管理、扫码配对通过边缘可拖拽微胶囊按需拉起原生 Sheet；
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
    @State private var isShowingInbox = false
    @State private var selectedRow: InboxRowModel?
    @State private var selectedGroupChat: GroupSummary?
    @State private var isShowingHosts = false
    @State private var pairingSession: PairingSheetSession?

    @Environment(\.scenePhase) private var scenePhase

    public init(store: CompanionStore, pushManager: WakePushManager) {
        self.store = store
        self.pushManager = pushManager
    }

    private var hasWebCapableHost: Bool {
        store.hosts.contains(where: \.supportsWebWorkspace)
    }

    private var isPresentingSheet: Bool {
        isShowingInbox || selectedRow != nil || selectedGroupChat != nil || isShowingHosts || pairingSession != nil
    }

    public var body: some View {
        let _ = store.language
        ZStack(alignment: .bottom) {
            if hasWebCapableHost {
                WebWorkspaceView(
                    store: store,
                    activeHostId: $activeWebHostId,
                    target: $webTarget,
                    appearance: appearance,
                    switchNoticeText: hostSwitchNotice,
                    isInboxPresented: isShowingInbox,
                    onSwitchHost: { host in
                        switchWebHost(to: host, explicitURL: nil)
                    },
                    onOpenInbox: {
                        isShowingInbox = true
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
            } else {
                NavigationStack {
                    NeedsYouInboxView(
                        store: store,
                        updateChecker: updateChecker,
                        activeWebHostId: activeWebHostId,
                        onSwitchWebHost: { host in
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(160))
                                switchWebHost(to: host, explicitURL: nil)
                            }
                        },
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
            }

            if let banner = store.banner, !isPresentingSheet {
                FeedbackBannerView(banner: banner, onDismiss: { store.dismissBanner() })
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.bottom, CompanionTheme.Spacing.lg)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if biometric.isLockEnabled && !biometric.isUnlocked {
                BiometricLockOverlay(biometric: biometric)
            }
        }
        .animation(CompanionMotion.smooth, value: store.banner?.id)
        .animation(CompanionMotion.smooth, value: biometric.isUnlocked)
        .preferredColorScheme(appearance.resolvedColorScheme)
        .environment(\.locale, store.resolvedLocale)
        .sheet(isPresented: $isShowingInbox) {
            NavigationStack {
                ZStack(alignment: .bottom) {
                    NeedsYouInboxView(
                        store: store,
                        updateChecker: updateChecker,
                        activeWebHostId: activeWebHostId,
                        onSwitchWebHost: { host in
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(160))
                                switchWebHost(to: host, explicitURL: nil)
                            }
                        },
                        onSelectRow: { row in
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(220))
                                selectedRow = row
                            }
                        },
                        onSelectGroup: { group in
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(220))
                                openGroupConversation(group: group, eventId: nil)
                            }
                        },
                        onOpenHosts: {
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(220))
                                isShowingHosts = true
                            }
                        },
                        onOpenPairing: {
                            isShowingInbox = false
                            Task { @MainActor in
                                try? await Task.sleep(for: .milliseconds(220))
                                pairingSession = PairingSheetSession(initialPayload: nil)
                            }
                        }
                    )

                    if let banner = store.banner {
                        FeedbackBannerView(banner: banner, onDismiss: { store.dismissBanner() })
                            .padding(.horizontal, CompanionTheme.Spacing.md)
                            .padding(.bottom, CompanionTheme.Spacing.lg)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(CompanionMotion.smooth, value: store.banner?.id)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L10n.t("common.close")) {
                            isShowingInbox = false
                        }
                    }
                }
            }
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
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
            .preferredColorScheme(appearance.resolvedColorScheme)
            .environment(\.locale, store.resolvedLocale)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $selectedGroupChat) { group in
            GroupChatSheet(group: group, store: store)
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
        .onOpenURL { url in
            guard let link = CompanionDeepLink.parse(url) else { return }
            switch link {
            case .pair(let rawURL):
                isShowingInbox = false
                isShowingHosts = false
                selectedRow = nil
                pairingSession = PairingSheetSession(initialPayload: rawURL)
            case .item(let hostId, let groupId, let itemId):
                isShowingInbox = false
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
                if hasWebCapableHost {
                    isShowingInbox = true
                }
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

    private func openGroupConversation(group: GroupSummary, eventId: String?) {
        if let host = store.hosts.first(where: { $0.hostId == group.hostId }),
           let url = host.webWorkspaceURL(groupId: group.groupId, eventId: eventId)
        {
            switchWebHost(to: host, explicitURL: url)
            return
        }
        selectedGroupChat = group
    }

    private func switchWebHost(to host: HostRecord, explicitURL: URL?) {
        guard host.supportsWebWorkspace else { return }
        let webHosts = store.hosts.filter(\.supportsWebWorkspace)
        let previousId = activeWebHostId ?? webHosts.first?.hostId
        let didChangeHost = previousId != host.hostId
        activeWebHostId = host.hostId

        if let explicitURL {
            webTarget = WebWorkspaceTarget(hostId: host.hostId, url: explicitURL)
        }

        if didChangeHost && webHosts.count >= 2 {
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
            selectedRow = row
            return
        }
        await store.refreshAll()
        if let row = store.resolveRow(hostId: target.hostId, groupId: target.groupId, itemId: target.itemId) {
            selectedRow = row
        }
    }
}
