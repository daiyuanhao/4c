import CCCCCompanionCore
import SwiftUI

/// 宽屏左栏的共用尺寸与分隔线。
enum InboxSidebar {
    static func width(in containerWidth: CGFloat) -> CGFloat {
        containerWidth >= 1000 ? 380 : 320
    }

    static var divider: some View {
        Rectangle()
            .fill(CompanionTheme.hairline)
            .frame(width: 0.5)
            .ignoresSafeArea()
    }
}

/// 未接入 Web 工作台时的宽屏左右分栏：左侧待处理列表，右侧直接处理选中项。
/// 窄屏只保留列表，详情由调用方以 Sheet 呈现，折叠 / 展开时列表状态不丢。
struct InboxSplitView<Inbox: View>: View {
    @Bindable var store: CompanionStore
    let isWide: Bool
    @Binding var selectedRow: InboxRowModel?
    @Binding var selectedGroup: GroupSummary?
    let onOpenGroupChat: (InboxRowModel, GroupSummary) -> Void
    @ViewBuilder let inbox: () -> Inbox

    @State private var containerWidth: CGFloat = 0

    var body: some View {
        // 不用 NavigationSplitView：宽屏收窄后它会丢掉左栏右上角的按钮。
        // 左栏始终是同一个导航栈，折叠 / 展开时滚动位置和展开状态都保留。
        HStack(spacing: 0) {
            NavigationStack {
                inbox()
            }
            .frame(maxWidth: isWide ? InboxSidebar.width(in: containerWidth) : .infinity)

            if isWide {
                InboxSidebar.divider

                ZStack {
                    CompanionTheme.canvas.ignoresSafeArea()
                    detail
                }
                .frame(maxWidth: .infinity)
                .animation(CompanionMotion.quick, value: selectedRow?.id)
                .animation(CompanionMotion.quick, value: selectedGroup?.id)
            }
        }
        .background(CompanionTheme.groupedCanvas.ignoresSafeArea())
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { containerWidth = $0 }
    }

    @ViewBuilder
    private var detail: some View {
        if let group = selectedGroup {
            GroupChatSheet(group: group, store: store, onClose: { selectedGroup = nil })
                .id(group.id)
                .transition(.opacity)
        } else if let row = selectedRow {
            ActionDetailSheet(
                row: row,
                store: store,
                onOpenGroupChat: { onOpenGroupChat(row, $0) },
                onClose: { close(row) }
            )
            // 在列表里滑动处理、或被其他设备处理后，右侧不留过期的操作按钮
            .onChange(of: store.isAwaitingUser(itemId: row.id)) { _, isAwaiting in
                if !isAwaiting && row.item.kind != .doneUnread {
                    close(row)
                }
            }
            .id(row.id)
            .transition(.opacity)
        } else {
            CompanionEmptyStateView(icon: "tray", title: L10n.t("inbox.select_item"))
                .transition(.opacity)
        }
    }

    /// 提交是异步的：完成时用户可能已选了别的条目，只关闭自己那一条。
    private func close(_ row: InboxRowModel) {
        if selectedRow?.id == row.id {
            selectedRow = nil
        }
    }
}
