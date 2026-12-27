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

/// 沉浸式全屏 Web 工作台：
/// - 彻底去掉原生双顶栏与底部 TabBar，铺满安全区呈现完整 Web 界面；
/// - 底层维护按 `hostId` 隔离的 `WKWebView` LRU 保活池（上限 4 台），多主机切换 0ms 秒开不重刷；
/// - 使用 `WKWebsiteDataStore.default()` 持久化登录 Cookie，一次登录长期免登；
/// - 右侧边缘提供一颗极低调、可拖拽贴边的原生毛玻璃微胶囊：短按拉起跨主机原生「待处理」Sheet，
///   长按在一级菜单直接平铺多主机秒切（单主机自动隐藏）/ 刷新 / 粘贴登录链接 / 外观 / Safari / 主机管理。
public struct WebWorkspaceView: View {
    @Bindable var store: CompanionStore
    @Binding var activeHostId: String?
    @Binding var target: WebWorkspaceTarget?
    @Bindable var appearance: AppearanceCoordinator
    let switchNoticeText: String?
    let isInboxPresented: Bool
    /// 待处理已常驻左栏：悬浮胶囊只保留工作台菜单。
    let isInboxDocked: Bool
    let onSwitchHost: (HostRecord) -> Void
    let onOpenInbox: () -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void
    let onOpenNativeFallbackChat: (GroupSummary) -> Void

    @Environment(\.openURL) private var openURL
    @State private var activeURL: URL?
    @State private var canGoBack: Bool = false
    @State private var isLoading: Bool = false
    @State private var progress: Double = 0
    @State private var loadErrorMessage: String?
    @State private var navigationCommand: WebNavigationCommand?
    @State private var isShowingLoginLinkAlert: Bool = false
    @State private var loginLinkInput: String = ""

    // 悬浮微胶囊位置状态：默认靠右边缘、位于 Web 输入框上方安全留白处，支持拖拽并贴边吸附
    @State private var dockedRight: Bool = true
    @State private var verticalFraction: CGFloat = 0.72
    @State private var dragTranslation: CGSize = .zero

    public init(
        store: CompanionStore,
        activeHostId: Binding<String?> = .constant(nil),
        target: Binding<WebWorkspaceTarget?>,
        appearance: AppearanceCoordinator = AppearanceCoordinator(),
        switchNoticeText: String? = nil,
        isInboxPresented: Bool = false,
        isInboxDocked: Bool = false,
        onSwitchHost: @escaping (HostRecord) -> Void = { _ in },
        onOpenInbox: @escaping () -> Void = {},
        onOpenHosts: @escaping () -> Void,
        onOpenPairing: @escaping () -> Void,
        onOpenNativeFallbackChat: @escaping (GroupSummary) -> Void
    ) {
        self.store = store
        self._activeHostId = activeHostId
        self._target = target
        self.appearance = appearance
        self.switchNoticeText = switchNoticeText
        self.isInboxPresented = isInboxPresented
        self.isInboxDocked = isInboxDocked
        self.onSwitchHost = onSwitchHost
        self.onOpenInbox = onOpenInbox
        self.onOpenHosts = onOpenHosts
        self.onOpenPairing = onOpenPairing
        self.onOpenNativeFallbackChat = onOpenNativeFallbackChat
    }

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
                        target: target,
                        overrideStyle: appearance.uiUserInterfaceStyle,
                        hostColorScheme: appearance.webHostColorScheme,
                        hostThemeMode: appearance.webHostThemeMode,
                        command: $navigationCommand,
                        canGoBack: $canGoBack,
                        isLoading: $isLoading,
                        progress: $progress,
                        currentURL: $activeURL,
                        loadErrorMessage: $loadErrorMessage,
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

                    // 顶部极细加载进度线（仅加载时出现，零固定占位高度）
                    if isLoading {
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

                    if let errorText = loadErrorMessage {
                        loadFailureOverlay(message: errorText)
                    }

                    floatingNativePill(host: host, containerSize: proxy.size)
                } else {
                    emptyWorkspaceState
                }
            }
            .animation(CompanionMotion.smooth, value: switchNoticeText)
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(CompanionTheme.canvas.ignoresSafeArea())
        .onAppear {
            syncActiveHostIfNeeded()
        }
        .onChange(of: store.hosts.map(\.hostId)) { _, _ in
            syncActiveHostIfNeeded()
        }
        .onChange(of: target) { _, newTarget in
            if let newTarget {
                activeHostId = newTarget.hostId
                loadErrorMessage = nil
            }
        }
        .alert(L10n.t("web.login_link_title"), isPresented: $isShowingLoginLinkAlert) {
            TextField(L10n.t("web.login_link_placeholder"), text: $loginLinkInput)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                #endif
            Button(L10n.t("common.cancel"), role: .cancel) {
                loginLinkInput = ""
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

    // MARK: - Subtle Floating Native Control

    private func floatingNativePill(host: HostRecord, containerSize: CGSize) -> some View {
        let needsCount = isInboxDocked ? 0 : store.totalNeedsYouCount
        let pillWidth: CGFloat = needsCount > 0 ? (needsCount > 9 ? 54 : 46) : 34
        let pillHeight: CGFloat = needsCount > 0 ? 32 : 34
        let edgeInset: CGFloat = 12
        let minY: CGFloat = 72
        let maxY: CGFloat = max(minY + 40, containerSize.height - 156)

        let baseX: CGFloat = dockedRight
            ? max(edgeInset + pillWidth / 2, containerSize.width - edgeInset - pillWidth / 2)
            : edgeInset + pillWidth / 2
        let baseY: CGFloat = min(max(containerSize.height * verticalFraction, minY), maxY)
        let currentX = min(
            max(baseX + dragTranslation.width, edgeInset + pillWidth / 2),
            max(edgeInset + pillWidth / 2, containerSize.width - edgeInset - pillWidth / 2)
        )
        let currentY = min(max(baseY + dragTranslation.height, minY), maxY)

        return Group {
            if isInboxDocked {
                Menu {
                    workspaceMenu(host: host, needsCount: needsCount)
                } label: {
                    pillLabel(needsCount: needsCount, width: pillWidth, height: pillHeight)
                }
                .accessibilityLabel(L10n.t("web.workspace_menu_a11y"))
            } else {
                Button {
                    CompanionHaptics.selection()
                    onOpenInbox()
                } label: {
                    pillLabel(needsCount: needsCount, width: pillWidth, height: pillHeight)
                }
                .buttonStyle(TactileButtonStyle())
                .accessibilityLabel(L10n.t("web.floating_inbox_a11y"))
                .contextMenu {
                    workspaceMenu(host: host, needsCount: needsCount)
                }
            }
        }
        .position(x: currentX, y: currentY)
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

    private func pillLabel(needsCount: Int, width: CGFloat, height: CGFloat) -> some View {
        Group {
            if needsCount > 0 {
                HStack(spacing: 5) {
                    Circle()
                        .fill(CompanionTheme.errorCrimson)
                        .frame(width: 6, height: 6)
                    Text(needsCount > 99 ? "99+" : "\(needsCount)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(CompanionTheme.inkPrimary)
                }
                .padding(.horizontal, 11)
                .frame(height: height)
            } else {
                Image(systemName: isInboxDocked ? "ellipsis" : "tray.full")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(CompanionTheme.inkSecondary)
                    .frame(width: width, height: height)
            }
        }
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6)
        )
        .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
    }

    @ViewBuilder
    private func workspaceMenu(host: HostRecord, needsCount: Int) -> some View {
        if !isInboxDocked {
            Button {
                onOpenInbox()
            } label: {
                let title = needsCount > 0
                    ? L10n.f("web.open_inbox_count", needsCount)
                    : L10n.t("web.open_inbox")
                Label(title, systemImage: "tray.full")
            }
        }
        // 仅多台 Web 主机时在一级菜单直接平铺秒切，单主机完全隐藏
        if webCapableHosts.count >= 2 {
            Section(L10n.t("web.switch_workspace_section")) {
                ForEach(webCapableHosts) { candidate in
                    let hostPending = store.needsYouCount(forHostId: candidate.hostId)
                    let labelText = hostPending > 0
                        ? "\(candidate.displayName) (\(hostPending))"
                        : candidate.displayName
                    Button {
                        onSwitchHost(candidate)
                    } label: {
                        if candidate.hostId == host.hostId {
                            Label(labelText, systemImage: "checkmark")
                        } else {
                            Label(labelText, systemImage: "server.rack")
                        }
                    }
                }
            }
        }
        Menu {
            ForEach(CompanionAppearanceMode.allCases) { option in
                Button {
                    appearance.mode = option
                } label: {
                    if appearance.mode == option {
                        Label(option.displayName, systemImage: "checkmark")
                    } else {
                        Label(option.displayName, systemImage: option.systemImage)
                    }
                }
            }
        } label: {
            Label(L10n.t("appearance.title"), systemImage: appearance.mode.systemImage)
        }
        Divider()
        if canGoBack {
            Button {
                navigationCommand = .goBack(UUID())
            } label: {
                Label(L10n.t("web.back_a11y"), systemImage: "chevron.backward")
            }
        }
        Button {
            loadErrorMessage = nil
            navigationCommand = .reload(UUID())
        } label: {
            Label(L10n.t("web.reload_a11y"), systemImage: "arrow.clockwise")
        }
        Button {
            #if os(iOS)
            if let paste = UIPasteboard.general.string,
               HostRecord.resolveWebLoginTarget(from: paste, among: webCapableHosts) != nil
            {
                loginLinkInput = paste
            } else {
                loginLinkInput = ""
            }
            #endif
            isShowingLoginLinkAlert = true
        } label: {
            Label(L10n.t("web.paste_login_link"), systemImage: "key.horizontal")
        }
        if let url = activeURL ?? host.webWorkspaceURL() {
            Button {
                openURL(url)
            } label: {
                Label(L10n.t("web.open_in_safari"), systemImage: "safari")
            }
        }
        Divider()
        Button(action: onOpenHosts) {
            Label(L10n.t("web.manage_hosts"), systemImage: "gearshape")
        }
        Button(action: onOpenPairing) {
            Label(L10n.t("web.pair_host"), systemImage: "qrcode.viewfinder")
        }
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
                    loadErrorMessage = nil
                    navigationCommand = .reload(UUID())
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkInverse)
                .padding(.horizontal, 16)
                .padding(.vertical, 9)
                .background(Capsule().fill(CompanionTheme.accentCharcoal))
                .buttonStyle(TactileButtonStyle())

                if !isInboxDocked {
                    Button(L10n.t("web.open_inbox")) {
                        onOpenInbox()
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(CompanionTheme.inkPrimary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Capsule().fill(CompanionTheme.secondarySurface))
                    .buttonStyle(TactileButtonStyle())
                }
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
        let raw = loginLinkInput
        loginLinkInput = ""
        guard let matched = HostRecord.resolveWebLoginTarget(from: raw, among: webCapableHosts) else {
            store.showBanner(L10n.t("web.login_link_invalid"), tone: .warning)
            return
        }
        activeHostId = matched.host.hostId
        loadErrorMessage = nil
        target = WebWorkspaceTarget(hostId: matched.host.hostId, url: matched.url)
    }
}
