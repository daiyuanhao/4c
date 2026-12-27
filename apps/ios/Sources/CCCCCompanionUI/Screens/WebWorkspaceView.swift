import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
import WebKit
#endif

/// 内嵌 Web 工作台的显式导航目标（保持 `nonce` 不变时不会触发重刷）。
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
/// - 使用 `WKWebsiteDataStore.default()` 持久化登录 Cookie，一次登录长期免登；
/// - 右侧边缘提供一颗极低调、可拖拽贴边的原生毛玻璃微胶囊：短按拉起跨主机原生「待处理」Sheet，
///   长按秒出主机切换 / 刷新 / 粘贴一次性 Web 登录链接 / Safari 打开 / 主机管理与扫码配对；
/// - 同源留在 WebView 内，外链与 `target="_blank"` 自动交系统 Safari。
public struct WebWorkspaceView: View {
    @Bindable var store: CompanionStore
    @Binding var target: WebWorkspaceTarget?
    @Bindable var appearance: AppearanceCoordinator
    let onOpenInbox: () -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void
    let onOpenNativeFallbackChat: (GroupSummary) -> Void

    @Environment(\.openURL) private var openURL
    @State private var selectedHostId: String?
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
        target: Binding<WebWorkspaceTarget?>,
        appearance: AppearanceCoordinator = AppearanceCoordinator(),
        onOpenInbox: @escaping () -> Void = {},
        onOpenHosts: @escaping () -> Void,
        onOpenPairing: @escaping () -> Void,
        onOpenNativeFallbackChat: @escaping (GroupSummary) -> Void
    ) {
        self.store = store
        self._target = target
        self.appearance = appearance
        self.onOpenInbox = onOpenInbox
        self.onOpenHosts = onOpenHosts
        self.onOpenPairing = onOpenPairing
        self.onOpenNativeFallbackChat = onOpenNativeFallbackChat
    }

    private var webCapableHosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    private var activeHost: HostRecord? {
        if let selectedHostId, let matched = webCapableHosts.first(where: { $0.hostId == selectedHostId }) {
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
                    CompanionWKWebView(
                        host: host,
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

                    if let errorText = loadErrorMessage {
                        loadFailureOverlay(message: errorText)
                    }

                    floatingNativePill(host: host, containerSize: proxy.size)
                } else {
                    emptyWorkspaceState
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .background(CompanionTheme.canvas.ignoresSafeArea())
        .onAppear {
            syncDefaultTargetIfNeeded()
        }
        .onChange(of: store.hosts.map(\.hostId)) { _, _ in
            syncDefaultTargetIfNeeded()
        }
        .onChange(of: target) { _, newTarget in
            if let newTarget {
                selectedHostId = newTarget.hostId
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

    // MARK: - Subtle Floating Native Control

    private func floatingNativePill(host: HostRecord, containerSize: CGSize) -> some View {
        let needsCount = store.totalNeedsYouCount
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

        return Button {
            CompanionHaptics.selection()
            onOpenInbox()
        } label: {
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
                    .frame(height: pillHeight)
                } else {
                    Image(systemName: "tray.full")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .frame(width: pillWidth, height: pillHeight)
                }
            }
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6)
            )
            .shadow(color: .black.opacity(0.14), radius: 10, y: 3)
        }
        .buttonStyle(TactileButtonStyle())
        .accessibilityLabel(L10n.t("web.floating_inbox_a11y"))
        .contextMenu {
            Button {
                onOpenInbox()
            } label: {
                let title = needsCount > 0
                    ? L10n.f("web.open_inbox_count", needsCount)
                    : L10n.t("web.open_inbox")
                Label(title, systemImage: "tray.full")
            }

            if webCapableHosts.count > 1 {
                Menu {
                    ForEach(webCapableHosts) { candidate in
                        Button {
                            switchHost(to: candidate)
                        } label: {
                            if candidate.hostId == host.hostId {
                                Label(candidate.displayName, systemImage: "checkmark")
                            } else {
                                Text(candidate.displayName)
                            }
                        }
                    }
                } label: {
                    Label(host.displayName, systemImage: "server.rack")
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
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(CompanionTheme.canvas)
    }

    // MARK: - Actions

    private func syncDefaultTargetIfNeeded() {
        guard let host = activeHost else { return }
        if selectedHostId == nil {
            selectedHostId = host.hostId
        }
        if target == nil, let url = host.webWorkspaceURL() {
            target = WebWorkspaceTarget(hostId: host.hostId, url: url)
        }
    }

    private func switchHost(to host: HostRecord) {
        selectedHostId = host.hostId
        loadErrorMessage = nil
        if let url = host.webWorkspaceURL() {
            target = WebWorkspaceTarget(hostId: host.hostId, url: url)
        }
    }

    private func openLoginLink() {
        let raw = loginLinkInput
        loginLinkInput = ""
        guard let matched = HostRecord.resolveWebLoginTarget(from: raw, among: webCapableHosts) else {
            store.showBanner(L10n.t("web.login_link_invalid"), tone: .warning)
            return
        }
        selectedHostId = matched.host.hostId
        loadErrorMessage = nil
        target = WebWorkspaceTarget(hostId: matched.host.hostId, url: matched.url)
    }
}

private enum WebNavigationCommand: Equatable {
    case reload(UUID)
    case goBack(UUID)
}

#if os(iOS)
/// 弱引用脚本消息转发器，避免 `WKUserContentController` 强持有 `Coordinator` 导致 `WKWebView` 内存泄漏。
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: (any WKScriptMessageHandler)?

    init(target: any WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

private struct CompanionWKWebView: UIViewRepresentable {
    static let themeMessageHandlerName = "ccccTheme"

    let host: HostRecord
    let target: WebWorkspaceTarget?
    let overrideStyle: UIUserInterfaceStyle
    let hostColorScheme: String?
    let hostThemeMode: String
    @Binding var command: WebNavigationCommand?
    @Binding var canGoBack: Bool
    @Binding var isLoading: Bool
    @Binding var progress: Double
    @Binding var currentURL: URL?
    @Binding var loadErrorMessage: String?
    let onWebThemeModeChange: (CompanionAppearanceMode) -> Void
    let onExternalURL: (URL) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    private static func themeSyncJavaScript(scheme: String?, mode: String) -> String {
        let schemeLiteral: String
        switch scheme {
        case "dark": schemeLiteral = "\"dark\""
        case "light": schemeLiteral = "\"light\""
        default: schemeLiteral = "null"
        }
        let modeLiteral: String
        switch mode {
        case "light": modeLiteral = "\"light\""
        case "dark": modeLiteral = "\"dark\""
        case "system": modeLiteral = "\"system\""
        default: modeLiteral = "\"solar\""
        }
        return """
        (function(s, m){
          window.__ccccHostColorScheme = s;
          window.__ccccHostThemeMode = m;
          try {
            window.dispatchEvent(new CustomEvent('cccc:host-theme-change', { detail: { scheme: s, mode: m } }));
          } catch (e) {}
        })(\(schemeLiteral), \(modeLiteral));
        """
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        // 首帧脚本加载前即注入宿主主题信号，杜绝按地区深色模式下先闪白再切黑
        let initialThemeScript = WKUserScript(
            source: Self.themeSyncJavaScript(scheme: hostColorScheme, mode: hostThemeMode),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(initialThemeScript)
        config.userContentController.add(
            WeakScriptMessageHandler(target: context.coordinator),
            name: Self.themeMessageHandlerName
        )

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.overrideUserInterfaceStyle = overrideStyle
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic

        context.coordinator.attach(to: webView)
        context.coordinator.recordAppliedHostTheme(scheme: hostColorScheme, mode: hostThemeMode)
        if let target {
            context.coordinator.loadIfNeeded(target: target, in: webView)
        } else if let defaultURL = host.webWorkspaceURL() {
            context.coordinator.loadIfNeeded(
                target: WebWorkspaceTarget(hostId: host.hostId, url: defaultURL),
                in: webView
            )
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        if webView.overrideUserInterfaceStyle != overrideStyle {
            webView.overrideUserInterfaceStyle = overrideStyle
        }
        context.coordinator.syncHostThemeIfNeeded(scheme: hostColorScheme, mode: hostThemeMode, in: webView)
        if let target {
            context.coordinator.loadIfNeeded(target: target, in: webView)
        }
        if let command {
            context.coordinator.handle(command: command, in: webView)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.detach(from: webView)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        private struct AppliedThemeState: Equatable {
            let scheme: String?
            let mode: String
        }

        var parent: CompanionWKWebView
        private var lastLoadedNonce: UUID?
        private var lastHandledCommand: WebNavigationCommand?
        private var lastAppliedHostTheme: AppliedThemeState?
        private var observations: [NSKeyValueObservation] = []

        init(parent: CompanionWKWebView) {
            self.parent = parent
        }

        func recordAppliedHostTheme(scheme: String?, mode: String) {
            lastAppliedHostTheme = AppliedThemeState(scheme: scheme, mode: mode)
        }

        func syncHostThemeIfNeeded(scheme: String?, mode: String, in webView: WKWebView) {
            let next = AppliedThemeState(scheme: scheme, mode: mode)
            if lastAppliedHostTheme == next {
                return
            }
            lastAppliedHostTheme = next
            let script = CompanionWKWebView.themeSyncJavaScript(scheme: scheme, mode: mode)
            webView.configuration.userContentController.removeAllUserScripts()
            webView.configuration.userContentController.addUserScript(
                WKUserScript(
                    source: script,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                )
            )
            webView.evaluateJavaScript(script, completionHandler: nil)
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == CompanionWKWebView.themeMessageHandlerName,
                  message.frameInfo.isMainFrame
            else {
                return
            }
            let rawMode: String?
            if let dict = message.body as? [String: Any] {
                rawMode = dict["mode"] as? String
            } else if let str = message.body as? String {
                rawMode = str
            } else {
                rawMode = nil
            }
            guard let rawMode,
                  let nextMode = CompanionAppearanceMode(webThemeMode: rawMode)
            else {
                return
            }
            parent.onWebThemeModeChange(nextMode)
        }

        func attach(to webView: WKWebView) {
            observations = [
                webView.observe(\.estimatedProgress, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        self?.parent.progress = view.estimatedProgress
                    }
                },
                webView.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        self?.parent.isLoading = view.isLoading
                    }
                },
                webView.observe(\.canGoBack, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        self?.parent.canGoBack = view.canGoBack
                    }
                },
                webView.observe(\.url, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        self?.parent.currentURL = view.url
                    }
                },
            ]
        }

        func detach(from webView: WKWebView) {
            observations.removeAll()
            webView.configuration.userContentController.removeScriptMessageHandler(
                forName: CompanionWKWebView.themeMessageHandlerName
            )
            webView.navigationDelegate = nil
            webView.uiDelegate = nil
        }

        func loadIfNeeded(target: WebWorkspaceTarget, in webView: WKWebView) {
            guard lastLoadedNonce != target.nonce else { return }
            lastLoadedNonce = target.nonce
            if parent.loadErrorMessage != nil {
                Task { @MainActor [weak self] in
                    self?.parent.loadErrorMessage = nil
                }
            }
            webView.load(URLRequest(url: target.url))
        }

        func handle(command: WebNavigationCommand, in webView: WKWebView) {
            guard lastHandledCommand != command else { return }
            lastHandledCommand = command
            switch command {
            case .reload:
                if webView.isLoading {
                    webView.stopLoading()
                } else if webView.url != nil {
                    webView.reload()
                } else if let target = parent.target {
                    webView.load(URLRequest(url: target.url))
                }
            case .goBack:
                if webView.canGoBack {
                    webView.goBack()
                }
            }
            Task { @MainActor [weak self] in
                self?.parent.command = nil
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "about" || scheme == "blob" || scheme == "data" {
                decisionHandler(.allow)
                return
            }
            if scheme != "http" && scheme != "https" {
                parent.onExternalURL(url)
                decisionHandler(.cancel)
                return
            }
            if navigationAction.navigationType == .linkActivated,
               !parent.host.isSameOrigin(as: url)
            {
                parent.onExternalURL(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            guard let url = navigationAction.request.url else { return nil }
            if parent.host.isSameOrigin(as: url) {
                webView.load(navigationAction.request)
            } else {
                parent.onExternalURL(url)
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
        ) {
            var comps = URLComponents()
            comps.scheme = origin.protocol
            comps.host = origin.host
            if origin.port != 0 {
                comps.port = origin.port
            }
            if let originURL = comps.url, parent.host.isSameOrigin(as: originURL) {
                decisionHandler(.prompt)
            } else {
                decisionHandler(.deny)
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping @MainActor () -> Void
        ) {
            guard let presenter = Self.topViewController(from: webView) else {
                completionHandler()
                return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L10n.t("common.done"), style: .default) { _ in
                completionHandler()
            })
            presenter.present(alert, animated: true)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping @MainActor (Bool) -> Void
        ) {
            guard let presenter = Self.topViewController(from: webView) else {
                completionHandler(false)
                return
            }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L10n.t("common.cancel"), style: .cancel) { _ in
                completionHandler(false)
            })
            alert.addAction(UIAlertAction(title: L10n.t("common.done"), style: .default) { _ in
                completionHandler(true)
            })
            presenter.present(alert, animated: true)
        }

        private static func topViewController(from view: UIView) -> UIViewController? {
            var responder: UIResponder? = view
            while let next = responder?.next {
                if let vc = next as? UIViewController {
                    var top = vc
                    while let presented = top.presentedViewController {
                        top = presented
                    }
                    return top
                }
                responder = next
            }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.loadErrorMessage = nil
            webView.evaluateJavaScript(
                CompanionWKWebView.themeSyncJavaScript(
                    scheme: parent.hostColorScheme,
                    mode: parent.hostThemeMode
                ),
                completionHandler: nil
            )
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            reportLoadError(error)
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: any Error
        ) {
            reportLoadError(error)
        }

        private func reportLoadError(_ error: any Error) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            parent.loadErrorMessage = error.localizedDescription
        }
    }
}
#endif
