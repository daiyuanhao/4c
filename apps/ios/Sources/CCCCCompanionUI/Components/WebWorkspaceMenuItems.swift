import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// 工作台页面与工作台菜单共用的状态：菜单可能在页面之外（底部胶囊）打开。
@MainActor
@Observable
final class WebWorkspaceSession {
    var activeURL: URL?
    var canGoBack = false
    var loadErrorMessage: String?
    /// 网页已画出首屏的主机；不在其中的先盖着占位。
    var paintedHostIds: Set<String> = []
    var navigationCommand: WebNavigationCommand?
    var isShowingLoginLinkAlert = false
    var loginLinkInput = ""
}

/// 工作台菜单：切换主机、外观、刷新、登录链接、Safari 与主机管理。
struct WebWorkspaceMenuItems: View {
    let store: CompanionStore
    let appearance: AppearanceCoordinator
    let session: WebWorkspaceSession
    let activeHostId: String?
    /// iPhone 的底部胶囊自带主机列表，菜单里不再重复。
    var listsHosts = true
    let onSwitchHost: (HostRecord) -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void

    @Environment(\.openURL) private var openURL

    private var webHosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    private var activeHost: HostRecord? {
        webHosts.first { $0.hostId == activeHostId } ?? webHosts.first
    }

    var body: some View {
        // 仅多台 Web 主机时直接平铺秒切，单主机完全隐藏
        if listsHosts, webHosts.count >= 2 {
            Section(L10n.t("web.switch_workspace_section")) {
                ForEach(webHosts) { candidate in
                    let pending = store.needsYouCount(forHostId: candidate.hostId)
                    Button {
                        onSwitchHost(candidate)
                    } label: {
                        Label(
                            pending > 0 ? "\(candidate.displayName) (\(pending))" : candidate.displayName,
                            systemImage: candidate.hostId == activeHost?.hostId ? "checkmark" : "server.rack"
                        )
                    }
                }
            }
        }
        Menu {
            ForEach(CompanionAppearanceMode.allCases) { option in
                Button {
                    appearance.mode = option
                } label: {
                    Label(
                        option.displayName,
                        systemImage: appearance.mode == option ? "checkmark" : option.systemImage
                    )
                }
            }
        } label: {
            Label(L10n.t("appearance.title"), systemImage: appearance.mode.systemImage)
        }
        Divider()
        if session.canGoBack {
            Button {
                session.navigationCommand = .goBack(UUID())
            } label: {
                Label(L10n.t("web.back_a11y"), systemImage: "chevron.backward")
            }
        }
        Button {
            session.loadErrorMessage = nil
            session.navigationCommand = .reload(UUID())
        } label: {
            Label(L10n.t("web.reload_a11y"), systemImage: "arrow.clockwise")
        }
        Button(action: promptLoginLink) {
            Label(L10n.t("web.paste_login_link"), systemImage: "key.horizontal")
        }
        if let url = session.activeURL ?? activeHost?.webWorkspaceURL() {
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

    private func promptLoginLink() {
        session.loginLinkInput = ""
        #if os(iOS)
        if let paste = UIPasteboard.general.string,
           HostRecord.resolveWebLoginTarget(from: paste, among: webHosts) != nil
        {
            session.loginLinkInput = paste
        }
        #endif
        session.isShowingLoginLinkAlert = true
    }
}
