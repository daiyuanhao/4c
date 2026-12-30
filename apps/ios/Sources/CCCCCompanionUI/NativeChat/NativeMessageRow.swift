#if os(iOS)
import CCCCCompanionCore
import ImageIO
import SwiftUI

struct NativeMessageRow: View {
    let message: WorkspaceMessage
    let store: NativeChatStore
    let composer: NativeComposerState
    let highlighted: Bool
    let maxUserWidth: CGFloat
    private var mine: Bool { message.isMine(store.handle) }
    private var actor: WorkspaceActor? { store.actors.first { $0.id == message.by } }
    private var sender: String {
        let name = message.chatData.chatString("sender_title")
        return name.isEmpty ? store.name(message.by) : name
    }
    private var unsent: ChatSubmission? {
        guard message.chatData["_optimistic"]?.boolValue == true else { return nil }
        return store.submissions.first { $0.id == message.clientID }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if mine { Spacer(minLength: 38) }
            else {
                let runtime = message.chatData.chatString("sender_runtime")
                NativeActorAvatar(badge: badge, runtime: runtime.isEmpty ? actor?.runtime : runtime,
                                  title: sender, size: 28)
            }
            VStack(alignment: mine ? .trailing : .leading, spacing: 5) {
                if !mine {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text(sender).font(.subheadline.weight(.semibold)).lineLimit(1)
                        if !message.targets.isEmpty && message.targets != ["user"] {
                            Text("→ " + message.targets.prefix(3).map(store.name).joined(separator: ", "))
                                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
                content
                    .contentShape(Rectangle())
                    .contextMenu { actions }
                HStack(spacing: 6) {
                    if let pending = unsent {
                        if pending.failed {
                            Button(chatText("chat.resend"), systemImage: "arrow.clockwise") { store.retry(pending) }
                                .foregroundStyle(ChatPalette.danger)
                            Button(chatText("common.delete"), role: .destructive) { store.remove(pending) }
                        } else {
                            ProgressView().controlSize(.mini)
                            Text(chatText(pending.files.isEmpty ? "chat.sending" : "chat.uploading"))
                        }
                    } else {
                        if let date = ISO8601DateParser.parse(message.timestamp) {
                            Text(date, style: .time).monospacedDigit()
                        }
                        if mine {
                            if !message.targets.isEmpty {
                                Text(message.targets.map(store.name).joined(separator: ", ")).lineLimit(1)
                            }
                            Image(systemName: "checkmark").font(.caption2.weight(.semibold))
                        }
                    }
                }
                .font(.caption2).foregroundStyle(ChatPalette.inkTertiary).buttonStyle(.borderless)
            }
            .frame(maxWidth: mine ? maxUserWidth : .infinity, alignment: mine ? .trailing : .leading)
            if !mine { Spacer(minLength: 6) }
        }
        .padding(.vertical, 5)
        .padding(.horizontal, 4)
        .background(highlighted ? ChatPalette.warningTint : Color.clear,
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .animation(.easeOut(duration: 0.22), value: highlighted)
        .accessibilityIdentifier("native.message." + message.id)
    }

    private var badge: NativeAvatarBadge? {
        guard let b = message.chatData["sender_avatar_badge"] ?? actor?.raw["avatar_badge"],
              !b.chatString("text").isEmpty else { return nil }
        let color = NativeAvatarBadgeColor(rawValue: b.chatString("color")) ?? .defaultColor(for: message.by)
        return NativeAvatarBadge(text: b.chatString("text"), color: color)
    }

    @ViewBuilder private var content: some View {
        if mine {
            bodyParts.padding(.horizontal, 13).padding(.vertical, 10)
                .foregroundStyle(ChatPalette.userBubbleInk)
                .nativeUserMessageBubble()
        } else {
            bodyParts.foregroundStyle(ChatPalette.inkPrimary)
                .nativeAssistantMessageSurface()
        }
    }

    private var bodyParts: some View {
        VStack(alignment: .leading, spacing: 9) {
            if let source = message.replyTo, !source.isEmpty {
                Button { Task { await store.jump(to: source) } } label: {
                    HStack(spacing: 8) {
                        Capsule().fill(ChatPalette.focusHairline).frame(width: 3)
                        Text(message.quoted.isEmpty ? chatText("chat.original") : message.quoted)
                            .font(.subheadline).foregroundStyle(ChatPalette.inkSecondary)
                            .lineLimit(3).multilineTextAlignment(.leading)
                    }.fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(.plain)
            }
            if !message.text.isEmpty { NativeMessageText(text: message.text, cache: store.cache) }
            ForEach(Array(message.attachments.enumerated()), id: \.offset) { _, raw in
                if let file = NativeBlob(raw) {
                    ChatFileCard(file: file, store: store).id(file.id)
                } else {
                    Label(raw.chatString("title").isEmpty ? chatText("chat.removed") : raw.chatString("title"),
                          systemImage: "doc.badge.ellipsis").font(.caption).foregroundStyle(.secondary)
                }
            }
            if let unsent {
                ForEach(unsent.files) { file in
                    Label(file.name, systemImage: "paperclip").font(.caption).lineLimit(1)
                }
            }
        }.tint(ChatPalette.link)
    }

    @ViewBuilder private var actions: some View {
        if !message.text.isEmpty {
            Button(chatText("chat.copy"), systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
        }
        if unsent == nil && !store.readOnly {
            Button(chatText("chat.reply"), systemImage: "arrowshape.turn.up.left") {
                composer.quote(message, name: sender)
            }
            if store.canBranch(message) {
                Button(chatText("avatar.create"), systemImage: "arrow.triangle.branch") {
                    store.branchEventID = message.id
                }
            }
        }
    }
}

private enum ChatBlock: Sendable {
    case text(AttributedString)
    case code(String, String)

    static func parse(_ source: String) async -> [Self] {
        var parts: [Self] = []
        var lines: [String] = []
        var language: String?
        func flush() {
            let text = lines.joined(separator: "\n")
            lines.removeAll(keepingCapacity: true)
            if let language { parts.append(.code(language, text)); return }
            guard !text.isEmpty else { return }
            let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
            let formatted = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
            parts.append(.text(formatted))
        }
        for row in source.components(separatedBy: "\n") {
            if Task.isCancelled { return [] }
            let trimmed = row.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("~~~") || trimmed.hasPrefix("\u{60}\u{60}\u{60}") {
                flush()
                language = language == nil ? String(trimmed.dropFirst(3).prefix(40)) : nil
            } else { lines.append(row) }
        }
        if !lines.isEmpty { flush() }
        return parts
    }
}

/// Caches live only as long as this authenticated conversation.
@MainActor
final class ChatRenderCache {
    private final class Blocks: NSObject {
        let value: [ChatBlock]
        init(_ value: [ChatBlock]) { self.value = value }
    }

    private let rich = NSCache<NSString, Blocks>()
    let images = NSCache<NSString, UIImage>()

    init() {
        rich.countLimit = 240
        rich.totalCostLimit = 4 * 1024 * 1024
        images.countLimit = 48
        images.totalCostLimit = 24 * 1024 * 1024
    }

    fileprivate func blocks(_ text: String) async -> [ChatBlock] {
        let key = text as NSString
        if let cached = rich.object(forKey: key) { return cached.value }
        let result = await ChatBlock.parse(text)
        if !Task.isCancelled && !result.isEmpty {
            rich.setObject(Blocks(result), forKey: key, cost: max(text.utf8.count * 4, 64))
        }
        return result
    }

    func clear() {
        rich.removeAllObjects()
        images.removeAllObjects()
    }
}

private struct NativeMessageText: View {
    let text: String
    let cache: ChatRenderCache
    @State private var rendered: [ChatBlock] = []
    @State private var original: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if original != text || rendered.isEmpty { Text(verbatim: text).textSelection(.enabled) }
            else {
                ForEach(Array(rendered.enumerated()), id: \.offset) { _, part in
                    switch part {
                    case .text(let value):
                        Text(value).textSelection(.enabled)
                    case .code(let language, let source):
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text(language).font(.caption.monospaced()).foregroundStyle(.secondary)
                                Spacer()
                                Button { UIPasteboard.general.string = source } label: {
                                    Image(systemName: "doc.on.doc").frame(width: 30, height: 26)
                                }.accessibilityLabel(chatText("chat.copyCode")).buttonStyle(.plain)
                            }
                            ScrollView(.horizontal) {
                                Text(verbatim: source).font(.system(.footnote, design: .monospaced))
                                    .foregroundStyle(ChatPalette.codeInk).textSelection(.enabled)
                                    .fixedSize(horizontal: true, vertical: true)
                            }
                        }.padding(10).background(ChatPalette.codeBlockFill, in: RoundedRectangle(cornerRadius: 10))
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .environment(\.openURL, OpenURLAction { url in
            guard ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? ""),
                  url.user == nil, url.password == nil else { return .discarded }
            return .systemAction
        })
        .task(id: text) {
            let parts = await cache.blocks(text)
            guard !Task.isCancelled else { return }
            rendered = parts
            original = text
        }
    }
}

private struct ChatFileCard: View {
    let file: NativeBlob
    let store: NativeChatStore
    @State private var local: URL?
    @State private var thumb: UIImage?
    @State private var error = false
    @State private var busy = false
    @State private var open = false

    var body: some View {
        Button {
            if local != nil { open = true }
            else { Task { await load(present: true) } }
        } label: {
            if let thumb {
                Image(uiImage: thumb).resizable().scaledToFit()
                    .frame(maxWidth: 270, maxHeight: 264, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            } else {
                HStack(spacing: 10) {
                    Image(systemName: file.isImage ? "photo" : "doc.text").font(.title2)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(file.name).font(.subheadline.weight(.medium)).lineLimit(2)
                        if file.bytes > 0 {
                            Text(ByteCountFormatter.string(fromByteCount: Int64(file.bytes), countStyle: .file))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 4)
                    if busy { ProgressView().controlSize(.small) }
                    else { Image(systemName: error ? "arrow.clockwise" : "arrow.down.circle") }
                }.padding(12).background(ChatPalette.interactiveFill, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .disabled(busy).buttonStyle(.plain)
        .accessibilityLabel((error ? chatText("common.retry") : chatText("chat.preview")) + " " + file.name)
        .task(id: file.id) {
            if let cached = store.cache.images.object(forKey: file.digest as NSString) {
                thumb = cached
            } else if file.isImage && file.bytes <= DraftAttachment.limit {
                await load(present: false)
            }
        }
        .sheet(isPresented: $open) {
            if let local { NativeFilePreview(url: local).ignoresSafeArea() }
        }
    }

    private func load(present: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let url = try await store.client.download(file.path(in: store.scope))
            guard url.isFileURL, !Task.isCancelled else { return }
            local = url
            if present { open = true }
            if file.isImage && thumb == nil {
                let bitmap = await Task.detached(priority: .utility) {
                    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil as CGImage? }
                    return CGImageSourceCreateThumbnailAtIndex(src, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 720,
                        kCGImageSourceShouldCacheImmediately: true
                    ] as CFDictionary)
                }.value
                if let bitmap, !Task.isCancelled {
                    let image = UIImage(cgImage: bitmap)
                    store.cache.images.setObject(image, forKey: file.digest as NSString,
                                                 cost: bitmap.bytesPerRow * bitmap.height)
                    thumb = image
                }
            }
        } catch { if !Task.isCancelled { self.error = true } }
    }
}
#endif
