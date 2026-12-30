import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit

private struct CoverSource: Equatable, Sendable {
    let hostId: String
    let scheme: SolarColorScheme
    let scale: CGFloat

    // A missing snapshot is a normal cold start. Do not retry from every layout pass.
    func load() async -> UIImage? {
        await Task.detached(priority: .userInitiated) { () -> UIImage? in
            guard let data = WebWorkspaceSnapshotStore().load(hostId: hostId, scheme: scheme),
                  let image = UIImage(data: data, scale: scale) else { return nil }
            return image.preparingForDisplay() ?? image
        }.value
    }
}

extension UIImage {
    /// 整张透明或同一个颜色，说明网页当时没有画出内容。
    var isBlank: Bool {
        let side = 32
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        guard let cgImage, let context = CGContext(
            data: &pixels,
            width: side,
            height: side,
            bitsPerComponent: 8,
            bytesPerRow: side * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return true }
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: side, height: side))
        return stride(from: 0, to: pixels.count, by: 4).allSatisfy { offset in
            (0..<4).allSatisfy { abs(Int(pixels[offset + $0]) - Int(pixels[$0])) <= 2 }
        }
    }
}
#endif

/// 网页画出首屏之前的占位：有上次画面就铺上，没有则画出页面的大致结构。
struct WebWorkspaceCover: View {
    let host: HostRecord
    /// 待处理已在左侧常驻时为空，不再给出入口。
    let onOpenInbox: (() -> Void)?
    let onRetry: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @State private var isSlow = false
    @State private var attempt = 0
    #if os(iOS)
    @State private var cover: (source: CoverSource, image: UIImage)?
    private var source: CoverSource {
        CoverSource(hostId: host.hostId, scheme: colorScheme == .dark ? .dark : .light, scale: displayScale)
    }
    #endif

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .top) {
                CompanionTheme.webChrome
                #if os(iOS)
                if let image = snapshot(fitting: proxy.size) {
                    Image(uiImage: image)
                        .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
                        .clipped()
                } else {
                    WebWorkspaceSkeleton()
                }
                #else
                WebWorkspaceSkeleton()
                #endif
            }
            .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) {
            if isSlow {
                slowNotice
                    .padding(.horizontal, CompanionTheme.Spacing.md)
                    .padding(.bottom, WebWorkspaceSkeleton.composerHeight + CompanionTheme.Spacing.lg)
                    .transition(.opacity.combined(with: .offset(y: 8)))
            }
        }
        .animation(CompanionMotion.smooth, value: isSlow)
        .task(id: attempt) {
            try? await Task.sleep(for: WebWorkspacePaintGate.slowNotice)
            guard !Task.isCancelled else { return }
            isSlow = true
        }
        #if os(iOS)
        .task(id: source) {
            let request = source
            let image = await request.load()
            guard !Task.isCancelled else { return }
            cover = image.map { (request, $0) }
        }
        .onDisappear { cover = nil }
        #endif
    }

    #if os(iOS)
    /// 转屏、分屏或折叠后宽度变了，旧画面会对不上，改用骨架。
    private func snapshot(fitting size: CGSize) -> UIImage? {
        guard let cover, cover.source == source,
              abs(cover.image.size.width - size.width) < 1, abs(cover.image.size.height - size.height) < 60
        else { return nil }
        return cover.image
    }
    #endif

    private var slowNotice: some View {
        HStack(spacing: CompanionTheme.Spacing.sm) {
            Text(L10n.f("web.connecting_to_host", host.displayName))
                .foregroundStyle(CompanionTheme.inkSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
            if let onOpenInbox {
                noticeButton("web.connecting_open_inbox", action: onOpenInbox)
            }
            noticeButton("web.connecting_retry") {
                isSlow = false
                attempt += 1
                onRetry()
            }
        }
        .font(.footnote)
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .background(.regularMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(CompanionTheme.hairline, lineWidth: 0.6))
    }

    private func noticeButton(_ key: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(L10n.t(key))
                .fontWeight(.semibold)
                .foregroundStyle(CompanionTheme.inkPrimary)
                .fixedSize()
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(TactileButtonStyle())
    }
}

/// 与网页对话页同样的布局：顶栏、几条消息、底部输入框。
struct WebWorkspaceSkeleton: View {
    static let composerHeight: CGFloat = 88

    /// 每条消息各行文字占可用宽度的比例。
    private static let messages: [[CGFloat]] = [[0.62], [0.86, 0.48], [0.54], [0.78, 0.66]]

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 20) {
                bar(width: 18, height: 14)
                bar(width: 18, height: 14)
                bar(width: 92, height: 12)
                Spacer()
                bar(width: 18, height: 14)
                bar(width: 18, height: 14)
            }
            .padding(.horizontal, 18)
            .frame(height: 48)
            .overlay(alignment: .bottom) {
                CompanionTheme.webPlaceholder.frame(height: 0.5)
            }

            GeometryReader { proxy in
                VStack(alignment: .leading, spacing: 34) {
                    ForEach(Self.messages.indices, id: \.self) { index in
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 8) {
                                bar(width: 20, height: 20)
                                bar(width: 64, height: 10)
                            }
                            ForEach(Self.messages[index].indices, id: \.self) { line in
                                bar(width: min(proxy.size.width, 640) * Self.messages[index][line], height: 12)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 24)
            .clipped()

            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(CompanionTheme.webPlaceholder, lineWidth: 1)
                .overlay(alignment: .topLeading) {
                    bar(width: 84, height: 12).padding(16)
                }
                .frame(height: Self.composerHeight)
                .padding(.horizontal, 8)
                .padding(.bottom, 8)
        }
    }

    private func bar(width: CGFloat, height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: min(height / 2, 6))
            .fill(CompanionTheme.webPlaceholder)
            .frame(width: width, height: height)
    }
}
