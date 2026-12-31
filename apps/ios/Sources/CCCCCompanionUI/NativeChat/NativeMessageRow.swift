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
    case heading(Int, AttributedString)
    case item(String, AttributedString)
    case quote(AttributedString)
    case code(String, String)

    private static func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
    }

    static func parse(_ source: String) async -> [Self] {
        var parts: [Self] = []
        var lines: [String] = []
        var fence: (marker: String, language: String)?
        var quoting = false
        var bullet: String?
        func flush() {
            let text = lines.joined(separator: "\n")
            lines.removeAll(keepingCapacity: true)
            if let fence { parts.append(.code(fence.language, text)) }
            else if let bullet { parts.append(.item(bullet, inline(text))) }
            else if !text.isEmpty {
                parts.append(quoting ? .quote(inline(text)) : .text(inline(text)))
            }
            quoting = false
            bullet = nil
        }

        for raw in source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            if Task.isCancelled { return [] }
            let line = raw.drop(while: { $0 == " " || $0 == "\t" })
            if let open = fence {
                // Only the same fence (at least as long) can end a literal block.
                let end = line.prefix(while: { $0 == open.marker.first })
                if end.count >= open.marker.count && line[end.endIndex...].allSatisfy(\.isWhitespace) {
                    flush()
                    fence = nil
                } else { lines.append(String(raw)) }
                continue
            }
            if let first = line.first, first == "\u{60}" || first == "~" {
                let marker = line.prefix(while: { $0 == first })
                if marker.count >= 3 {
                    flush()
                    let info = line[marker.endIndex...].drop(while: \.isWhitespace)
                    fence = (String(marker), String(info.prefix(40)))
                    continue
                }
            }
            if line.isEmpty { flush(); continue }
            if line.first == ">" {
                if !quoting { flush(); quoting = true }
                lines.append(String(line.dropFirst().drop(while: \.isWhitespace)))
                continue
            }
            if quoting { flush() }

            let hashes = line.prefix(while: { $0 == "#" })
            let afterHashes = line[hashes.endIndex...]
            if (1...4).contains(hashes.count), afterHashes.first?.isWhitespace == true {
                flush()
                parts.append(.heading(hashes.count, inline(String(afterHashes.drop(while: \.isWhitespace)))))
                continue
            }
            if let marker = listMarker(line) {
                flush()
                bullet = marker.count == 1 ? "•" : String(marker)
                lines.append(String(line[marker.endIndex...].drop(while: \.isWhitespace)))
            } else if bullet != nil && raw.startIndex != line.startIndex {
                lines.append(String(line))
            } else {
                if bullet != nil { flush() }
                lines.append(String(raw))
            }
        }
        flush()
        return parts
    }

    private static func listMarker(_ line: Substring) -> Substring? {
        if line.first == "-" || line.first == "*" {
            return line.dropFirst().first?.isWhitespace == true ? line.prefix(1) : nil
        }
        let digits = line.prefix(while: { $0.isASCII && $0.isNumber })
        guard (1...9).contains(digits.count), line[digits.endIndex...].first == ".",
              line[digits.endIndex...].dropFirst().first?.isWhitespace == true else { return nil }
        return line.prefix(digits.count + 1)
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
    @Environment(\.displayScale) private var displayScale
    @State private var rendered: [ChatBlock] = []
    @State private var original: String?

    private func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title2.bold()
        case 2: .title3.bold()
        case 3: .headline
        default: .subheadline.bold()
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if original != text || rendered.isEmpty { Text(verbatim: text).textSelection(.enabled) }
            else {
                ForEach(Array(rendered.enumerated()), id: \.offset) { _, part in
                    switch part {
                    case .text(let value):
                        Text(value).textSelection(.enabled)
                    case .heading(let level, let value):
                        Text(value).font(headingFont(level)).textSelection(.enabled)
                            .accessibilityAddTraits(.isHeader)
                    case .item(let marker, let value):
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text(verbatim: marker).monospacedDigit().fixedSize()
                            Text(value).textSelection(.enabled)
                        }
                    case .quote(let value):
                        Text(value).foregroundStyle(ChatPalette.inkSecondary)
                            .textSelection(.enabled).padding(.leading, 11)
                            .overlay(alignment: .leading) {
                                Capsule().fill(ChatPalette.focusHairline).frame(width: 2.5)
                            }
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
                        }
                        .padding(10)
                        .background(ChatPalette.codeBlockFill, in: RoundedRectangle(cornerRadius: 10))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10)
                                .strokeBorder(ChatPalette.codeBlockBorder, lineWidth: 1 / max(1, displayScale))
                                .allowsHitTesting(false)
                        }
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
