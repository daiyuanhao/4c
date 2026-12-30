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
/// - 网页画出首屏后通过 `ccccWorkspaceReady` 通知揭开占位；进程被系统回收时重新盖上并自动重载；
/// - 离开页面时存一张画面，供下次打开先铺上；
/// - 淘汰、移除主机或收到 `didReceiveMemoryWarningNotification` 时彻底清理 KVO、delegate 与脚本消息通道。
struct CompanionWebWorkspacePoolView: UIViewRepresentable {
    static let themeMessageHandlerName = "ccccTheme"
    static let readyMessageHandlerName = "ccccWorkspaceReady"
    static let maxCachedHosts = 4

    let activeHost: HostRecord
    let validHostIds: Set<String>
    let isInboxPresented: Bool
    let isInboxDocked: Bool
    private var workspaceVisible: Bool { isInboxDocked || !isInboxPresented }
    let isKeyboardVisible: Bool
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
    let onPaintedChange: (String, Bool) -> Void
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
            var paint = WebWorkspacePaintGate()
            /// 进程在后台或未显示时被回收，等再次显示时重载。
            var needsReload = false
            /// 正在存画面，隐藏后会截到空白，存完再隐藏。
            var isCapturing = false
            var pageVisible: Bool?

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
        private var observers: [any NSObjectProtocol] = []

        init(parent: CompanionWebWorkspacePoolView) {
            self.parent = parent
            super.init()
            observe(UIApplication.didReceiveMemoryWarningNotification) { $0.handleMemoryWarning() }
            // 进入后台后网页已停止绘制，截到的是空画面，所以在离开前台时就存
            observe(UIApplication.willResignActiveNotification) { coordinator in
                // 待处理盖住网页时，打开它的那一刻已经存过
                guard !coordinator.parent.isInboxPresented || coordinator.parent.isInboxDocked else { return }
                coordinator.captureActiveSnapshot()
            }
            observe(UIApplication.willEnterForegroundNotification) { coordinator in
                guard coordinator.parent.workspaceVisible, let hostId = coordinator.currentActiveHostId,
                      let instance = coordinator.instances[hostId] else { return }
                coordinator.reloadIfNeeded(instance)
            }
        }

        private func observe(_ name: Notification.Name, handler: @escaping @MainActor (Coordinator) -> Void) {
            observers.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        handler(self)
                    }
                }
            )
        }

        func bindContainer(_ container: UIView) {
            containerView = container
        }

        func applyState(from view: CompanionWebWorkspacePoolView) {
            // 同一页面写入 localStorage 不触发 storage 事件，打开收件箱或切走时读取最新偏好。
            let wasVisible = parent.workspaceVisible
            parent = view
            if wasVisible, let currentActiveHostId,
               !view.workspaceVisible || currentActiveHostId != view.activeHost.hostId,
               let previous = instances[currentActiveHostId] {
                syncArchivedGroups(from: previous)
                captureSnapshot(of: previous)
                setVisible(false, for: previous)
            }

            // 1. 清理已移除或吊销的主机实例
            let prunedIds = poolPolicy.prune(validHostIds: view.validHostIds)
            for hostId in prunedIds {
                teardownInstance(for: hostId)
            }
            // Switching hosts in native Chet must not launch another WebKit page offscreen.
            guard view.workspaceVisible else { return }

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
                instance.webView.isHidden = hostId != activeHost.hostId && !instance.isCapturing
            }
            if didSwitchHost { containerView?.bringSubviewToFront(activeInstance.webView) }
            setVisible(true, for: activeInstance)
            let destination = view.target.flatMap { $0.hostId == activeHost.hostId ? $0 : nil }
            let hasNewDestination = destination.map { $0.nonce != activeInstance.lastLoadedNonce } ?? false
            if didSwitchHost || !wasVisible, !hasNewDestination, UIApplication.shared.applicationState != .background {
                reloadIfNeeded(activeInstance)
            }

            // 4. 全池同步外观主题与并排状态，防止切回另一台主机时闪回旧黑夜/白天
            syncHostStateAcrossPoolIfNeeded(
                overrideStyle: view.overrideStyle,
                scheme: view.hostColorScheme,
                mode: view.hostThemeMode,
                isDocked: view.isInboxDocked
            )

            // 5. 若有针对当前主机的新显式导航目标（群聊深链或一次性登录链接），则加载之
            if let target = destination {
                loadIfNeeded(target: target, in: activeInstance)
            }

            // 6. 切换主机后同步该实例的当前状态快照给 SwiftUI（异步避免 updateUIView 内同步改状态）
            if didSwitchHost || !wasVisible {
                publishSnapshot(of: activeInstance)
            }

            // 7. 处理针对当前活跃主机的导航指令（刷新 / 后退）
            if let command = view.command {
                handle(command: command, in: activeInstance)
            }
        }

        func teardownAll() {
            for observer in observers {
                NotificationCenter.default.removeObserver(observer)
            }
            observers.removeAll()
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
            config.userContentController.add(
                WeakScriptMessageHandler(target: self),
                name: CompanionWebWorkspacePoolView.readyMessageHandlerName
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
            publishPainted(false, hostId: host.hostId)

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
            for name in [
                CompanionWebWorkspacePoolView.themeMessageHandlerName,
                CompanionWebWorkspacePoolView.readyMessageHandlerName,
            ] {
                instance.webView.configuration.userContentController.removeScriptMessageHandler(forName: name)
            }
            instance.webView.navigationDelegate = nil
            instance.webView.uiDelegate = nil
            instance.webView.removeFromSuperview()
            publishPainted(false, hostId: hostId)
        }

        // MARK: - 首屏占位

        /// 可能在 `updateUIView` 期间调用，异步回写避免同步改状态。
        private func publishPainted(_ isPainted: Bool, hostId: String) {
            Task { @MainActor [weak self] in
                guard let self, (self.instances[hostId]?.paint.isReady ?? false) == isPainted else { return }
                self.parent.onPaintedChange(hostId, isPainted)
            }
        }

        private func markPainted(_ instance: HostedWebInstance) {
            guard instance.paint.markReady() else { return }
            publishPainted(true, hostId: instance.hostId)
        }

        private func scheduleFallback(for instance: HostedWebInstance, after delay: Duration) {
            guard !instance.paint.isReady else { return }
            let navigation = instance.paint.navigation
            Task { @MainActor [weak self, weak instance] in
                try? await Task.sleep(for: delay)
                guard let self, let instance, self.instances[instance.hostId] === instance,
                      instance.lastErrorMessage == nil,
                      instance.paint.fallbackElapsed(for: navigation) else { return }
                self.publishPainted(true, hostId: instance.hostId)
            }
        }

        private func reloadIfNeeded(_ instance: HostedWebInstance) {
            guard instance.needsReload else { return }
            reloadFromScratch(instance)
        }

        private func reloadFromScratch(_ instance: HostedWebInstance) {
            instance.needsReload = false
            guard let url = instance.webView.url ?? instance.host.webWorkspaceURL() else { return }
            instance.webView.load(URLRequest(url: url))
        }

        private func captureActiveSnapshot() {
            guard let currentActiveHostId, let instance = instances[currentActiveHostId] else { return }
            captureSnapshot(of: instance)
        }

        /// 存下当前画面。登录页等带密码框的页面可能露出令牌，不存。
        private func captureSnapshot(of instance: HostedWebInstance) {
            let webView = instance.webView
            guard instance.paint.isReady, instance.lastErrorMessage == nil,
                  !instance.isCapturing, !parent.isKeyboardVisible, !webView.isHidden, !webView.bounds.isEmpty,
                  let url = webView.url, instance.host.isSameOrigin(as: url)
            else { return }
            let hostId = instance.hostId
            let scheme: SolarColorScheme = webView.traitCollection.userInterfaceStyle == .dark ? .dark : .light

            instance.isCapturing = true
            let background = UIApplication.shared.beginBackgroundTask(withName: "web-snapshot")
            Task { @MainActor [weak self] in
                defer { UIApplication.shared.endBackgroundTask(background) }
                async let isSafe = Self.isSafeToCapture(webView)
                async let image = Self.takeSnapshot(of: webView)
                let captured = await isSafe ? await image : nil
                instance.isCapturing = false
                guard let self, self.instances[hostId] === instance else { return }
                if self.currentActiveHostId != hostId { webView.isHidden = true }
                guard let image = captured else { return }
                let store = WebWorkspaceSnapshotStore()
                await Task.detached(priority: .utility) {
                    guard !image.isBlank, let data = image.jpegData(compressionQuality: 0.7) else { return }
                    try? store.save(data, hostId: hostId, scheme: scheme)
                }.value
                // 写入期间主机可能已被移除
                if !self.parent.validHostIds.contains(hostId) {
                    store.remove(hostId: hostId)
                }
            }
        }

        private static func isSafeToCapture(_ webView: WKWebView) async -> Bool {
            await withCheckedContinuation { continuation in
                webView.evaluateJavaScript(
                    "!!document.querySelector('header') && !document.querySelector('input[type=password], input[autocomplete=current-password]')",
                    in: nil,
                    in: .defaultClient
                ) { result in
                    continuation.resume(returning: (try? result.get()) as? Bool == true)
                }
            }
        }

        private static func takeSnapshot(of webView: WKWebView) async -> UIImage? {
            let config = WKSnapshotConfiguration()
            config.afterScreenUpdates = false
            return await withCheckedContinuation { continuation in
                webView.takeSnapshot(with: config) { image, _ in
                    continuation.resume(returning: image)
                }
            }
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
            let ready = instance.paint.isReady && instance.lastErrorMessage == nil && !instance.needsReload
            // A new target replaces any pending reload of the previous page.
            instance.needsReload = false
            instance.lastErrorMessage = nil
            if currentActiveHostId == instance.hostId, parent.loadErrorMessage != nil {
                Task { @MainActor [weak self] in
                    self?.parent.loadErrorMessage = nil
                }
            }
            let webView = instance.webView
            guard ready, !webView.isLoading, let current = webView.url, let workspace = instance.host.webWorkspaceURL(),
                  let jump = instance.host.webWorkspaceJump(from: current, to: target.url)
            else {
                webView.load(URLRequest(url: target.url))
                return
            }
            // The page acknowledges synchronously once it owns the navigation.
            // Only pass opaque IDs. Check the top document again at execution time.
            let navigation = instance.paint.navigation
            webView.callAsyncJavaScript(
                """
                const destination = new URL(workspace);
                if (window !== top || location.origin !== destination.origin ||
                    location.pathname !== destination.pathname) return false;
                return !window.dispatchEvent(new CustomEvent("cccc:open-chat", {
                    detail: { groupId, eventId }, cancelable: true
                }));
                """,
                arguments: ["workspace": workspace.absoluteString, "groupId": jump.group, "eventId": jump.event],
                in: nil, in: .page
            ) { [weak self, weak instance] result in
                if case .success(let handled as Bool) = result, handled { return }
                // Older hosts do not have the listener. Never let a late fallback
                // replace a newer tap, another host, or a page the user just opened.
                guard let self, let instance, self.instances[target.hostId] === instance,
                      self.currentActiveHostId == target.hostId, self.parent.target?.nonce == target.nonce,
                      instance.lastLoadedNonce == target.nonce, instance.paint.navigation == navigation,
                      !instance.webView.isLoading, instance.webView.url == current else { return }
                instance.webView.load(URLRequest(url: target.url))
            }
        }

        private func handle(command: WebNavigationCommand, in instance: HostedWebInstance) {
            guard lastHandledCommand != command else { return }
            lastHandledCommand = command
            let webView = instance.webView
            switch command {
            case .reload:
                instance.lastErrorMessage = nil
                if !instance.paint.isReady {
                    reloadFromScratch(instance)
                } else if webView.isLoading {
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

        /// SwiftUI slides the workspace out of view without hiding the document.
        /// Keep the page alive but suspend its display-only polling.
        private func setVisible(_ visible: Bool, for instance: HostedWebInstance) {
            guard instance.pageVisible != visible,
                  let url = instance.webView.url, instance.host.isSameOrigin(as: url) else { return }
            instance.pageVisible = visible
            instance.webView.evaluateJavaScript("""
                (() => {
                  const covered = \(visible ? "false" : "true");
                  if (Boolean(window.__ccccWorkspaceCovered) === covered) return;
                  window.__ccccWorkspaceCovered = covered;
                  window.dispatchEvent(new Event("cccc:workspace-visibility"));
                })()
                """, completionHandler: nil)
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
            guard message.frameInfo.isMainFrame else { return }
            if message.name == CompanionWebWorkspacePoolView.readyMessageHandlerName {
                guard let body = message.body as? [String: Any], body["ready"] as? Bool == true,
                      let webView = message.webView, let matched = instance(for: webView) else { return }
                markPainted(matched)
                return
            }
            guard message.name == CompanionWebWorkspacePoolView.themeMessageHandlerName else { return }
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

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            instance(for: webView)?.paint.navigationStarted()
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            guard let matched = instance(for: webView) else { return }
            scheduleFallback(for: matched, after: WebWorkspacePaintGate.commitFallback)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard let matched = instance(for: webView) else { return }
            let shouldReload = matched.paint.processTerminated()
            publishPainted(false, hostId: matched.hostId)
            guard shouldReload else {
                reportLoadFailure(L10n.t("web.process_failed"), for: matched)
                return
            }
            matched.needsReload = true
            if parent.workspaceVisible, matched.hostId == currentActiveHostId, UIApplication.shared.applicationState != .background {
                reloadIfNeeded(matched)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if let matched = instance(for: webView) {
                matched.lastErrorMessage = nil
                matched.pageVisible = nil
                setVisible(parent.workspaceVisible && matched.hostId == currentActiveHostId, for: matched)
                scheduleFallback(for: matched, after: WebWorkspacePaintGate.finishFallback)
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
            if let matched = instance(for: webView) {
                reportLoadFailure(error.localizedDescription, for: matched)
            } else {
                parent.loadErrorMessage = error.localizedDescription
            }
        }

        private func reportLoadFailure(_ message: String, for instance: HostedWebInstance) {
            instance.lastErrorMessage = message
            if instance.hostId == currentActiveHostId {
                parent.loadErrorMessage = message
            }
        }
    }
}
#endif
