import CCCCCompanionCore
import SwiftUI

enum CompanionPage: Hashable {
    case workspace
    case inbox
}

/// iPhone 底部的页面切换胶囊：工作台与待处理。长按「工作台」打开工作台菜单。
struct PageCapsule<WorkspaceMenu: View>: View {
    @Binding var page: CompanionPage
    let needsYouCount: Int
    @ViewBuilder let workspaceMenu: WorkspaceMenu

    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 0) {
            Menu {
                workspaceMenu
            } label: {
                segment(.workspace, icon: "bubble.left.and.bubble.right")
            } primaryAction: {
                select(.workspace)
            }
            .menuOrder(.fixed)
            .accessibilityLabel(L10n.t("web.workspace_tab"))
            .accessibilityAddTraits(page == .workspace ? .isSelected : [])

            Button {
                select(.inbox)
            } label: {
                segment(.inbox, icon: "tray", badge: needsYouCount)
            }
            .accessibilityLabel(L10n.t("web.open_inbox"))
            .accessibilityValue(needsYouCount > 0 ? "\(needsYouCount)" : "")
            .accessibilityAddTraits(page == .inbox ? .isSelected : [])
        }
        .buttonStyle(.plain)
        .padding(PageCapsuleMetrics.inset)
        .modifier(CapsuleGlass())
    }

    private func select(_ next: CompanionPage) {
        guard page != next else { return }
        CompanionHaptics.selection()
        withAnimation(reduceMotion ? nil : CompanionMotion.page) { page = next }
    }

    private func segment(_ value: CompanionPage, icon: String, badge: Int = 0) -> some View {
        let isSelected = page == value
        return Image(systemName: icon)
            .symbolVariant(isSelected ? .fill : .none)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(isSelected ? CompanionTheme.inkPrimary : CompanionTheme.inkTertiary)
            .overlay(alignment: .topTrailing) {
                if badge > 0 {
                    Text(badge > 99 ? "99+" : "\(badge)")
                        .font(.system(size: 10, weight: .bold).monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 4)
                        .frame(minWidth: 15, minHeight: 15)
                        .background(Capsule().fill(CompanionTheme.errorCrimson))
                        .fixedSize()
                        .offset(x: 10, y: -6)
                }
            }
            .frame(width: 58, height: PageCapsuleMetrics.height - PageCapsuleMetrics.inset * 2)
            .background {
                if isSelected {
                    Capsule()
                        .fill(CompanionTheme.inkPrimary.opacity(0.06))
                        .matchedGeometryEffect(id: "selection", in: selection)
                }
            }
            .contentShape(Capsule())
    }
}

enum PageCapsuleMetrics {
    static let height: CGFloat = 40
    static let inset: CGFloat = 3

    /// 胶囊在底部安全区之上额外占用的高度。有主屏幕指示条时，胶囊下半部分落在安全区内。
    static func clearance(bottomSafeArea: CGFloat) -> CGFloat {
        max(30, height + 8 - bottomSafeArea)
    }
}

private struct CapsuleGlass: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, macOS 26.0, *) {
            content.glassEffect(.regular, in: Capsule())
        } else {
            content
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(CompanionTheme.hairline.opacity(0.9), lineWidth: 0.6))
        }
    }
}
