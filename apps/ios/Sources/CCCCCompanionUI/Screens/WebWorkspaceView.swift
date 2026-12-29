import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
import WebKit
#endif

/// 内嵌 Web 工作台的显式导航目标（仅当需要跳转到具体群聊/消息或一次性登录链接时生成新 `nonce`；
/// 纯切换已保活主机时不生成新目标，保证 0ms 显隐切换零重刷）。
public struct WebWorkspaceTarget: Equatable, Sendable {
    public let hostId: String
    public let url: URL
    public let nonce: UUID

    public init(hostId: String, url: URL, nonce: UUID = UUID()) {
        self.hostId = hostId
        self.url = url
        self.nonce = nonce
    }
}

/// 沉浸式 Web 工作台：
/// - 没有原生顶栏，完整呈现 Web 界面；
/// - 底层维护按 `hostId` 隔离的 `WKWebView` LRU 保活池（上限 4 台），多主机切换 0ms 秒开不重刷；
/// - 使用 `WKWebsiteDataStore.default()` 持久化登录 Cookie，一次登录长期免登；
/// - 工作台菜单在 iPhone 上长按底部「工作台」打开，在 iPad 上由可拖拽贴边的小按钮打开。
struct WebWorkspaceView: View {
    @Bindable var store: CompanionStore
    @Binding var activeHostId: String?
    @Binding var target: WebWorkspaceTarget?
    @Bindable var appearance: AppearanceCoordinator
    @Bindable var session: WebWorkspaceSession
    let switchNoticeText: String?
    let isInboxPresented: Bool
    /// 待处理已常驻左栏，没有底部胶囊，改由贴边小按钮打开工作台菜单。
    let isInboxDocked: Bool
    let isKeyboardVisible: Bool
    let onOpenInbox: () -> Void
    let onSwitchHost: (HostRecord) -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void
    let onOpenNativeFallbackChat: (GroupSummary) -> Void

    @Environment(\.openURL) private var openURL
    @State private var isLoading: Bool = false
    @State private var progress: Double = 0

    // 贴边小按钮的位置：默认靠右、位于 Web 输入框上方，支持拖拽并贴边吸附
    @State private var dockedRight: Bool = true
    @State private var verticalFraction: CGFloat = 0.72
    @State private var dragTranslation: CGSize = .zero

    private var webCapableHosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    private var activeHost: HostRecord? {
        if let activeHostId,
           let matched = webCapableHosts.first(where: { $0.hostId == activeHostId })
        {
            return matched
        }
        if let targetHostId = target?.hostId,
           let matched = webCapableHosts.first(where: { $0.hostId == targetHostId })
        {
            return matched
        }
        return webCapableHosts.first
    }

    private func isCovered(_ host: HostRecord) -> Bool {
        !session.paintedHostIds.contains(host.hostId) && session.loadErrorMessage == nil
    }

    private var fallbackGroupForCurrentHosts: GroupSummary? {
        store.chatGroups.first
    }

    public var body: some View {
        let _ = store.language
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                if let host = activeHost {
                    #if os(iOS)
                    CompanionWebWorkspacePoolView(
                        activeHost: host,
                        validHostIds: Set(webCapableHosts.map(\.hostId)),
                        isInboxPresented: isInboxPresented,
                        isInboxDocked: isInboxDocked,
                        isKeyboardVisible: isKeyboardVisible,
                        target: target,
                        overrideStyle: appearance.uiUserInterfaceStyle,
                        hostColorScheme: appearance.webHostColorScheme,
                        hostThemeMode: appearance.webHostThemeMode,
                        command: $session.navigationCommand,
                        canGoBack: $session.canGoBack,
                        isLoading: $isLoading,
                        progress: $progress,
                        currentURL: $session.activeURL,
                        loadErrorMessage: $session.loadErrorMessage,
                        onPaintedChange: { hostId, isPainted in
                            if isPainted {
                                session.paintedHostIds.insert(hostId)
                            } else {
                                session.paintedHostIds.remove(hostId)
                            }
                        },
                        onArchivedGroupsChange: store.updateArchivedGroups,
                        onWebThemeModeChange: { nextMode in
                            if appearance.mode != nextMode {
                                appearance.mode = nextMode
                            }
                        },
                        onExternalURL: { url in
                            openURL(url)
                        }
                    )
                    #else
                    CompanionEmptyStateView(
                        icon: "globe",
                        title: host.displayName
                    )
                    #endif

                    // 网页画出首屏前的占位：立即盖上，淡出揭开
                    ZStack {
                        if isCovered(host) {
                            WebWorkspaceCover(
                                host: host,
                                onOpenInbox: isInboxDocked ? nil : onOpenInbox,
                                onRetry: { session.navigationCommand = .reload(UUID()) }
                            )
                            .id(host.hostId)
                            .transition(.asymmetric(insertion: .identity, removal: .opacity))
                        }
                    }
                    .animation(.easeOut(duration: 0.18), value: isCovered(host))

                    // 顶部极细加载进度线（仅加载时出现，零固定占位高度）
                    if isLoading || isCovered(host) {
                        Rectangle()
                            .fill(CompanionTheme.accentCharcoal)
                            .frame(
                                width: max(28, proxy.size.width * max(0.08, min(progress, 1.0))),
                                height: 2
                            )
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .animation(.easeOut(duration: 0.18), value: progress)
                            .allowsHitTesting(false)
                    }

                    // 切换主机时的 1.2s 克制防误发轻提示（顶部安全区居中，不挡左右操作与底部输入栏）
                    if let switchNoticeText, !switchNoticeText.isEmpty {
                        hostSwitchToastView(text: switchNoticeText)
                            .padding(.top, 10)
                            .padding(.horizontal, CompanionTheme.Spacing.lg)
                            .transition(.move(edge: .top).combined(with: .opacity))
                            .allowsHitTesting(false)
                    }

                    if let errorText = session.loadErrorMessage {
                        loadFailureOverlay(message: errorText)
                    }

                    if isInboxDocked {
                        dockedMenuButton(containerSize: proxy.size)
                    }
                } else {
                    emptyWorkspaceState
                }
            }
            .animation(CompanionMotion.smooth, value: switchNoticeText)
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(CompanionTheme.webChrome.ignoresSafeArea())
        .onAppear {
            syncActiveHostIfNeeded()
        }
        .onChange(of: store.hosts.map(\.hostId)) { _, _ in
            syncActiveHostIfNeeded()
        }
        .onChange(of: target) { _, newTarget in
            if let newTarget {
                activeHostId = newTarget.hostId
                session.loadErrorMessage = nil
            }
        }
        .alert(L10n.t("web.login_link_title"), isPresented: $session.isShowingLoginLinkAlert) {
            TextField(L10n.t("web.login_link_placeholder"), text: $session.loginLinkInput)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                #endif
            Button(L10n.t("common.cancel"), role: .cancel) {
                session.loginLinkInput = ""
            }
            Button(L10n.t("web.login_link_open")) {
                openLoginLink()
            }
        } message: {
            Text(L10n.t("web.login_link_message"))
        }
    }

    // MARK: - Host Switch Toast

    private func hostSwitchToastView(text: String) -> some View {
        HStack(spacing: 6) {
            Circle()
                .fill(CompanionTheme.settledEmerald)
                .frame(width: 6, height: 6)
            Text(text)
                .font(.caption.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 7)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6)
        )
        .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
        .fixedSize(horizontal: true, vertical: true)
    }

    // MARK: - Docked Menu Button

    private func dockedMenuButton(containerSize: CGSize) -> some View {
        let size: CGFloat = 34
        let edgeInset: CGFloat = 12
        let minX = edgeInset + size / 2
        let maxX = max(minX, containerSize.width - edgeInset - size / 2)
        let minY: CGFloat = 72
        let maxY: CGFloat = max(minY + 40, containerSize.height - 156)
        let baseX = dockedRight ? maxX : minX
        let baseY = min(max(containerSize.height * verticalFraction, minY), maxY)

        return Menu {
            WebWorkspaceMenuItems(
                store: store,
                appearance: appearance,
                session: session,
                activeHostId: activeHost?.hostId,
                onSwitchHost: onSwitchHost,
                onOpenHosts: onOpenHosts,
                onOpenPairing: onOpenPairing
            )
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(CompanionTheme.inkSecondary)
                .frame(width: size, height: size)
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6)
                )
                .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
        }
        .accessibilityLabel(L10n.t("web.workspace_menu_a11y"))
        .position(
            x: min(max(baseX + dragTranslation.width, minX), maxX),
            y: min(max(baseY + dragTranslation.height, minY), maxY)
        )
        .highPriorityGesture(
            DragGesture(minimumDistance: 10)
                .onChanged { value in
                    dragTranslation = value.translation
                }
                .onEnded { value in
                    let finalX = baseX + value.predictedEndTranslation.width
                    let finalY = min(max(baseY + value.translation.height, minY), maxY)
                    withAnimation(.spring(response: 0.34, dampingFraction: 0.78)) {
                        dockedRight = finalX >= containerSize.width / 2
                        if containerSize.height > 0 {
                            verticalFraction = finalY / containerSize.height
                        }
                        dragTranslation = .zero
                    }
                }
        )
    }

    // MARK: - Empty & Error States

    private var emptyWorkspaceState: some View {
        VStack(spacing: CompanionTheme.Spacing.md) {
            Spacer()
            if store.hosts.isEmpty || store.hosts.allSatisfy(\.isDemo) {
                CompanionEmptyStateView(
                    icon: "globe",
                    title: L10n.t("web.empty_no_hosts"),
                    actionTitle: L10n.t("inbox.empty_pair_action"),
                    action: onOpenPairing
                )
            } else {
                CompanionEmptyStateView(
                    icon: "lock.shield",
                    title: L10n.t("web.empty_relay_only"),
                    actionTitle: fallbackGroupForCurrentHosts != nil
                        ? L10n.t("web.empty_relay_action")
                        : L10n.t("web.manage_hosts"),
                    action: {
                        if let group = fallbackGroupForCurrentHosts {
                            onOpenNativeFallbackChat(group)
                        } else {
                            onOpenHosts()
                        }
                    }
                )
            }
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func loadFailureOverlay(message: String) -> some View {
        VStack(spacing: CompanionTheme.Spacing.md) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 28, weight: .light))
                .foregroundStyle(CompanionTheme.inkTertiary)

            VStack(spacing: 6) {
                Text(L10n.t("web.load_failed_title"))
                    .font(.headline)
                    .foregroundStyle(CompanionTheme.inkPrimary)
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, CompanionTheme.Spacing.lg)
            }

            HStack(spacing: 10) {
                Button(L10n.t("web.load_failed_retry")) {
                    session.loadErrorMessage = nil
                    session.navigationCommand = .reload(UUID())
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkInverse)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .background(Capsule().fill(CompanionTheme.accentCharcoal))
                .buttonStyle(TactileButtonStyle())
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(CompanionTheme.canvas)
    }

    // MARK: - Actions

    private func syncActiveHostIfNeeded() {
        guard let first = webCapableHosts.first else {
            activeHostId = nil
            return
        }
        if let activeHostId, webCapableHosts.contains(where: { $0.hostId == activeHostId }) {
            return
        }
        activeHostId = first.hostId
    }

    private func openLoginLink() {
        let raw = session.loginLinkInput
        session.loginLinkInput = ""
        guard let matched = HostRecord.resolveWebLoginTarget(from: raw, among: webCapableHosts) else {
            store.showBanner(L10n.t("web.login_link_invalid"), tone: .warning)
            return
        }
        activeHostId = matched.host.hostId
        session.loadErrorMessage = nil
        target = WebWorkspaceTarget(hostId: matched.host.hostId, url: matched.url)
    }
}
