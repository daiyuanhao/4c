import CCCCCompanionCore
import SwiftUI

/// 待办标题旁唯一的主机入口：切换工作台、筛选、配对与管理。
/// 正在筛选时按钮显示筛选对象。
struct InboxHostMenu: View {
    @Bindable var store: CompanionStore
    let activeWebHostId: String?
    let onSwitchWebHost: ((HostRecord) -> Void)?
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void

    private var webHosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    /// 只列出有待办的工作组（或当前已选中的），避免菜单被空组堆满。
    private var filterableGroups: [GroupSummary] {
        store.filteredGroups.filter { $0.needsYouCount > 0 || $0.id == store.selectedGroupKey }
    }

    private var canFilterByHost: Bool {
        store.hosts.count > 1 || store.selectedHostId != nil
    }

    private var canFilterByGroup: Bool {
        filterableGroups.count > 1 || store.selectedGroupKey != nil
    }

    private var activeFilterName: String? {
        if let key = store.selectedGroupKey {
            return store.allGroups.first { $0.id == key }?.title
        }
        if let hostId = store.selectedHostId {
            return store.hosts.first { $0.hostId == hostId }?.displayName
        }
        return nil
    }

    var body: some View {
        let _ = store.language
        Menu {
            if let onSwitchWebHost, webHosts.count > 1 {
                Section(L10n.t("web.switch_workspace_section")) {
                    let activeId = activeWebHostId ?? webHosts.first?.hostId
                    ForEach(webHosts) { host in
                        checkItem(
                            host.displayName,
                            subtitle: subtitle(for: host),
                            isOn: host.hostId == activeId
                        ) {
                            if host.hostId != activeId { onSwitchWebHost(host) }
                        }
                    }
                }
                if canFilterByHost || canFilterByGroup {
                    Menu {
                        hostFilterItems
                        if canFilterByGroup {
                            Section(L10n.t("chat.groups_section")) { groupFilterItems }
                        }
                    } label: {
                        Label(L10n.t("inbox.filter"), systemImage: "line.3.horizontal.decrease")
                    }
                }
            } else {
                hostFilterItems
                if canFilterByGroup {
                    Menu(L10n.t("chat.groups_section")) { groupFilterItems }
                }
            }

            Section {
                Button(action: onOpenPairing) {
                    Label(L10n.t("web.pair_host"), systemImage: "qrcode.viewfinder")
                }
                Button(action: onOpenHosts) {
                    Label(L10n.t("web.manage_hosts"), systemImage: "gearshape")
                }
            }
        } label: {
            HStack(spacing: 5) {
                Text(activeFilterName ?? L10n.t("inbox.hosts_button"))
                    .font(.subheadline.weight(activeFilterName == nil ? .medium : .semibold))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 150)
                    .fixedSize(horizontal: true, vertical: false)
                Image(systemName: "chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }
            .foregroundStyle(CompanionTheme.inkPrimary)
        }
        .menuOrder(.fixed)
        .accessibilityLabel(L10n.t("inbox.host_menu_a11y"))
        .accessibilityValue(activeFilterName ?? "")
    }

    @ViewBuilder
    private var hostFilterItems: some View {
        if canFilterByHost || canFilterByGroup {
            Section {
                checkItem(
                    L10n.t("common.all"),
                    isOn: store.selectedHostId == nil && store.selectedGroupKey == nil
                ) {
                    applyFilter(hostId: nil, groupKey: nil)
                }
                if canFilterByHost {
                    ForEach(store.hosts) { host in
                        checkItem(
                            host.displayName,
                            subtitle: subtitle(for: host),
                            isOn: store.selectedHostId == host.hostId && store.selectedGroupKey == nil
                        ) {
                            applyFilter(hostId: host.hostId, groupKey: nil)
                        }
                    }
                }
            }
        }
    }

    private var groupFilterItems: some View {
        ForEach(filterableGroups) { group in
            checkItem(
                group.title,
                subtitle: store.hosts.count > 1 && store.selectedHostId == nil ? group.hostName : nil,
                isOn: store.selectedGroupKey == group.id
            ) {
                applyFilter(hostId: store.selectedHostId, groupKey: group.id)
            }
        }
    }

    private func checkItem(
        _ title: String,
        subtitle: String? = nil,
        isOn: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Toggle(
            isOn: Binding(
                get: { isOn },
                set: { _ in
                    CompanionHaptics.selection()
                    action()
                }
            )
        ) {
            Text(title)
            if let subtitle {
                Text(subtitle)
            }
        }
    }

    private func subtitle(for host: HostRecord) -> String? {
        let state = store.connectionState(of: host)
        if !state.isHealthy {
            return HostStatusPresentation(host: host, state: state).label
        }
        let pending = store.needsYouCount(forHostId: host.hostId)
        return pending > 0 ? L10n.f("web.workspace_pending_count", pending) : nil
    }

    private func applyFilter(hostId: String?, groupKey: String?) {
        withAnimation(CompanionMotion.snappy) {
            store.selectedHostId = hostId
            store.selectedGroupKey = groupKey
        }
    }
}
