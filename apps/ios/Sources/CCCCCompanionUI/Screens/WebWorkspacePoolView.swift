import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
import WebKit
#endif

enum WebNavigationCommand: Equatable {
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

/// 多主机 `WKWebView` LRU 保活容器池（上限 4 台）：
/// - 每台已配对 Web 主机独占一个 `WKWebView`，切换时显隐直切，0ms 秒开不重刷；
/// - 池内全部实例同步最新外观模式（`overrideUserInterfaceStyle` + `(scheme, mode)` 脚本），杜绝切回旧主题闪烁；
/// - 淘汰、移除主机或收到 `didReceiveMemoryWarningNotification` 时彻底清理 KVO、delegate 与 `ccccTheme` 通道。
struct CompanionWebWorkspacePoolView: UIViewRepresentable {
    static let themeMessageHandlerName = "ccccTheme"
    static let maxCachedHosts = 4

    let activeHost: HostRecord
    let validHostIds: Set<String>
    let isInboxPresented: Bool
    let isInboxDocked: Bool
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
    let onArchivedGroupsChange: ([String], String) -> Void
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

    /// 待处理由原生页面呈现，始终隐藏网页里重复的「待你答复」入口；并排时再隐藏主机资源占用。
    private static func dockedLayoutJavaScript(isDocked: Bool) -> String {
        """
        (function(docked){
          var root = document.documentElement;
          if (!root) return;
          var id = 'cccc-host-docked-style';
          if (!document.getElementById(id)) {
            var style = document.createElement('style');
            style.id = id;
            style.textContent = ':is([data-sidebar-pending-inbox], div:has(> [data-sidebar-pending-inbox=""])), html[data-cccc-inbox-docked] [data-host-status] { display: none !important; }';
            root.appendChild(style);
          }
          root.toggleAttribute('data-cccc-inbox-docked', docked);
        })(\(isDocked));
        """
    }

    private static func hostSyncJavaScript(scheme: String?, mode: String, isDocked: Bool) -> String {
        themeSyncJavaScript(scheme: scheme, mode: mode) + "\n" + dockedLayoutJavaScript(isDocked: isDocked)
    }

    func makeUIView(context: Context) -> UIView {
        let container = UIView(frame: .zero)
        container.backgroundColor = .clear
        context.coordinator.bindContainer(container)
        context.coordinator.applyState(from: self)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.applyState(from: self)
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.teardownAll()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIScrollViewDelegate {
        private struct AppliedHostState: Equatable {
            let overrideStyle: UIUserInterfaceStyle
            let scheme: String?
            let mode: String
            let isDocked: Bool
        }

        private final class HostedWebInstance {
            let hostId: String
            var host: HostRecord
            let webView: WKWebView
            var observations: [NSKeyValueObservation] = []
            var lastLoadedNonce: UUID?
            var lastErrorMessage: String?

            init(host: HostRecord, webView: WKWebView) {
                self.hostId = host.hostId
                self.host = host
                self.webView = webView
            }
        }

        private var parent: CompanionWebWorkspacePoolView
        private weak var containerView: UIView?
        private var poolPolicy = WebWorkspacePoolPolicy(maxCapacity: CompanionWebWorkspacePoolView.maxCachedHosts)
        private var instances: [String: HostedWebInstance] = [:]
        private var currentActiveHostId: String?
        private var lastHandledCommand: WebNavigationCommand?
        private var lastAppliedHostState: AppliedHostState?
        private var memoryWarningObserver: (any NSObjectProtocol)?

        init(parent: CompanionWebWorkspacePoolView) {
            self.parent = parent
            super.init()
            memoryWarningObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.didReceiveMemoryWarningNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.handleMemoryWarning()
                }
            }
        }

        func bindContainer(_ container: UIView) {
            containerView = container
        }

        func applyState(from view: CompanionWebWorkspacePoolView) {
            // 同一页面写入 localStorage 不触发 storage 事件，打开收件箱或切走时读取最新偏好。
            let openingInbox = view.isInboxPresented && !parent.isInboxPresented
            parent = view
            if let currentActiveHostId,
               openingInbox || currentActiveHostId != view.activeHost.hostId,
               let previous = instances[currentActiveHostId] {
                syncArchivedGroups(from: previous)
            }

            // 1. 清理已移除或吊销的主机实例
            let prunedIds = poolPolicy.prune(validHostIds: view.validHostIds)
            for hostId in prunedIds {
                teardownInstance(for: hostId)
            }

            // 2. 获取或创建当前活跃主机的独立 WKWebView，并按 LRU 淘汰超限旧实例
            let activeHost = view.activeHost
            let evictedIds = poolPolicy.touch(activeHost.hostId)
            for hostId in evictedIds {
                teardownInstance(for: hostId)
            }

            let activeInstance = getOrCreateInstance(for: activeHost, view: view)
            activeInstance.host = activeHost

            let didSwitchHost = currentActiveHostId != activeHost.hostId
            currentActiveHostId = activeHost.hostId

            // 3. 显隐直切，保证多主机 0ms 秒开不重刷
            for (hostId, instance) in instances {
                instance.webView.isHidden = (hostId != activeHost.hostId)
            }

            // 4. 全池同步外观主题与并排状态，防止切回另一台主机时闪回旧黑夜/白天
            syncHostStateAcrossPoolIfNeeded(
                overrideStyle: view.overrideStyle,
                scheme: view.hostColorScheme,
                mode: view.hostThemeMode,
                isDocked: view.isInboxDocked
            )

            // 5. 若有针对当前主机的新显式导航目标（群聊深链或一次性登录链接），则加载之
            if let target = view.target, target.hostId == activeHost.hostId {
                loadIfNeeded(target: target, in: activeInstance)
            }

            // 6. 切换主机后同步该实例的当前状态快照给 SwiftUI（异步避免 updateUIView 内同步改状态）
            if didSwitchHost {
                publishSnapshot(of: activeInstance)
            }

            // 7. 处理针对当前活跃主机的导航指令（刷新 / 后退）
            if let command = view.command {
                handle(command: command, in: activeInstance)
            }
        }

        func teardownAll() {
            if let observer = memoryWarningObserver {
                NotificationCenter.default.removeObserver(observer)
                memoryWarningObserver = nil
            }
            let allIds = Array(instances.keys)
            for hostId in allIds {
                teardownInstance(for: hostId)
            }
            poolPolicy.evictInactive(keeping: nil)
            currentActiveHostId = nil
        }

        private func handleMemoryWarning() {
            let evicted = poolPolicy.evictInactive(keeping: currentActiveHostId)
            for hostId in evicted {
                teardownInstance(for: hostId)
            }
        }

        private func getOrCreateInstance(
            for host: HostRecord,
            view: CompanionWebWorkspacePoolView
        ) -> HostedWebInstance {
            if let existing = instances[host.hostId] {
                return existing
            }

            let config = WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            config.preferences.javaScriptCanOpenWindowsAutomatically = true

            // 首帧脚本加载前即注入宿主主题信号，杜绝按地区深色模式下先闪白再切黑
            let initialScript = WKUserScript(
                source: CompanionWebWorkspacePoolView.hostSyncJavaScript(
                    scheme: view.hostColorScheme,
                    mode: view.hostThemeMode,
                    isDocked: view.isInboxDocked
                ),
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            config.userContentController.addUserScript(initialScript)
            config.userContentController.add(
                WeakScriptMessageHandler(target: self),
                name: CompanionWebWorkspacePoolView.themeMessageHandlerName
            )

            let webView = WKWebView(frame: containerView?.bounds ?? .zero, configuration: config)
            webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            webView.navigationDelegate = self
            webView.uiDelegate = self
            webView.allowsBackForwardNavigationGestures = true
            webView.overrideUserInterfaceStyle = view.overrideStyle
            webView.isOpaque = false
            webView.backgroundColor = .clear
            webView.scrollView.backgroundColor = .clear
            webView.scrollView.contentInsetAdjustmentBehavior = .automatic
            webView.scrollView.delegate = self

            Self.disableBuiltInKeyboardAvoidance(for: webView)

            containerView?.addSubview(webView)

            let instance = HostedWebInstance(host: host, webView: webView)
            attachObservers(to: instance)
            instances[host.hostId] = instance

            if let target = view.target, target.hostId == host.hostId {
                instance.lastLoadedNonce = target.nonce
                webView.load(URLRequest(url: target.url))
            } else if let defaultURL = host.webWorkspaceURL() {
                webView.load(URLRequest(url: defaultURL))
            }

            return instance
        }

        /// `WKWebView` 默认会在键盘弹出时滚动整个页面，把网页顶部栏推出屏幕。
        /// 键盘占用的高度已由 `KeyboardOverlap` 让出，这里停掉它自己的处理。
        private static func disableBuiltInKeyboardAvoidance(for webView: WKWebView) {
            let names = [
                UIResponder.keyboardWillShowNotification,
                UIResponder.keyboardDidShowNotification,
                UIResponder.keyboardWillHideNotification,
                UIResponder.keyboardWillChangeFrameNotification,
                UIResponder.keyboardDidChangeFrameNotification,
            ]
            for name in names {
                NotificationCenter.default.removeObserver(webView, name: name, object: nil)
            }
        }

        /// 工作台整页不滚动，只有内部列表滚动。输入框聚焦时系统仍会推动整页，这里拉回原位；用户手动滚动不受影响。
        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard !scrollView.isTracking, !scrollView.isDecelerating,
                  scrollView.contentOffset.y > 0
            else { return }
            scrollView.contentOffset.y = 0
        }

        private func teardownInstance(for hostId: String) {
            guard let instance = instances.removeValue(forKey: hostId) else { return }
            instance.observations.removeAll()
            instance.webView.stopLoading()
            instance.webView.configuration.userContentController.removeScriptMessageHandler(
                forName: CompanionWebWorkspacePoolView.themeMessageHandlerName
            )
            instance.webView.navigationDelegate = nil
            instance.webView.uiDelegate = nil
            instance.webView.removeFromSuperview()
        }

        private func attachObservers(to instance: HostedWebInstance) {
            let hostId = instance.hostId
            let webView = instance.webView
            instance.observations = [
                webView.observe(\.estimatedProgress, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        guard let self, self.currentActiveHostId == hostId else { return }
                        self.parent.progress = view.estimatedProgress
                    }
                },
                webView.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        guard let self, self.currentActiveHostId == hostId else { return }
                        self.parent.isLoading = view.isLoading
                    }
                },
                webView.observe(\.canGoBack, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        guard let self, self.currentActiveHostId == hostId else { return }
                        self.parent.canGoBack = view.canGoBack
                    }
                },
                webView.observe(\.url, options: [.new]) { [weak self] view, _ in
                    Task { @MainActor [weak self] in
                        guard let self, self.currentActiveHostId == hostId else { return }
                        self.parent.currentURL = view.url
                    }
                },
            ]
        }

        private func publishSnapshot(of instance: HostedWebInstance) {
            let webView = instance.webView
            let canGoBack = webView.canGoBack
            let isLoading = webView.isLoading
            let progress = webView.estimatedProgress
            let currentURL = webView.url
            let errorMessage = instance.lastErrorMessage
            Task { @MainActor [weak self] in
                guard let self, self.currentActiveHostId == instance.hostId else { return }
                self.parent.canGoBack = canGoBack
                self.parent.isLoading = isLoading
                self.parent.progress = progress
                self.parent.currentURL = currentURL
                self.parent.loadErrorMessage = errorMessage
            }
        }

        private func syncHostStateAcrossPoolIfNeeded(
            overrideStyle: UIUserInterfaceStyle,
            scheme: String?,
            mode: String,
            isDocked: Bool
        ) {
            let next = AppliedHostState(overrideStyle: overrideStyle, scheme: scheme, mode: mode, isDocked: isDocked)
            if lastAppliedHostState == nil {
                lastAppliedHostState = next
                return
            }
            if lastAppliedHostState == next {
                return
            }
            lastAppliedHostState = next
            let scriptSource = CompanionWebWorkspacePoolView.hostSyncJavaScript(
                scheme: scheme,
                mode: mode,
                isDocked: isDocked
            )

            for instance in instances.values {
                let webView = instance.webView
                if webView.overrideUserInterfaceStyle != overrideStyle {
                    webView.overrideUserInterfaceStyle = overrideStyle
                }
                webView.configuration.userContentController.removeAllUserScripts()
                webView.configuration.userContentController.addUserScript(
                    WKUserScript(
                        source: scriptSource,
                        injectionTime: .atDocumentStart,
                        forMainFrameOnly: true
                    )
                )
                webView.evaluateJavaScript(scriptSource, completionHandler: nil)
            }
        }

        private func loadIfNeeded(target: WebWorkspaceTarget, in instance: HostedWebInstance) {
            guard instance.lastLoadedNonce != target.nonce else { return }
            instance.lastLoadedNonce = target.nonce
            instance.lastErrorMessage = nil
            if currentActiveHostId == instance.hostId, parent.loadErrorMessage != nil {
                Task { @MainActor [weak self] in
                    self?.parent.loadErrorMessage = nil
                }
            }
            instance.webView.load(URLRequest(url: target.url))
        }

        private func handle(command: WebNavigationCommand, in instance: HostedWebInstance) {
            guard lastHandledCommand != command else { return }
            lastHandledCommand = command
            let webView = instance.webView
            switch command {
            case .reload:
                instance.lastErrorMessage = nil
                if webView.isLoading {
                    webView.stopLoading()
                } else if webView.url != nil {
                    webView.reload()
                } else if let defaultURL = instance.host.webWorkspaceURL() {
                    webView.load(URLRequest(url: defaultURL))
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

        private func instance(for webView: WKWebView) -> HostedWebInstance? {
            instances.values.first { $0.webView === webView }
        }

        private func syncArchivedGroups(from instance: HostedWebInstance) {
            let webView = instance.webView
            guard let url = webView.url, instance.host.isSameOrigin(as: url) else { return }
            // 与 Web groupStoreCore.ts 共用归档列表。键被移除代表全部恢复，读取失败则保留上次快照。
            webView.evaluateJavaScript(
                "JSON.parse(localStorage.getItem('cccc-archived-group-ids') ?? '[]')",
                in: nil,
                in: .defaultClient
            ) { [weak self, weak instance] result in
                guard let self, let instance, self.instances[instance.hostId] === instance,
                      let url = instance.webView.url, instance.host.isSameOrigin(as: url),
                      case .success(let ids as [String]) = result else { return }
                self.parent.onArchivedGroupsChange(ids, instance.hostId)
            }
        }

        // MARK: - WKScriptMessageHandler

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == CompanionWebWorkspacePoolView.themeMessageHandlerName,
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

        // MARK: - WKNavigationDelegate & WKUIDelegate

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
            let ownerHost = instance(for: webView)?.host ?? parent.activeHost
            if navigationAction.navigationType == .linkActivated,
               !ownerHost.isSameOrigin(as: url)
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
            let ownerHost = instance(for: webView)?.host ?? parent.activeHost
            if ownerHost.isSameOrigin(as: url) {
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
            let ownerHost = instance(for: webView)?.host ?? parent.activeHost
            if let originURL = comps.url, ownerHost.isSameOrigin(as: originURL) {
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
            if let matched = instance(for: webView) {
                matched.lastErrorMessage = nil
                syncArchivedGroups(from: matched)
                if matched.hostId == currentActiveHostId {
                    parent.loadErrorMessage = nil
                }
            }
            webView.evaluateJavaScript(
                CompanionWebWorkspacePoolView.themeSyncJavaScript(
                    scheme: parent.hostColorScheme,
                    mode: parent.hostThemeMode
                ),
                completionHandler: nil
            )
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
            reportLoadError(error, for: webView)
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: any Error
        ) {
            reportLoadError(error, for: webView)
        }

        private func reportLoadError(_ error: any Error, for webView: WKWebView) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            let message = error.localizedDescription
            if let matched = instance(for: webView) {
                matched.lastErrorMessage = message
                if matched.hostId == currentActiveHostId {
                    parent.loadErrorMessage = message
                }
            } else {
                parent.loadErrorMessage = message
            }
        }
    }
}
#endif
