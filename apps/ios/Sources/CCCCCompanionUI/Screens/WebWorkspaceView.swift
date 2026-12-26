import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
import WebKit
#endif

/// 内嵌 Web 工作台的显式导航目标（切换 Tab 时保持 `nonce` 不变，保证 WKWebView 保活零重刷）。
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

/// 内嵌完整 Web 工作台视图：
/// - 使用 `WKWebsiteDataStore.default()` 持久化登录 Cookie，首次登录后长期免登；
/// - 切 Tab 保持 WebView 存活不重刷，支持从原生待办/群列表直达 `/ui/?group=<gid>&event=<eid>&tab=chat`；
/// - 同源页面留在 WebView 内，第三方外链与 `target="_blank"` 自动交系统 Safari 打开；
/// - 对纯中继/示例主机呈现克制引导，并允许一键打开原生轻量群聊兜底。
public struct WebWorkspaceView: View {
    @Bindable var store: CompanionStore
    @Binding var target: WebWorkspaceTarget?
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

    public init(
        store: CompanionStore,
        target: Binding<WebWorkspaceTarget?>,
        onOpenHosts: @escaping () -> Void,
        onOpenPairing: @escaping () -> Void,
        onOpenNativeFallbackChat: @escaping (GroupSummary) -> Void
    ) {
        self.store = store
        self._target = target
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
        VStack(spacing: 0) {
            if let host = activeHost {
                topChromeBar(for: host)

                ZStack {
                    #if os(iOS)
                    CompanionWKWebView(
                        host: host,
                        target: target,
                        command: $navigationCommand,
                        canGoBack: $canGoBack,
                        isLoading: $isLoading,
                        progress: $progress,
                        currentURL: $activeURL,
                        loadErrorMessage: $loadErrorMessage,
                        onExternalURL: { url in
                            openURL(url)
                        }
                    )
                    .ignoresSafeArea(.container, edges: [])
                    #else
                    CompanionEmptyStateView(
                        icon: "globe",
                        title: host.displayName
                    )
                    #endif

                    if let errorText = loadErrorMessage {
                        loadFailureOverlay(message: errorText)
                    }
                }
            } else {
                emptyWorkspaceState
            }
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

    // MARK: - Compact Native Top Chrome

    private func topChromeBar(for host: HostRecord) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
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
                        HStack(spacing: 6) {
                            HostStatusDot(state: store.hostStates[host.hostId] ?? .online)
                            Text(host.displayName)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(CompanionTheme.inkPrimary)
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(CompanionTheme.inkTertiary)
                        }
                        .padding(.vertical, 4)
                        .contentShape(Rectangle())
                    }
                    .accessibilityLabel(L10n.t("web.switch_host_a11y"))
                } else {
                    HStack(spacing: 6) {
                        HostStatusDot(state: store.hostStates[host.hostId] ?? .online)
                        Text(host.displayName)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(CompanionTheme.inkPrimary)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 8)

                if canGoBack {
                    Button {
                        CompanionHaptics.selection()
                        navigationCommand = .goBack(UUID())
                    } label: {
                        Image(systemName: "chevron.backward")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(CompanionTheme.inkPrimary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.t("web.back_a11y"))
                }

                Button {
                    CompanionHaptics.selection()
                    loadErrorMessage = nil
                    navigationCommand = .reload(UUID())
                } label: {
                    Image(systemName: isLoading ? "xmark" : "arrow.clockwise")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.t("web.reload_a11y"))

                Menu {
                    if let url = activeURL ?? host.webWorkspaceURL() {
                        Button {
                            openURL(url)
                        } label: {
                            Label(L10n.t("web.open_in_safari"), systemImage: "safari")
                        }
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

                    Button(action: onOpenHosts) {
                        Label(L10n.t("web.manage_hosts"), systemImage: "server.rack")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(L10n.t("web.more_a11y"))
            }
            .padding(.horizontal, CompanionTheme.Spacing.md)
            .frame(height: 40)
            .background(CompanionTheme.canvas)

            ZStack(alignment: .leading) {
                Rectangle()
                    .fill(CompanionTheme.hairline)
                    .frame(height: 0.5)

                if isLoading {
                    GeometryReader { proxy in
                        Rectangle()
                            .fill(CompanionTheme.accentCharcoal)
                            .frame(
                                width: max(24, proxy.size.width * max(0.08, min(progress, 1.0))),
                                height: 2
                            )
                            .animation(.easeOut(duration: 0.18), value: progress)
                    }
                    .frame(height: 2)
                }
            }
            .frame(height: isLoading ? 2 : 0.5)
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

                if let group = fallbackGroupForCurrentHosts {
                    Button(L10n.t("web.empty_relay_action")) {
                        onOpenNativeFallbackChat(group)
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
private struct CompanionWKWebView: UIViewRepresentable {
    let host: HostRecord
    let target: WebWorkspaceTarget?
    @Binding var command: WebNavigationCommand?
    @Binding var canGoBack: Bool
    @Binding var isLoading: Bool
    @Binding var progress: Double
    @Binding var currentURL: URL?
    @Binding var loadErrorMessage: String?
    let onExternalURL: (URL) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic

        context.coordinator.attach(to: webView)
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
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: CompanionWKWebView
        private var lastLoadedNonce: UUID?
        private var lastHandledCommand: WebNavigationCommand?
        private var observations: [NSKeyValueObservation] = []

        init(parent: CompanionWKWebView) {
            self.parent = parent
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

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.loadErrorMessage = nil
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
