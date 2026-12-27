import CCCCCompanionCore
import SwiftUI

/// 首屏：纯正 Apple HIG 分组极简 `Needs You` 收件箱。
///
/// 布局克制聚焦：
/// - 浅色系统浅灰画布 + 纯白无描边大圆角分组容器 + 极细分隔线；深色纯黑画布 + 温润深灰容器；
/// - 搜索框按需下拉展开，不常驻抢占首屏；
/// - 单 Host 且活跃 Group ≤ 1 时隐藏顶部筛选；多 Host/Group 收口为最多 1 行轻切换；
/// - 顶部连接/同步异常用一行极简「圆点 + 短句」交代，绝不用厚重彩色横幅；
/// - 主体只呈现「现在要你拍板的事」；`Working` 与 `Settled` 默认折叠收于底部独立分组容器。
public struct NeedsYouInboxView: View {
    @Bindable var store: CompanionStore
    let updateChecker: AppUpdateChecker?
    let activeWebHostId: String?
    /// 分栏时右侧正在显示的条目 / 工作组 ID；窄屏不高亮。
    let isSplit: Bool
    let selectedRowId: String?
    let selectedGroupId: String?
    /// 右侧没有原生详情时，在行内直接给出允许 / 拒绝。
    let showsInlineApproval: Bool
    let onSwitchWebHost: ((HostRecord) -> Void)?
    let onSelectRow: (InboxRowModel) -> Void
    let onSelectGroup: (GroupSummary) -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var showWorking = false
    @State private var showIdleGroups = false
    @State private var showSettled = false
    @State private var openSwipeRowId: String?

    public init(
        store: CompanionStore,
        updateChecker: AppUpdateChecker? = nil,
        activeWebHostId: String? = nil,
        isSplit: Bool = false,
        selectedRowId: String? = nil,
        selectedGroupId: String? = nil,
        showsInlineApproval: Bool = false,
        onSwitchWebHost: ((HostRecord) -> Void)? = nil,
        onSelectRow: @escaping (InboxRowModel) -> Void,
        onSelectGroup: @escaping (GroupSummary) -> Void = { _ in },
        onOpenHosts: @escaping () -> Void,
        onOpenPairing: @escaping () -> Void
    ) {
        self.store = store
        self.updateChecker = updateChecker
        self.activeWebHostId = activeWebHostId
        self.isSplit = isSplit
        self.selectedRowId = selectedRowId
        self.selectedGroupId = selectedGroupId
        self.showsInlineApproval = showsInlineApproval
        self.onSwitchWebHost = onSwitchWebHost
        self.onSelectRow = onSelectRow
        self.onSelectGroup = onSelectGroup
        self.onOpenHosts = onOpenHosts
        self.onOpenPairing = onOpenPairing
    }

    private var webCapableHosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    private var showHostNameInRows: Bool {
        store.hosts.count > 1 && store.selectedHostId == nil
    }

    public var body: some View {
        let _ = store.language
        ScrollView {
            // 使用普通 VStack 承载顶层区块，避免双层 LazyVStack 嵌套在乐观更新回滚时触发文本几何缓存错位
            VStack(alignment: .leading, spacing: CompanionTheme.Spacing.md) {
                // 顶部一行极简连接状态（全健康时克制交代，有异常/离线待发时一键直达处理）
                if !store.hosts.isEmpty {
                    connectionStatusLine
                        .padding(.horizontal, CompanionTheme.Spacing.md + 4)
                        .padding(.top, 2)
                }

                // 发现新版本时的克制一行轻提示（可按版本忽略，不打扰日常处理）
                if let checker = updateChecker, let update = checker.bannerUpdate {
                    updateNoticeBar(update, checker: checker)
                }

                // 仅当存在 ≥ 2 台支持 Web 的主机且在原生 Sheet 内打开时呈现一级工作台秒切条（单主机零负担隐藏）
                if let onSwitchWebHost, webCapableHosts.count >= 2 {
                    workspaceSwitcherStrip(onSwitch: onSwitchWebHost)
                }

                FilterBarView(
                    hosts: store.hosts,
                    hostStates: store.hostStates,
                    groups: store.filteredGroups,
                    selectedHostId: $store.selectedHostId,
                    selectedGroupKey: $store.selectedGroupKey
                )

                // 主体：待拍板极简分组容器
                needsYouStream

                // 底部次要分区：Working、空闲工作组（非空态时）与 Settled 默认折叠收于纯白分组容器
                if hasSecondarySections {
                    secondaryCollapsedSections
                }
            }
            .padding(.bottom, CompanionTheme.Spacing.xl)
        }
        .background(CompanionTheme.groupedCanvas.ignoresSafeArea())
        .refreshable {
            await store.refreshAll()
        }
        #if os(iOS)
        .searchable(
            text: $store.searchQuery,
            placement: .navigationBarDrawer(displayMode: .automatic),
            prompt: L10n.t("common.search")
        )
        #else
        .searchable(
            text: $store.searchQuery,
            placement: .automatic,
            prompt: L10n.t("common.search")
        )
        #endif
        .navigationTitle(L10n.t("inbox.title"))
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(action: onOpenHosts) {
                    Text(L10n.t("inbox.hosts_button"))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(CompanionTheme.inkPrimary)
                }
                .accessibilityLabel(L10n.t("inbox.manage_hosts_a11y"))

                Button(action: onOpenPairing) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.body.weight(.medium))
                        .foregroundStyle(CompanionTheme.inkPrimary)
                }
                .accessibilityLabel(L10n.t("inbox.scan_qr_a11y"))
            }
        }
    }

    // MARK: - Multi-Host Web Workspace Quick Switcher

    private func workspaceSwitcherStrip(onSwitch: @escaping (HostRecord) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.t("web.switch_workspace_section"))
                .font(.caption.weight(.medium))
                .foregroundStyle(CompanionTheme.inkTertiary)
                .padding(.horizontal, CompanionTheme.Spacing.md + 4)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(webCapableHosts) { host in
                        let isActive = host.hostId == (activeWebHostId ?? webCapableHosts.first?.hostId)
                        let pending = store.needsYouCount(forHostId: host.hostId)
                        let state = store.hostStates[host.hostId] ?? (host.isRevoked ? .revoked : .online)
                        Button {
                            CompanionHaptics.selection()
                            onSwitch(host)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    HostStatusDot(state: state)
                                    Text(host.displayName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(
                                            isActive ? CompanionTheme.inkInverse : CompanionTheme.inkPrimary
                                        )
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                    Spacer(minLength: 4)
                                    Image(systemName: isActive ? "checkmark.circle.fill" : "arrow.up.right")
                                        .font(.system(size: isActive ? 13 : 11, weight: .semibold))
                                        .foregroundStyle(
                                            isActive
                                                ? CompanionTheme.inkInverse.opacity(0.9)
                                                : CompanionTheme.inkTertiary
                                        )
                                }

                                HStack(spacing: 6) {
                                    Text(
                                        isActive
                                            ? L10n.t("web.current_workspace")
                                            : (pending > 0
                                                ? L10n.f("web.workspace_pending_count", pending)
                                                : L10n.t("web.workspace_ready"))
                                    )
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(
                                        isActive
                                            ? CompanionTheme.inkInverse.opacity(0.76)
                                            : (pending > 0 ? CompanionTheme.errorCrimson : CompanionTheme.inkSecondary)
                                    )
                                    .lineLimit(1)

                                    if isActive && pending > 0 {
                                        Text("· \(L10n.f("web.workspace_pending_count", pending))")
                                            .font(.caption2.weight(.medium))
                                            .foregroundStyle(CompanionTheme.inkInverse.opacity(0.76))
                                            .lineLimit(1)
                                    }
                                }
                            }
                            .padding(.horizontal, 13)
                            .padding(.vertical, 10)
                            .frame(minWidth: 136, maxWidth: 184, alignment: .leading)
                            .background(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .fill(
                                        isActive
                                            ? CompanionTheme.accentCharcoal
                                            : CompanionTheme.groupedSurface
                                    )
                            )
                        }
                        .buttonStyle(TactileButtonStyle())
                        .accessibilityLabel(L10n.f("web.host_switcher_a11y", host.displayName))
                    }
                }
                .padding(.horizontal, CompanionTheme.Spacing.md)
            }
        }
        .padding(.bottom, 2)
    }

    // MARK: - Top One-Line Connection Status

    private var connectionStatusLine: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(statusDotColor)
                .frame(width: 7, height: 7)

            if !store.unhealthyHosts.isEmpty {
                Button(action: onOpenHosts) {
                    Text(unhealthySummaryText)
                        .font(.footnote)
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
            } else if !store.pendingOfflineActions.isEmpty {
                Text(L10n.f("inbox.queued_offline_count", store.pendingOfflineActions.count))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
                Button(L10n.t("common.retry")) {
                    Task { await store.flushOfflineQueue() }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(CompanionTheme.inkPrimary)
            } else {
                Text(healthySummaryText)
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)
        }
    }

    private var statusDotColor: Color {
        if !store.unhealthyHosts.isEmpty { return CompanionTheme.approvalAmber }
        if !store.pendingOfflineActions.isEmpty { return CompanionTheme.approvalAmber }
        return CompanionTheme.settledEmerald
    }

    private var healthySummaryText: String {
        if store.hosts.count == 1, let only = store.hosts.first {
            return L10n.f("inbox.connected_to_host", only.displayName)
        }
        return L10n.f("inbox.hosts_connected_count", store.hosts.count)
    }

    private var unhealthySummaryText: String {
        let count = store.unhealthyHosts.count
        if count == 1, let first = store.unhealthyHosts.first {
            return L10n.f("inbox.host_unreachable_single", first.displayName)
        }
        return L10n.f("inbox.hosts_unreachable_count", count)
    }

    // MARK: - Primary Needs You Stream

    @ViewBuilder
    private var needsYouStream: some View {
        if store.hosts.isEmpty {
            CompanionEmptyStateView(
                icon: "qrcode.viewfinder",
                title: L10n.t("inbox.empty_no_hosts"),
                actionTitle: L10n.t("inbox.empty_pair_action"),
                action: onOpenPairing
            )
            .padding(.top, CompanionTheme.Spacing.xl)
        } else if store.needsYouRows.isEmpty {
            CompanionEmptyStateView(
                icon: "checkmark.circle",
                title: store.searchQuery.isEmpty
                    ? L10n.t("inbox.empty_all_clear")
                    : L10n.t("inbox.empty_no_matches")
            )
            .padding(.top, CompanionTheme.Spacing.lg)

            // 首屏无待处理时，直接列出可对话的工作组（点击直达轻量群聊，无需等有待办才能发指令）
            if !store.chatGroups.isEmpty {
                groupsQuickChatCard(store.chatGroups)
            }
        } else {
            let rows = store.needsYouRows
            let lastRowId = rows.last?.id
            VStack(spacing: 0) {
                ForEach(rows) { row in
                    NeedsYouRowCard(
                        row: row,
                        isSettled: false,
                        showHostName: showHostNameInRows,
                        isStaleRequester: store.staleRequesterItemIds.contains(row.id),
                        isDismissing: store.dismissingItemIds.contains(row.id),
                        showBottomDivider: row.id != lastRowId,
                        isSelected: isSplit && row.id == selectedRowId,
                        showsChevron: !isSplit,
                        showsInlineApproval: showsInlineApproval,
                        openSwipeRowId: $openSwipeRowId,
                        onTap: {
                            openSwipeRowId = nil
                            CompanionHaptics.lightImpact()
                            onSelectRow(row)
                        },
                        onApprove: {
                            CompanionHaptics.success()
                            Task {
                                await store.approve(item: row.item)
                            }
                        },
                        onDeny: {
                            CompanionHaptics.warning()
                            Task {
                                await store.deny(item: row.item)
                            }
                        },
                        onSelectOption: { option in
                            CompanionHaptics.success()
                            Task {
                                await store.selectOption(item: row.item, option: option)
                            }
                        },
                        onDismiss: {
                            CompanionHaptics.warning()
                            Task {
                                await store.dismissReplyRequest(item: row.item)
                            }
                        }
                    )
                    .transition(.opacity)
                }
            }
            .background(
                RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                    .fill(CompanionTheme.groupedSurface)
            )
            .clipShape(RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous))
            .padding(.horizontal, CompanionTheme.Spacing.md)
            .animation(CompanionMotion.snappy, value: rows.map(\.id))
        }
    }

    private var showsIdleGroupsInSecondary: Bool {
        !store.needsYouRows.isEmpty && !store.idleChatGroups.isEmpty
    }

    private var hasSecondarySections: Bool {
        !store.workingGroups.isEmpty || showsIdleGroupsInSecondary || !store.settledRows.isEmpty
    }

    private func updateNoticeBar(_ update: AppUpdateInfo, checker: AppUpdateChecker) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.down.circle.fill")
                .font(.footnote)
                .foregroundStyle(CompanionTheme.inkSecondary)

            Text(L10n.f("update.banner_available", update.displayVersion))
                .font(.footnote.weight(.medium))
                .foregroundStyle(CompanionTheme.inkPrimary)
                .lineLimit(1)

            Spacer(minLength: 4)

            if let targetURL = checker.resolvedActionURL(for: update) {
                Button(L10n.t("update.action_update")) {
                    CompanionHaptics.selection()
                    openURL(targetURL)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkInverse)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Capsule().fill(CompanionTheme.accentCharcoal))
                .buttonStyle(TactileButtonStyle())
            }

            Button {
                withAnimation(CompanionMotion.snappy) {
                    checker.dismissBanner(for: update)
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(CompanionTheme.inkTertiary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("update.dismiss_a11y"))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                .fill(CompanionTheme.groupedSurface)
        )
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    // MARK: - Collapsed Secondary Sections (Working / Other Groups / Settled)

    private var secondaryCollapsedSections: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !store.workingGroups.isEmpty {
                collapsibleHeaderRow(
                    title: InboxSectionBucket.working.title,
                    count: store.workingGroups.count,
                    isExpanded: showWorking
                ) {
                    withAnimation(CompanionMotion.snappy) {
                        showWorking.toggle()
                    }
                    CompanionHaptics.selection()
                }

                if showWorking {
                    groupRowsList(store.workingGroups, showActiveBadge: true)
                }

                if showsIdleGroupsInSecondary || !store.settledRows.isEmpty {
                    insetDivider(leading: CompanionTheme.Spacing.md)
                }
            }

            if showsIdleGroupsInSecondary {
                let idleTitle = store.workingGroups.isEmpty
                    ? L10n.t("chat.groups_section")
                    : L10n.t("inbox.other_groups")
                collapsibleHeaderRow(
                    title: idleTitle,
                    count: store.idleChatGroups.count,
                    isExpanded: showIdleGroups
                ) {
                    withAnimation(CompanionMotion.snappy) {
                        showIdleGroups.toggle()
                    }
                    CompanionHaptics.selection()
                }

                if showIdleGroups {
                    groupRowsList(store.idleChatGroups, showActiveBadge: false)
                }

                if !store.settledRows.isEmpty {
                    insetDivider(leading: CompanionTheme.Spacing.md)
                }
            }

            if !store.settledRows.isEmpty {
                collapsibleHeaderRow(
                    title: InboxSectionBucket.settled.title,
                    count: store.settledRows.count,
                    isExpanded: showSettled
                ) {
                    withAnimation(CompanionMotion.snappy) {
                        showSettled.toggle()
                    }
                    CompanionHaptics.selection()
                }

                if showSettled {
                    let settled = store.settledRows
                    let lastSettledId = settled.last?.id
                    VStack(spacing: 0) {
                        insetDivider(leading: CompanionTheme.Spacing.md)

                        ForEach(settled) { row in
                            NeedsYouRowCard(
                                row: row,
                                isSettled: true,
                                showHostName: showHostNameInRows,
                                showBottomDivider: row.id != lastSettledId,
                                isSelected: isSplit && row.id == selectedRowId,
                                showsChevron: !isSplit,
                                onTap: {
                                    CompanionHaptics.lightImpact()
                                    onSelectRow(row)
                                },
                                onApprove: {},
                                onDeny: {},
                                onSelectOption: { _ in }
                            )
                        }
                    }
                    .transition(.opacity)
                }
            }
        }
        .background(
            RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                .fill(CompanionTheme.groupedSurface)
        )
        .clipShape(RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous))
        .padding(.horizontal, CompanionTheme.Spacing.md)
    }

    private func groupRowsList(_ groups: [GroupSummary], showActiveBadge: Bool) -> some View {
        VStack(spacing: 0) {
            insetDivider(leading: CompanionTheme.Spacing.md)

            ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                HStack(spacing: 12) {
                    Circle()
                        .fill(
                            group.runningCount > 0
                                ? CompanionTheme.settledEmerald
                                : CompanionTheme.inkTertiary.opacity(0.45)
                        )
                        .frame(width: 6, height: 6)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.title)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(CompanionTheme.inkPrimary)
                            .lineLimit(1)
                        if showHostNameInRows {
                            Text(group.hostName)
                                .font(.caption)
                                .foregroundStyle(CompanionTheme.inkTertiary)
                                .lineLimit(1)
                        }
                    }

                    Spacer()

                    if showActiveBadge && group.runningCount > 0 {
                        Text(L10n.f("inbox.working_active_count", group.runningCount))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(CompanionTheme.inkTertiary)
                    }

                    if !isSplit {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(CompanionTheme.inkTertiary.opacity(0.55))
                    }
                }
                .padding(.horizontal, CompanionTheme.Spacing.md)
                .padding(.vertical, 11)
                .background(isSplit && group.id == selectedGroupId ? CompanionTheme.subtleFill : .clear)
                .contentShape(Rectangle())
                .onTapGesture {
                    CompanionHaptics.lightImpact()
                    onSelectGroup(group)
                }

                if index < groups.count - 1 {
                    insetDivider(leading: 34)
                }
            }
        }
        .transition(.opacity)
    }

    private func collapsibleHeaderRow(
        title: String,
        count: Int,
        isExpanded: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text("\(title) · \(count)")
                    .font(.subheadline.weight(.medium).monospacedDigit())
                    .foregroundStyle(CompanionTheme.inkSecondary)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(CompanionTheme.inkTertiary)
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
            }
            .padding(.horizontal, CompanionTheme.Spacing.md)
            .padding(.vertical, 13)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func groupsQuickChatCard(_ groups: [GroupSummary]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.t("chat.groups_section"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkTertiary)
                .padding(.horizontal, CompanionTheme.Spacing.md + 4)

            VStack(spacing: 0) {
                ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                    HStack(spacing: 12) {
                        Circle()
                            .fill(
                                group.runningCount > 0
                                    ? CompanionTheme.settledEmerald
                                    : CompanionTheme.inkTertiary.opacity(0.45)
                            )
                            .frame(width: 6, height: 6)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(group.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(CompanionTheme.inkPrimary)
                                .lineLimit(1)
                            if showHostNameInRows {
                                Text(group.hostName)
                                    .font(.caption)
                                    .foregroundStyle(CompanionTheme.inkTertiary)
                                    .lineLimit(1)
                            }
                        }

                        Spacer()

                        if group.runningCount > 0 {
                            Text(L10n.f("inbox.working_active_count", group.runningCount))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(CompanionTheme.inkTertiary)
                        }

                        if !isSplit {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(CompanionTheme.inkTertiary.opacity(0.55))
                        }
                    }
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.vertical, 12)
                    .background(isSplit && group.id == selectedGroupId ? CompanionTheme.subtleFill : .clear)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        CompanionHaptics.lightImpact()
                        onSelectGroup(group)
                    }

                    if index < groups.count - 1 {
                        insetDivider(leading: 34)
                    }
                }
            }
            .background(
                RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                    .fill(CompanionTheme.groupedSurface)
            )
            .clipShape(RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous))
            .padding(.horizontal, CompanionTheme.Spacing.md)
        }
    }

    // MARK: - Helpers

    private func insetDivider(leading: CGFloat) -> some View {
        Rectangle()
            .fill(CompanionTheme.hairline)
            .frame(height: 0.5)
            .padding(.leading, leading)
    }
}
