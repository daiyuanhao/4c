#if os(iOS)
import CCCCCompanionCore
import Foundation
import SwiftUI
import UniformTypeIdentifiers

typealias ChatPalette = NativeDesign.Palette

func chatText(_ key: String) -> String { NativeWorkspaceStrings.t(key) }

extension JSONValue {
    func chatString(_ key: String) -> String {
        self[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    func chatList(_ key: String) -> [String] {
        (self[key]?.arrayValue ?? []).compactMap(\.stringValue).filter { !$0.isEmpty }
    }

    func chatCount(_ key: String) -> Int {
        if case let .integer(amount) = self[key] { return max(0, Int(clamping: amount)) }
        return Int(chatString(key)) ?? 0
    }
}

struct ChatScope: Hashable, Sendable {
    let host: String
    let group: String

    var path: String { "/api/v1/groups/" + NativeWorkspaceClient.segment(group) }
    var draftKey: String { "\(host.utf8.count):\(host)\(group.utf8.count):\(group)" }
}

struct NativeBlob: Identifiable, Hashable, Sendable {
    let digest: String
    let name: String
    let mime: String
    let imageKind: Bool
    let bytes: Int
    var id: String { digest + ":" + name }
    var isImage: Bool {
        imageKind || mime.hasPrefix("image/") ||
            UTType(filenameExtension: (name as NSString).pathExtension)?.conforms(to: .image) == true
    }

    init?(_ input: JSONValue) {
        let path = input.chatString("path")
        let candidate = input.chatString("sha256")
        let hash = candidate.isEmpty ? (path as NSString).lastPathComponent : candidate
        guard hash.utf8.count == 64, hash.utf8.allSatisfy({
            (48...57).contains($0) || (97...102).contains($0) || (65...70).contains($0)
        }) else { return nil }
        digest = hash.lowercased()
        let title = input.chatString("title").isEmpty ? input.chatString("name") : input.chatString("title")
        let leaf = ((title.isEmpty ? input.chatString("filename") : title) as NSString).lastPathComponent
        name = ["", ".", ".."].contains(leaf) ? String(digest.prefix(12)) : String(leaf.prefix(240))
        imageKind = input.chatString("kind").lowercased() == "image"
        let declared = input.chatString("mime_type")
        mime = (declared.isEmpty ? input.chatString("mime") : declared).lowercased().components(separatedBy: ";")[0]
        bytes = input.chatCount("bytes")
    }

    func path(in scope: ChatScope) -> String {
        var c = URLComponents()
        let ext = UTType(mimeType: mime)?.preferredFilenameExtension
        let filename = (name as NSString).pathExtension.isEmpty ? name + (ext.map { "." + $0 } ?? "") : name
        c.queryItems = [URLQueryItem(name: "filename", value: filename)]
        return scope.path + "/blobs/" + digest + "?" + (c.percentEncodedQuery ?? "")
    }
}

extension WorkspaceMessage {
    var chatData: JSONValue { raw["data"] ?? .null }
    var targets: [String] { chatData.chatList("to") }
    var clientID: String { chatData.chatString("client_id") }
    var quoted: String { chatData.chatString("quote_text") }
    var isMessage: Bool { raw.chatString("kind") == "chat.message" || raw["kind"] == nil }
    var shortText: String {
        let line = text.isEmpty ? attachments.first?.chatString("title") ?? "" : text
        return String(line.prefix(180)).replacingOccurrences(of: "\n", with: " ")
    }
    func isMine(_ handle: String) -> Bool {
        guard chatData.chatString("src_group_id").isEmpty, chatData.chatString("source_platform").isEmpty else { return false }
        return by == "user" || (!handle.isEmpty && by == "user:" + handle)
    }

    func isSideConversation(_ handle: String) -> Bool {
        if isMine(handle) || by == "system" || by.isEmpty || chatData["group_chat"]?.boolValue == true { return false }
        if by.hasPrefix("user:") && handle.isEmpty { return false }
        if let sender = chatData["connect_message"]?["sender"]?["id"]?.stringValue,
           sender == "user" || sender.hasPrefix("user:") { return false }
        let remote = chatData.chatList("dst_to")
        let audience = remote.isEmpty ? targets : remote
        let direct = audience.contains {
            let recipient = String($0.drop(while: { $0 == "@" }))
            return recipient == "all" || recipient == "user" ||
                (!handle.isEmpty && (recipient == handle || recipient == "user:" + handle))
        }
        if direct { return false }
        return !audience.isEmpty || !chatData.chatString("source_platform").isEmpty
    }
}

struct NativeTopic: Identifiable, Equatable {
    let messages: [WorkspaceMessage]
    var id: String { "topic:" + (messages.first?.id ?? "") }
    var participants: [String] {
        var seen = Set<String>()
        return messages.map(\.by).filter { !$0.isEmpty && seen.insert($0).inserted }
    }
}

enum NativeChatItem: Identifiable, Equatable {
    case message(WorkspaceMessage)
    case topic(NativeTopic)
    case more(NativeTopic, Int)

    var id: String {
        switch self {
        case .message(let m): m.id
        case .topic(let t): t.id
        case .more(let t, _): "more:" + t.id
        }
    }

    static func rows(_ messages: [WorkspaceMessage], handle: String, expanded: [String: Int],
                     reveal: String? = nil) -> [NativeChatItem] {
        var rows: [NativeChatItem] = []
        var run: [JSONValue] = []
        func flush() {
            guard !run.isEmpty else { return }
            for bucket in NativeWorkspaceRules.topicBuckets(run) {
                let topic = NativeTopic(messages: bucket.compactMap(WorkspaceMessage.init(json:)))
                guard !topic.messages.isEmpty else { continue }
                rows.append(.topic(topic))
                var count = expanded[topic.id] ?? 0
                if let reveal, let index = topic.messages.firstIndex(where: { $0.id == reveal }) {
                    count = max(count, topic.messages.count - index)
                }
                if count > 0 {
                    if topic.messages.count > count { rows.append(.more(topic, topic.messages.count - count)) }
                    rows.append(contentsOf: topic.messages.suffix(count).map(Self.message))
                }
            }
            run.removeAll(keepingCapacity: true)
        }
        for message in messages where message.isMessage {
            if message.isSideConversation(handle) { run.append(message.raw) }
            else { flush(); rows.append(.message(message)) }
        }
        flush()
        return rows
    }
}

struct ChatReply: Codable, Hashable {
    let eventID: String
    let sender: String
    let text: String

    init(_ event: WorkspaceMessage, sender: String) {
        eventID = event.id
        self.sender = sender
        text = event.shortText
    }
}

struct DraftAttachment: Identifiable, Sendable, Equatable, Codable {
    let id: UUID
    let url: URL
    let name: String
    let mime: String
    let bytes: Int
    static let limit = 100 * 1024 * 1024
}

struct ChatSubmission: Identifiable, Sendable {
    let id: String
    let text: String
    let recipients: [String]
    let reply: ChatReply?
    let files: [DraftAttachment]
    var failed = false

    var provisional: WorkspaceMessage? {
        WorkspaceMessage(json: .object([
            "id": .string("local:" + id), "kind": .string("chat.message"), "by": .string("user"),
            "data": .object(["text": .string(text), "to": .array(recipients.map(JSONValue.string)),
                             "client_id": .string(id), "_optimistic": .bool(true),
                             "quote_text": .string(reply?.text ?? ""), "reply_to": reply.map { .string($0.eventID) } ?? .null])
        ]))
    }
}
#endif
