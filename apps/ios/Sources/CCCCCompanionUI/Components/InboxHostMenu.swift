import CCCCCompanionCore
import SwiftUI

/// 待办标题旁唯一的主机入口：切换工作台、筛选与管理。配对新主机在管理页右上角。
/// 按钮显示当前筛选对象；没有可切换或筛选的内容时，点按直接进入管理页。
struct InboxHostMenu: View {
    @Bindable var store: CompanionStore
    let activeWebHostId: String?
    let onSwitchWebHost: ((HostRecord) -> Void)?
    let onOpenHosts: () -> Void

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

    private var canSwitchWebHost: Bool {
        onSwitchWebHost != nil && webHosts.count > 1
    }

    private var hasChoices: Bool {
        canSwitchWebHost || canFilterByHost || canFilterByGroup
    }

    private var buttonTitle: String {
        if let activeFilterName { return activeFilterName }
        // 只有一台主机时菜单里全是工作组，写「主机」会名不副实。
        return canFilterByGroup && !canFilterByHost ? L10n.t("common.all") : L10n.t("inbox.hosts_button")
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
        Group {
            if hasChoices {
                Menu {
                    menuItems
                } label: {
                    HStack(spacing: 5) {
                        buttonLabel
                        Image(systemName: "chevron.down")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(CompanionTheme.inkSecondary)
                    }
                }
                .menuOrder(.fixed)
                .accessibilityLabel(L10n.t("inbox.host_menu_a11y"))
                .accessibilityValue(activeFilterName ?? "")
            } else {
                Button(action: onOpenHosts) { buttonLabel }
                    .accessibilityLabel(L10n.t("web.manage_hosts"))
            }
        }
        .foregroundStyle(CompanionTheme.inkPrimary)
    }

    private var buttonLabel: some View {
        Text(buttonTitle)
            .font(.subheadline.weight(activeFilterName == nil ? .medium : .semibold))
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: 150)
            .fixedSize(horizontal: true, vertical: false)
    }

    /// 各项都不带图标，让文字和勾选列始终对齐。
    @ViewBuilder
    private var menuItems: some View {
        if let onSwitchWebHost, canSwitchWebHost {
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
                Menu(L10n.t("inbox.filter")) { filterItems }
            }
        } else {
            filterItems
        }

        Section {
            Button(L10n.t("web.manage_hosts"), action: onOpenHosts)
        }
    }

    /// 单主机时「全部」和工作组同属一组；多主机时先列主机，再列工作组。
    @ViewBuilder
    private var filterItems: some View {
        if canFilterByHost {
            hostFilterItems
            if canFilterByGroup {
                Section(L10n.t("chat.groups_section")) { groupFilterItems }
            }
        } else if canFilterByGroup {
            Section {
                allItem
                groupFilterItems
            }
        }
    }

    private var allItem: some View {
        checkItem(
            L10n.t("common.all"),
            isOn: store.selectedHostId == nil && store.selectedGroupKey == nil
        ) {
            applyFilter(hostId: nil, groupKey: nil)
        }
    }

    private var hostFilterItems: some View {
        Section {
            allItem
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
