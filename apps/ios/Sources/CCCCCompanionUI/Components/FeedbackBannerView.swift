import CCCCCompanionCore
import SwiftUI

/// 全局统一瞬时反馈胶囊：
/// 同时供根视图、`ActionDetailSheet` 与 `GroupChatSheet` 复用，避免模态弹窗遮挡发送报错或离线排队提示。
public struct FeedbackBannerView: View {
    let banner: FeedbackBanner
    let onDismiss: () -> Void

    public init(banner: FeedbackBanner, onDismiss: @escaping () -> Void) {
        self.banner = banner
        self.onDismiss = onDismiss
    }

    public var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Circle()
                .fill(toneColor(banner.tone))
                .frame(width: 7, height: 7)
            Text(banner.message)
                .font(.footnote.weight(.medium))
                .foregroundStyle(CompanionTheme.inkInverse)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(CompanionTheme.accentCharcoal)
                .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
        )
        .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .onTapGesture(perform: onDismiss)
    }

    private func toneColor(_ tone: FeedbackBanner.Tone) -> Color {
        switch tone {
        case .neutral: return CompanionTheme.inkInverse.opacity(0.75)
        case .success: return CompanionTheme.settledEmerald
        case .warning: return CompanionTheme.approvalAmber
        case .error: return CompanionTheme.errorCrimson
        }
    }
}
