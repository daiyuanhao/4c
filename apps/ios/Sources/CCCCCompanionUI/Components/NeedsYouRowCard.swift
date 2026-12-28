import CCCCCompanionCore
import SwiftUI

/// 极简平铺列表行（Apple Mail / Linear Inbox 风格）：
/// 去卡片化、无彩色大胶囊，仅保留三层核心信息：
/// 1. 左侧 6px 语义状态点 + 清晰高对比摘要（最多 2 行）；
/// 2. 错误行优先显示成员名，区分相同原因的告警；
/// 3. 审批行去掉行内允许/拒绝按钮，改为丝滑「右滑允许（绿）/ 左滑拒绝（红）」两段阈值手势快办，
///    轻滑停靠可点按钮或反悔，越阈值清脆触觉反馈松手直接提交；点整行仍进详情页保留完整操作。
public struct NeedsYouRowCard: View {
    @Environment(\.locale) private var locale
    let row: InboxRowModel
    let isSettled: Bool
    let showHostName: Bool
    let isStaleRequester: Bool
    let isDismissing: Bool
    let showBottomDivider: Bool
    let isSelected: Bool
    let showsChevron: Bool
    let openSwipeRowId: Binding<String?>
    let previewSwipeOffset: CGFloat?
    let onTap: () -> Void
    let onApprove: () -> Void
    let onDeny: () -> Void
    let onSelectOption: (QuickOption) -> Void
    let onDismiss: (() -> Void)?

    @State private var swipeOffset: CGFloat = 0
    @State private var dragStartOffset: CGFloat = 0
    @State private var axisLock: ApprovalSwipeAxisLock = .undecided
    @State private var lastArmedAction: ApprovalSwipeAction?
    @State private var isDraggingHorizontally: Bool = false

    public init(
        row: InboxRowModel,
        isSettled: Bool = false,
        showHostName: Bool = true,
        isStaleRequester: Bool = false,
        isDismissing: Bool = false,
        showBottomDivider: Bool = false,
        isSelected: Bool = false,
        showsChevron: Bool = true,
        openSwipeRowId: Binding<String?> = .constant(nil),
        previewSwipeOffset: CGFloat? = nil,
        onTap: @escaping () -> Void,
        onApprove: @escaping () -> Void,
        onDeny: @escaping () -> Void,
        onSelectOption: @escaping (QuickOption) -> Void,
        onDismiss: (() -> Void)? = nil
    ) {
        self.row = row
        self.isSettled = isSettled
        self.showHostName = showHostName
        self.isStaleRequester = isStaleRequester
        self.isDismissing = isDismissing
        self.showBottomDivider = showBottomDivider
        self.isSelected = isSelected
        self.showsChevron = showsChevron
        self.openSwipeRowId = openSwipeRowId
        self.previewSwipeOffset = previewSwipeOffset
        self.onTap = onTap
        self.onApprove = onApprove
        self.onDeny = onDeny
        self.onSelectOption = onSelectOption
        self.onDismiss = onDismiss
    }

    private var canSwipeApprove: Bool {
        !isSettled
            && !row.item.isResolved
            && !isStaleRequester
            && row.item.kind == .waitingApproval
    }

    private var canDismissRequest: Bool {
        !isSettled
            && !row.item.isResolved
            && row.item.kind == .waitingReply
            && (row.item.sourceEventId?.isEmpty == false)
            && onDismiss != nil
    }

    private var showsQuickChoices: Bool {
        guard !isSettled && !row.item.isResolved else { return false }
        return row.item.kind == .waitingReply && !row.item.quickOptions.isEmpty
    }

    private var showsInlineActions: Bool {
        guard !isSettled && !row.item.isResolved else { return false }
        if isStaleRequester && canDismissRequest {
            return true
        }
        return showsQuickChoices
    }

    private var effectiveOffset: CGFloat {
        if let previewSwipeOffset, canSwipeApprove {
            return previewSwipeOffset
        }
        return canSwipeApprove ? swipeOffset : 0
    }

    private var armedAction: ApprovalSwipeAction? {
        ApprovalSwipeStateMachine.activeCommitAction(for: Double(effectiveOffset))
    }

    private var statusDotColor: Color {
        if isSettled || row.item.isResolved {
            return CompanionTheme.inkTertiary.opacity(0.45)
        }
        if isStaleRequester {
            return CompanionTheme.approvalAmber
        }
        return CompanionTheme.tint(for: row.item.kind)
    }

    private var metadataLine: String {
        var parts: [String] = []
        if row.item.kind == .memberError, !row.item.actorId.isEmpty {
            parts.append(row.item.actorId)
        }
        if showHostName {
            parts.append(row.hostName)
        }
        if !row.groupTitle.isEmpty {
            parts.append(row.groupTitle)
        }
        parts.append(CompactRelativeTime.string(from: row.item.since))
        return parts.joined(separator: " · ")
    }

    public var body: some View {
        let _ = locale
        HStack(spacing: 0) {
            rowForeground
            if row.item.kind == .memberError, !row.item.isResolved, !isSettled, let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark.circle")
                        .font(.title3)
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.t("action.dismiss_alert"))
                .accessibilityValue(row.item.actorId)
                .padding(.trailing, 6)
            }
        }
        .background(isSelected ? CompanionTheme.subtleFill : CompanionTheme.groupedSurface)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .offset(x: effectiveOffset)
        .simultaneousGesture(approvalSwipeGesture)
        .background {
            if canSwipeApprove && abs(effectiveOffset) > 0.5 {
                swipeActionBackdrop
            }
        }
        .clipped()
        .onChange(of: openSwipeRowId.wrappedValue) { _, newOpenId in
            if newOpenId != row.id && swipeOffset != 0 {
                withAnimation(CompanionMotion.snappy) {
                    swipeOffset = 0
                }
            }
        }
        .accessibilityAction(named: L10n.t("action.approve")) {
            if canSwipeApprove {
                onApprove()
            }
        }
        .accessibilityAction(named: L10n.t("action.deny")) {
            if canSwipeApprove {
                onDeny()
            }
        }
    }

    // MARK: - Swipe Action Backdrop

    @ViewBuilder
    private var swipeActionBackdrop: some View {
        let isApproving = effectiveOffset > 0
        let isArmed = armedAction != nil
        let revealedWidth = max(CGFloat(ApprovalSwipeStateMachine.revealWidth), abs(effectiveOffset))
        let fillColor = isApproving ? CompanionTheme.settledEmerald : CompanionTheme.errorCrimson
        let iconName = isApproving
            ? (isArmed ? "checkmark.circle.fill" : "checkmark")
            : (isArmed ? "xmark.circle.fill" : "xmark")
        let labelText = L10n.t(isApproving ? "action.approve" : "action.deny")

        ZStack(alignment: isApproving ? .leading : .trailing) {
            fillColor

            Button {
                commitAction(isApproving ? .approve : .deny)
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: iconName)
                        .font(.system(size: isArmed ? 18 : 15, weight: .semibold))
                        .scaleEffect(isArmed ? 1.12 : 1.0)
                    Text(labelText)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(.white)
                .frame(width: min(revealedWidth, 118))
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .animation(CompanionMotion.quick, value: isArmed)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Foreground Row Content

    private var rowForeground: some View {
        HStack(alignment: .top, spacing: 12) {
            Circle()
                .fill(statusDotColor)
                .frame(width: 6, height: 6)
                .padding(.top, 8)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.item.displaySummary)
                            .font(isSettled ? .subheadline : .body.weight(.medium))
                            .foregroundStyle(
                                isSettled ? CompanionTheme.inkSecondary : CompanionTheme.inkPrimary
                            )
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 5) {
                            Text(metadataLine)
                                .font(.caption)
                                .foregroundStyle(CompanionTheme.inkTertiary)
                                .lineLimit(1)

                            if row.hasPendingOfflineAction {
                                Image(systemName: "clock.arrow.circlepath")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(CompanionTheme.approvalAmber)
                                    .accessibilityLabel(L10n.t("inbox.queued_offline_a11y"))
                            }

                            if row.hasDraft && !isSettled {
                                Image(systemName: "pencil.line")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(CompanionTheme.inkSecondary)
                                    .accessibilityLabel(L10n.t("inbox.draft_a11y"))
                            }
                        }
                    }

                    Spacer(minLength: 4)

                    if showsChevron && !showsInlineActions && !(row.item.kind == .memberError && !isSettled) {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(CompanionTheme.inkTertiary.opacity(0.55))
                            .padding(.top, 5)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture(perform: handleRowTap)

                if isStaleRequester && canDismissRequest {
                    staleRequesterStrip
                        .padding(.top, 4)
                } else if showsQuickChoices {
                    QuickChoiceStrip(
                        item: row.item,
                        onApprove: onApprove,
                        onDeny: onDeny,
                        onSelectOption: onSelectOption,
                        onOpenReply: handleRowTap
                    )
                    .padding(.top, 4)
                }
            }
        }
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .padding(.vertical, isSettled ? 11 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture {
            if !showsInlineActions {
                handleRowTap()
            }
        }
        .overlay(alignment: .bottom) {
            if showBottomDivider && abs(effectiveOffset) < 0.5 {
                Rectangle()
                    .fill(CompanionTheme.hairline)
                    .frame(height: 0.5)
                    .padding(.leading, 34)
            }
        }
        .contextMenu {
            if canSwipeApprove {
                Button(action: onApprove) {
                    Label(L10n.t("action.approve"), systemImage: "checkmark.circle")
                }
                Button(role: .destructive, action: onDeny) {
                    Label(L10n.t("action.deny"), systemImage: "xmark.circle")
                }
            }
            if canDismissRequest, let onDismiss {
                Button(role: .destructive, action: onDismiss) {
                    Label(L10n.t("action.dismiss_request"), systemImage: "xmark.circle")
                }
            }
        }
    }

    // MARK: - Gesture & Actions

    private var approvalSwipeGesture: some Gesture {
        DragGesture(minimumDistance: 12, coordinateSpace: .local)
            .onChanged { value in
                guard canSwipeApprove else { return }
                if axisLock == .undecided {
                    let resolved = ApprovalSwipeStateMachine.resolveAxisLock(
                        translationWidth: Double(value.translation.width),
                        translationHeight: Double(value.translation.height)
                    )
                    axisLock = resolved
                    if resolved == .horizontal {
                        isDraggingHorizontally = true
                        dragStartOffset = swipeOffset
                        if openSwipeRowId.wrappedValue != row.id {
                            openSwipeRowId.wrappedValue = row.id
                        }
                    }
                }
                guard axisLock == .horizontal else { return }

                let nextOffset = ApprovalSwipeStateMachine.dampedOffset(
                    baseOffset: Double(dragStartOffset),
                    translationX: Double(value.translation.width)
                )
                swipeOffset = CGFloat(nextOffset)

                let nextArmed = ApprovalSwipeStateMachine.activeCommitAction(for: nextOffset)
                if nextArmed != lastArmedAction {
                    if nextArmed != nil {
                        CompanionHaptics.mediumImpact()
                    }
                    lastArmedAction = nextArmed
                }
            }
            .onEnded { _ in
                defer {
                    axisLock = .undecided
                    isDraggingHorizontally = false
                    lastArmedAction = nil
                }
                guard canSwipeApprove, isDraggingHorizontally else { return }

                switch ApprovalSwipeStateMachine.resolveEnd(offset: Double(swipeOffset)) {
                case .collapsed:
                    withAnimation(CompanionMotion.snappy) {
                        swipeOffset = 0
                    }
                    if openSwipeRowId.wrappedValue == row.id {
                        openSwipeRowId.wrappedValue = nil
                    }
                case .revealed(_, let restingOffset):
                    withAnimation(CompanionMotion.snappy) {
                        swipeOffset = CGFloat(restingOffset)
                    }
                    openSwipeRowId.wrappedValue = row.id
                case .committed(let action):
                    commitAction(action)
                }
            }
    }

    private func handleRowTap() {
        if swipeOffset != 0 {
            withAnimation(CompanionMotion.snappy) {
                swipeOffset = 0
            }
            if openSwipeRowId.wrappedValue == row.id {
                openSwipeRowId.wrappedValue = nil
            }
            return
        }
        if openSwipeRowId.wrappedValue != nil {
            openSwipeRowId.wrappedValue = nil
        }
        onTap()
    }

    private func commitAction(_ action: ApprovalSwipeAction) {
        withAnimation(CompanionMotion.snappy) {
            swipeOffset = 0
        }
        if openSwipeRowId.wrappedValue == row.id {
            openSwipeRowId.wrappedValue = nil
        }
        switch action {
        case .approve:
            onApprove()
        case .deny:
            onDeny()
        }
    }

    private var staleRequesterStrip: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.t("detail.stale_requester_hint"))
                .font(.caption)
                .foregroundStyle(CompanionTheme.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if let onDismiss {
                Button(action: onDismiss) {
                    HStack(spacing: 6) {
                        if isDismissing {
                            ProgressView()
                                .controlSize(.mini)
                                .tint(CompanionTheme.errorCrimson)
                        }
                        Text(
                            isDismissing
                                ? L10n.t("action.dismissing_request")
                                : L10n.t("action.dismiss_request")
                        )
                        .font(.footnote.weight(.semibold))
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .foregroundStyle(CompanionTheme.errorCrimson)
                    .background(
                        Capsule()
                            .fill(CompanionTheme.errorCrimson.opacity(0.10))
                    )
                }
                .disabled(isDismissing)
                .buttonStyle(TactileButtonStyle())
            }
        }
    }
}
