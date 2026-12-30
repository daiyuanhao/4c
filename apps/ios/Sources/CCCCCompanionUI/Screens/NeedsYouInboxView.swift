import CCCCCompanionCore
import SwiftUI

/// 首屏：纯正 Apple HIG 分组极简 `Needs You` 收件箱。
///
/// 布局克制聚焦：
/// - 浅色系统浅灰画布 + 纯白无描边大圆角分组容器 + 极细分隔线；深色纯黑画布 + 温润深灰容器；
/// - 多台主机时标题下方一排直接切换，管理按钮常驻右上角；搜索点图标才展开；
/// - 只有断线或有离线操作待发时，顶部才出现一行「圆点 + 短句」；
/// - 主体只呈现「现在要你拍板的事」；进行中、其他工作组与已处理收进底部一行「更多」。
public struct NeedsYouInboxView: View {
    @Bindable var store: CompanionStore
    let updateChecker: AppUpdateChecker?
    /// 分栏时右侧正在显示的条目 / 工作组 ID；窄屏不高亮。
    let isSplit: Bool
    let selectedRowId: String?
    let selectedGroupId: String?
    let onSelectRow: (InboxRowModel) -> Void
    let onSelectGroup: (GroupSummary) -> Void
    let onOpenHosts: () -> Void
    let onOpenPairing: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var isSearching = false
    @FocusState private var isSearchFocused: Bool
    @State private var showMore = false
    @State private var showWorking = false
    @State private var showIdleGroups = false
    @State private var showSettled = false
    @State private var openSwipeRowId: String?

    public init(
        store: CompanionStore,
        updateChecker: AppUpdateChecker? = nil,
        isSplit: Bool = false,
        selectedRowId: String? = nil,
        selectedGroupId: String? = nil,
        onSelectRow: @escaping (InboxRowModel) -> Void,
        onSelectGroup: @escaping (GroupSummary) -> Void = { _ in },
        onOpenHosts: @escaping () -> Void,
        onOpenPairing: @escaping () -> Void
    ) {
        self.store = store
        self.updateChecker = updateChecker
        self.isSplit = isSplit
        self.selectedRowId = selectedRowId
        self.selectedGroupId = selectedGroupId
        self.onSelectRow = onSelectRow
        self.onSelectGroup = onSelectGroup
        self.onOpenHosts = onOpenHosts
        self.onOpenPairing = onOpenPairing
    }

    /// 几台主机混排时写明来自哪台；只看一台时不重复。
    private func showsHostName(forGroupTitle title: String) -> Bool {
        title.isEmpty || (store.hosts.count > 1 && store.selectedHostId == nil)
    }

    private var needsConnectionNotice: Bool {
        !store.unhealthyHosts.isEmpty || !store.pendingOfflineActions.isEmpty
    }

    public var body: some View {
        let _ = store.language
        ScrollView {
            // 使用普通 VStack 承载顶层区块，避免双层 LazyVStack 嵌套在乐观更新回滚时触发文本几何缓存错位
            VStack(alignment: .leading, spacing: CompanionTheme.Spacing.md) {
                if isSearching {
                    searchField
                }

                if store.hosts.count > 1 {
                    InboxHostBar(store: store)
                        .padding(.vertical, -5)
                }

                if needsConnectionNotice {
                    connectionStatusLine
                        .padding(.horizontal, CompanionTheme.Spacing.md + 4)
                        .padding(.top, 2)
                }

                // 发现新版本时的克制一行轻提示（可按版本忽略，不打扰日常处理）
                if let checker = updateChecker, let update = checker.bannerUpdate {
                    updateNoticeBar(update, checker: checker)
                }

                // 主体：待拍板极简分组容器
                needsYouStream

                // 底部次要分区：进行中、其他工作组与已处理
                if secondarySectionCount > 0 {
                    secondaryCollapsedSections
                }
            }
            .padding(.bottom, CompanionTheme.Spacing.xl)
        }
        .background(CompanionTheme.groupedCanvas.ignoresSafeArea())
        .refreshable {
            await store.refreshAll()
        }
        .navigationTitle(L10n.t("inbox.title"))
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if !store.hosts.isEmpty {
                    Button {
                        isSearching ? closeSearch() : openSearch()
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(CompanionTheme.inkPrimary)
                    }
                    .accessibilityLabel(L10n.t("common.search"))
                }

                Button(action: onOpenHosts) {
                    Image(systemName: "gearshape")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(CompanionTheme.inkPrimary)
                }
                .accessibilityLabel(L10n.t("web.manage_hosts"))
            }
        }
        .onAppear {
            if !store.searchQuery.isEmpty { isSearching = true }
        }
    }

    // MARK: - Search

    private var searchField: some View {
        HStack(spacing: 12) {
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline)
                    .foregroundStyle(CompanionTheme.inkTertiary)
                TextField(L10n.t("common.search"), text: $store.searchQuery)
                    .font(.body)
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .focused($isSearchFocused)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(CompanionTheme.groupedSurface)
            )

            Button(L10n.t("common.cancel"), action: closeSearch)
                .font(.body)
                .foregroundStyle(CompanionTheme.inkPrimary)
                .buttonStyle(.plain)
        }
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    private func openSearch() {
        withAnimation(CompanionMotion.snappy) {
            isSearching = true
        }
        // 等输入框进入视图层级后再聚焦，否则键盘不会弹出。
        Task { @MainActor in
            isSearchFocused = true
        }
    }

    private func closeSearch() {
        isSearchFocused = false
        withAnimation(CompanionMotion.snappy) {
            store.searchQuery = ""
            isSearching = false
        }
    }

    // MARK: - Top One-Line Connection Status

    private var connectionStatusLine: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(CompanionTheme.approvalAmber)
                .frame(width: 7, height: 7)

            if !store.unhealthyHosts.isEmpty {
                Button(action: onOpenHosts) {
                    Text(unhealthySummaryText)
                        .font(.footnote)
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
            } else {
                Text(L10n.f("inbox.queued_offline_count", store.pendingOfflineActions.count))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
                Button(L10n.t("common.retry")) {
                    Task { await store.flushOfflineQueue() }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(CompanionTheme.inkPrimary)
            }

            Spacer(minLength: 0)
        }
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
            if store.lastUpdatedAt == nil {
                ProgressView(L10n.t("connection.syncing"))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, CompanionTheme.Spacing.md)
            } else {
                CompanionEmptyStateView(
                    icon: "checkmark.circle",
                    title: store.searchQuery.isEmpty
                        ? L10n.t("inbox.empty_all_clear")
                        : L10n.t("inbox.empty_no_matches")
                )
                .padding(.top, CompanionTheme.Spacing.lg)
            }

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
                        showHostName: showsHostName(forGroupTitle: row.groupTitle),
                        isStaleRequester: store.staleRequesterItemIds.contains(row.id),
                        isDismissing: store.dismissingItemIds.contains(row.id),
                        showBottomDivider: row.id != lastRowId,
                        isSelected: isSplit && row.id == selectedRowId,
                        showsChevron: !isSplit,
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
                            if row.item.kind == .memberError {
                                if store.dismissMemberError(item: row.item) {
                                    CompanionHaptics.lightImpact()
                                }
                                return
                            }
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

    private var secondarySectionCount: Int {
        [!store.workingGroups.isEmpty, showsIdleGroupsInSecondary, !store.settledRows.isEmpty]
            .filter { $0 }
            .count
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

    /// 只有一类内容时直接显示它，不再多套一层「更多」。
    private var secondaryCollapsedSections: some View {
        let needsMoreRow = secondarySectionCount > 1
        return VStack(alignment: .leading, spacing: 0) {
            if needsMoreRow {
                collapsibleHeaderRow(title: L10n.t("inbox.more"), isExpanded: showMore) {
                    withAnimation(CompanionMotion.snappy) {
                        showMore.toggle()
                    }
                    CompanionHaptics.selection()
                }
            }

            if !needsMoreRow || showMore {
                VStack(alignment: .leading, spacing: 0) {
                    if needsMoreRow {
                        insetDivider(leading: CompanionTheme.Spacing.md)
                    }
                    secondarySections
                }
                .transition(.opacity)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                .fill(CompanionTheme.groupedSurface)
        )
        .clipShape(RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous))
        .padding(.horizontal, CompanionTheme.Spacing.md)
    }

    private var secondarySections: some View {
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
                                showHostName: showsHostName(forGroupTitle: row.groupTitle),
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
                        if showsHostName(forGroupTitle: group.title) {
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
        count: Int? = nil,
        isExpanded: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(count.map { "\(title) · \($0)" } ?? title)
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
                            if showsHostName(forGroupTitle: group.title) {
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
