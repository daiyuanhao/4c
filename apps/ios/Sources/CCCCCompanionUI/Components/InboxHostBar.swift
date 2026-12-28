import CCCCCompanionCore
import SwiftUI

/// 标题下方的主机切换条：点一下只看这台主机的待办。只有一台主机时不出现。
struct InboxHostBar: View {
    @Bindable var store: CompanionStore

    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: CompanionTheme.Spacing.xxs) {
                    segment(nil, title: L10n.t("common.all"))
                    ForEach(store.hosts) { host in
                        segment(host, title: host.displayName)
                    }
                }
                .padding(.horizontal, CompanionTheme.Spacing.md)
            }
            .onChange(of: store.selectedHostId) { _, hostId in
                withAnimation(reduceMotion ? nil : CompanionMotion.snappy) {
                    proxy.scrollTo(hostId ?? "", anchor: .center)
                }
            }
        }
    }

    private func segment(_ host: HostRecord?, title: String) -> some View {
        let isSelected = store.selectedHostId == host?.hostId
        let pending = host.map { store.needsYouCount(forHostId: $0.hostId) } ?? 0
        let problem = host.flatMap(problemLabel)
        return Button {
            guard !isSelected else { return }
            CompanionHaptics.selection()
            withAnimation(reduceMotion ? nil : CompanionMotion.snappy) {
                store.selectedHostId = host?.hostId
            }
        } label: {
            HStack(spacing: 6) {
                if problem != nil {
                    Circle()
                        .fill(CompanionTheme.approvalAmber)
                        .frame(width: 6, height: 6)
                }
                Text(title)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 180)
                    .fixedSize(horizontal: true, vertical: false)
                if pending > 0 {
                    Text("\(pending)")
                        .monospacedDigit()
                        .foregroundStyle(CompanionTheme.inkTertiary)
                }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(isSelected ? CompanionTheme.inkPrimary : CompanionTheme.inkSecondary)
            .padding(.horizontal, 14)
            .frame(height: 34)
            .background {
                if isSelected {
                    Capsule()
                        .fill(CompanionTheme.groupedSurface)
                        .matchedGeometryEffect(id: "selection", in: selection)
                }
            }
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(host?.hostId ?? "")
        .accessibilityLabel(title)
        .accessibilityValue(
            [problem, pending > 0 ? L10n.f("web.workspace_pending_count", pending) : nil]
                .compactMap { $0 }
                .joined(separator: ", ")
        )
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func problemLabel(_ host: HostRecord) -> String? {
        let state = store.connectionState(of: host)
        return state.isHealthy ? nil : HostStatusPresentation(host: host, state: state).label
    }
}
