import CCCCCompanionCore
import SwiftUI

enum CompanionPage: Hashable {
    case workspace
    case chet
    case inbox
}

/// iPhone 底部的页面切换胶囊：工作台、Chet 与待处理。长按「工作台」打开工作台菜单。
///
/// 有多台主机时，「工作台」直接写当前主机的名字：再点一次，胶囊向上展开成主机列表；左右滑动换到相邻主机。
struct PageCapsule<WorkspaceMenu: View>: View {
    @Binding var page: CompanionPage
    @Binding var isExpanded: Bool
    let store: CompanionStore
    let activeHostId: String?
    let onSwitchHost: (HostRecord) -> Void
    let onOpenHosts: () -> Void
    @ViewBuilder let workspaceMenu: WorkspaceMenu

    @Namespace private var selection
    @State private var dragOffset: CGFloat = 0
    @State private var enterEdge: Edge = .trailing
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var hosts: [HostRecord] {
        store.hosts.filter(\.supportsWebWorkspace)
    }

    private var activeHost: HostRecord? {
        hosts.first { $0.hostId == activeHostId } ?? hosts.first
    }

    private var hasMultipleHosts: Bool { hosts.count > 1 }

    var body: some View {
        VStack(spacing: 0) {
            if hasMultipleHosts {
                // 按固定尺寸排好，再随高度露出来，途中不会和底栏叠字
                ZStack {
                    if isExpanded {
                        hostList.transition(.opacity)
                    }
                }
                .frame(width: listWidth, height: listHeight)
                .frame(width: isExpanded ? listWidth : 0, height: isExpanded ? listHeight : 0, alignment: .top)
                .clipped()
            }
            bar
        }
        .buttonStyle(.plain)
        .padding(PageCapsuleMetrics.inset)
        .frame(width: isExpanded ? PageCapsuleMetrics.expandedWidth : nil)
        .modifier(CapsuleGlass(cornerRadius: isExpanded ? 24 : PageCapsuleMetrics.height / 2))
        .accessibilityAction(.escape) { setExpanded(false) }
    }

    private var listWidth: CGFloat {
        PageCapsuleMetrics.expandedWidth - PageCapsuleMetrics.inset * 2
    }

    private var rowsHeight: CGFloat {
        // 主机太多时露出半行，提示还能往上滑
        let visible = min(CGFloat(hosts.count), CGFloat(PageCapsuleMetrics.maxVisibleHosts) + 0.5)
        return visible * PageCapsuleMetrics.rowHeight
    }

    private var listHeight: CGFloat {
        rowsHeight + PageCapsuleMetrics.rowHeight + 13
    }

    // MARK: - Bar

    private var bar: some View {
        HStack(spacing: 0) {
            Menu {
                workspaceMenu
            } label: {
                segment(.workspace) {
                    // 展开后列表里已有名字，底栏换回图标
                    if hasMultipleHosts, !isExpanded, let activeHost {
                        hostLabel(activeHost)
                            .transition(.opacity)
                    } else {
                        icon("bubble.left.and.bubble.right", for: .workspace)
                            .transition(.opacity)
                    }
                }
            } primaryAction: {
                if page == .workspace, hasMultipleHosts {
                    CompanionHaptics.selection()
                    setExpanded(!isExpanded)
                } else {
                    select(.workspace)
                }
            }
            .menuOrder(.fixed)
            .accessibilityLabel(L10n.t("web.workspace_tab"))
            .accessibilityValue(hasMultipleHosts ? activeHost?.displayName ?? "" : "")
            .accessibilityAddTraits(page == .workspace ? .isSelected : [])
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: step(1)
                case .decrement: step(-1)
                @unknown default: break
                }
            }

            #if os(iOS)
            Button { select(.chet) } label: {
                segment(.chet) {
                    Circle()
                        .fill(page == .chet ? CompanionTheme.inkPrimary : CompanionTheme.inkSecondary)
                        .frame(width: 20, height: 20)
                        .overlay {
                            HStack(spacing: 3) {
                                ForEach(0..<2) { _ in
                                    Capsule().fill(CompanionTheme.canvas).frame(width: 2.3, height: 5.2)
                                }
                            }
                        }
                }
            }
            .accessibilityLabel("Chet")
            .accessibilityIdentifier("page.chet")
            .accessibilityAddTraits(page == .chet ? .isSelected : [])
            #endif

            Button {
                select(.inbox)
            } label: {
                segment(.inbox) {
                    icon("tray", for: .inbox)
                        .overlay(alignment: .topTrailing) { badge }
                }
            }
            .accessibilityLabel(L10n.t("web.open_inbox"))
            .accessibilityValue(store.totalNeedsYouCount > 0 ? "\(store.totalNeedsYouCount)" : "")
            .accessibilityAddTraits(page == .inbox ? .isSelected : [])
        }
        .highPriorityGesture(hostSwipe, including: canSwipe ? .all : .subviews)
    }

    private func hostLabel(_ host: HostRecord) -> some View {
        HStack(spacing: 5) {
            Text(host.displayName)
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: 115)
                .fixedSize(horizontal: true, vertical: false)
                .id(host.hostId)
                .transition(reduceMotion ? .opacity : .push(from: enterEdge))
            if page == .workspace {
                Image(systemName: "chevron.up")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(CompanionTheme.inkTertiary)
            }
        }
        .foregroundStyle(page == .workspace ? CompanionTheme.inkPrimary : CompanionTheme.inkSecondary)
        .offset(x: dragOffset)
        .padding(.horizontal, 14)
        .clipShape(Capsule())
    }

    private func icon(_ name: String, for value: CompanionPage) -> some View {
        Image(systemName: name)
            .symbolVariant(page == value ? .fill : .none)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(page == value ? CompanionTheme.inkPrimary : CompanionTheme.inkTertiary)
    }

    @ViewBuilder
    private var badge: some View {
        let count = store.totalNeedsYouCount
        if count > 0 {
            Text(count > 99 ? "99+" : "\(count)")
                .font(.system(size: 10, weight: .bold).monospacedDigit())
                .foregroundStyle(.white)
                .padding(.horizontal, 4)
                .frame(minWidth: 15, minHeight: 15)
                .background(Capsule().fill(CompanionTheme.errorCrimson))
                .fixedSize()
                .offset(x: 10, y: -6)
        }
    }

    private func segment(_ value: CompanionPage, @ViewBuilder content: () -> some View) -> some View {
        content()
            .frame(minWidth: 58, maxWidth: isExpanded && value == .workspace ? .infinity : nil)
            .frame(height: PageCapsuleMetrics.height - PageCapsuleMetrics.inset * 2)
            .background {
                if page == value {
                    Capsule()
                        .fill(CompanionTheme.inkPrimary.opacity(0.06))
                        .matchedGeometryEffect(id: "selection", in: selection)
                }
            }
            .contentShape(Capsule())
            .geometryGroup()
    }

    // MARK: - Host list

    private var hostList: some View {
        VStack(spacing: 0) {
            if hosts.count > PageCapsuleMetrics.maxVisibleHosts {
                ScrollView { hostRows }
                    .frame(height: rowsHeight)
            } else {
                hostRows
            }

            Rectangle()
                .fill(CompanionTheme.hairline)
                .frame(height: 0.5)
                .padding(.horizontal, 14)
                .padding(.vertical, 3)

            Button {
                setExpanded(false)
                onOpenHosts()
            } label: {
                row {
                    Image(systemName: "gearshape")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(CompanionTheme.inkSecondary)
                } content: {
                    Text(L10n.t("web.manage_hosts"))
                    Spacer(minLength: 0)
                }
            }
            .padding(.bottom, 3)
        }
        .padding(.top, 3)
    }

    private var hostRows: some View {
        VStack(spacing: 0) {
            ForEach(hosts) { host in
                hostRow(host)
            }
        }
    }

    private func hostRow(_ host: HostRecord) -> some View {
        let isActive = host.hostId == activeHost?.hostId
        let state = store.connectionState(of: host)
        let status = HostStatusPresentation(host: host, state: state)
        let pending = store.needsYouCount(forHostId: host.hostId)
        let detail = !state.isHealthy
            ? status.label
            : pending > 0 ? "\(pending)" : nil
        return Button {
            switchTo(host)
        } label: {
            row {
                Circle()
                    .fill(status.dotColor)
                    .frame(width: 7, height: 7)
            } content: {
                Text(host.displayName)
                    .fontWeight(isActive ? .semibold : .regular)
                    .lineLimit(1)
                    .layoutPriority(1)
                Spacer(minLength: 8)
                if let detail {
                    Text(detail)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(CompanionTheme.inkTertiary)
                        .lineLimit(1)
                }
                Image(systemName: "checkmark")
                    .font(.system(size: 12, weight: .semibold))
                    .opacity(isActive ? 1 : 0)
            }
        }
        .accessibilityLabel(host.displayName)
        .accessibilityValue(
            [status.label, pending > 0 ? L10n.f("web.workspace_pending_count", pending) : nil]
                .compactMap { $0 }
                .joined(separator: ", ")
        )
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }

    private func row(
        @ViewBuilder leading: () -> some View,
        @ViewBuilder content: () -> some View
    ) -> some View {
        HStack(spacing: 10) {
            leading().frame(width: 16)
            content()
        }
        .font(.subheadline)
        .foregroundStyle(CompanionTheme.inkPrimary)
        .padding(.horizontal, 14)
        .frame(height: PageCapsuleMetrics.rowHeight)
        .contentShape(Rectangle())
    }

    // MARK: - Actions

    private var canSwipe: Bool {
        page == .workspace && hasMultipleHosts && !isExpanded
    }

    private var hostSwipe: some Gesture {
        DragGesture(minimumDistance: 10)
            .onChanged { value in
                let canMove = neighbor(value.translation.width < 0 ? 1 : -1) != nil
                dragOffset = value.translation.width * (canMove ? 0.5 : 0.15)
            }
            .onEnded { value in
                let distance = value.predictedEndTranslation.width
                if abs(distance) > 50 { step(distance < 0 ? 1 : -1) }
                withAnimation(reduceMotion ? nil : CompanionMotion.page) { dragOffset = 0 }
            }
    }

    private func neighbor(_ delta: Int) -> HostRecord? {
        guard let index = hosts.firstIndex(where: { $0.hostId == activeHost?.hostId }),
              hosts.indices.contains(index + delta)
        else { return nil }
        return hosts[index + delta]
    }

    private func step(_ delta: Int) {
        guard let host = neighbor(delta) else { return }
        switchTo(host)
    }

    private func switchTo(_ host: HostRecord) {
        let from = hosts.firstIndex { $0.hostId == activeHost?.hostId } ?? 0
        let to = hosts.firstIndex { $0.hostId == host.hostId } ?? 0
        CompanionHaptics.selection()
        enterEdge = to >= from ? .trailing : .leading
        withAnimation(reduceMotion ? nil : CompanionMotion.page) {
            isExpanded = false
            if from != to { onSwitchHost(host) }
        }
    }

    private func setExpanded(_ expanded: Bool) {
        withAnimation(reduceMotion ? nil : CompanionMotion.page) { isExpanded = expanded }
    }

    private func select(_ next: CompanionPage) {
        guard page != next else {
            setExpanded(false)
            return
        }
        CompanionHaptics.selection()
        withAnimation(reduceMotion ? nil : CompanionMotion.page) {
            isExpanded = false
            page = next
        }
    }
}

enum PageCapsuleMetrics {
    static let height: CGFloat = 40
    static let inset: CGFloat = 3
    static let expandedWidth: CGFloat = 288
    static let rowHeight: CGFloat = 44
    static let maxVisibleHosts = 6

    /// 胶囊在底部安全区之上额外占用的高度。有主屏幕指示条时，胶囊下半部分落在安全区内。
    static func clearance(bottomSafeArea: CGFloat) -> CGFloat {
        max(30, height + 8 - bottomSafeArea)
    }
}

private struct CapsuleGlass: ViewModifier {
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if #available(iOS 26.0, macOS 26.0, *) {
            content.clipShape(shape).glassEffect(.regular, in: shape)
        } else {
            content
                .background(.ultraThinMaterial, in: shape)
                .clipShape(shape)
                .overlay(shape.strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6))
        }
    }
}
