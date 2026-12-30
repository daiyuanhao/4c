#if os(iOS)
import CCCCCompanionCore
import CryptoKit
import SwiftUI

/// Serialized separately from the timeline. Only this view observes each IME edit.
@MainActor @Observable
final class NativeComposerState {
    struct Snapshot: Codable {
        let text: String
        let recipients: [String]
        let reply: ChatReply?
        let files: [DraftAttachment]
    }

    let draft = ComposerDraft()
    var recipients = ["@foreman"]
    var reply: ChatReply?
    var files: [DraftAttachment] = []
    var requestFocus = 0
    @ObservationIgnored private let url: URL
    @ObservationIgnored private var saveTask: Task<Void, Never>?

    init(scope: ChatScope, host: HostRecord) {
        let identity = [scope.draftKey, host.baseURL.absoluteString, host.deviceId, host.hostPublicKey]
            .map { "\($0.utf8.count):\($0)" }.joined()
        let file = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
        url = ChatDraftFiles.root.appending(path: file + ".json")
        guard let data = try? Data(contentsOf: url),
              let saved = try? JSONDecoder().decode(Snapshot.self, from: data) else { return }
        draft.value = saved.text
        reply = saved.reply
        recipients = saved.recipients.isEmpty ? ["@foreman"] : saved.recipients
        files = saved.files.compactMap { f in
            let current = ChatDraftFiles.root.appending(path: f.id.uuidString)
            guard FileManager.default.fileExists(atPath: current.path) else { return nil }
            return DraftAttachment(id: f.id, url: current, name: f.name, mime: f.mime, bytes: f.bytes)
        }
    }

    func scheduleSave() {
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            self?.flush()
        }
    }

    func flush() {
        saveTask?.cancel()
        saveTask = nil
        if draft.value.isEmpty && reply == nil && files.isEmpty && recipients == ["@foreman"] {
            try? FileManager.default.removeItem(at: url)
            return
        }
        let snapshot = Snapshot(text: draft.value, recipients: recipients, reply: reply, files: files)
        do {
            try FileManager.default.createDirectory(at: ChatDraftFiles.root, withIntermediateDirectories: true)
            try JSONEncoder().encode(snapshot).write(to: url, options: [.atomic, .completeFileProtection])
        } catch { saveFailed = true }
    }
    var saveFailed = false

    func quote(_ message: WorkspaceMessage, name: String) {
        reply = ChatReply(message, sender: name)
        if !message.by.isEmpty && message.by != "user" && message.chatData.chatString("src_group_id").isEmpty {
            recipients = [message.by]
        }
        requestFocus += 1
        flush()
    }

    func take() -> ChatSubmission? {
        let text = draft.trimmed
        guard !text.isEmpty || !files.isEmpty else { return nil }
        let submission = ChatSubmission(id: UUID().uuidString.lowercased(), text: text, recipients: recipients,
                                        reply: reply, files: files)
        draft.value = ""
        files = []
        reply = nil
        saveFailed = false
        flush()
        return submission
    }
}

struct ChatModalKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

struct NativeGroupComposer: View {
    let state: NativeComposerState
    let store: NativeChatStore
    @FocusState private var focused: Bool
    @Environment(\.scenePhase) private var phase
    @State private var showContacts = false
    @State private var gallery = false
    @State private var importing = false
    @State private var camera = false
    @State private var preparing = false
    @State private var problem: String?
    @State private var mentionPrefix: String?

    private var canSend: Bool {
        !preparing && (state.draft.canSend || !state.files.isEmpty) && !store.readOnly && !store.needsLogin
    }
    private var contacts: [(String, String)] {
        [("@foreman", chatText("members.foreman")), ("@all", chatText("chat.everyone"))] +
            store.actors.filter { !$0.id.hasPrefix("@") && $0.id != "user" }.map { ($0.id, $0.title) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let problem { Text(problem).font(.caption).foregroundStyle(ChatPalette.danger) }
            if state.saveFailed {
                Label(chatText("chat.draft") + " · " + chatText("chat.failed"), systemImage: "exclamationmark.circle")
                    .font(.caption).foregroundStyle(ChatPalette.danger)
            }
            if let reply = state.reply {
                HStack {
                    Capsule().fill(ChatPalette.accentPrimary).frame(width: 3)
                    Button {
                        Task { await store.jump(to: reply.eventID) }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(reply.sender).font(.caption.weight(.medium))
                            Text(reply.text).lineLimit(1).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Button { state.reply = nil; state.flush() } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).frame(width: 34, height: 34)
                    }.accessibilityLabel(chatText("chat.cancelReply"))
                }.fixedSize(horizontal: false, vertical: true)
            }
            if !state.files.isEmpty { attachments }
            HStack(alignment: .bottom, spacing: 6) {
                Menu {
                    Button(chatText("chat.photo"), systemImage: "photo") { gallery = true }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button(chatText("chat.camera"), systemImage: "camera") { camera = true }
                    }
                    Button(chatText("chat.file"), systemImage: "folder") { importing = true }
                } label: {
                    if preparing { ProgressView().frame(width: 38, height: 42) }
                    else { Image(systemName: "plus.circle").font(.title2).frame(width: 38, height: 42) }
                }
                .disabled(preparing)
                .accessibilityLabel(chatText("chat.attach"))
                .accessibilityIdentifier("native.chat.attach")
                VStack(alignment: .leading, spacing: 0) {
                    Button {
                        mentionPrefix = nil
                        showContacts = true
                    } label: {
                        HStack(spacing: 4) {
                            Text(state.recipients.map { "@" + store.name($0) }.joined(separator: " "))
                                .lineLimit(1).font(.caption.weight(.semibold))
                            Image(systemName: "chevron.down").font(.caption2)
                        }
                        .frame(minHeight: 25)
                        .contentShape(Rectangle())
                    }
                    .foregroundStyle(ChatPalette.accentPrimary)
                    .accessibilityLabel(chatText("chat.selectRecipient"))
                    .accessibilityIdentifier("native.chat.mention")
                    field
                }
                .padding(.leading, 13).padding(.trailing, 9).padding(.vertical, 4)
                .nativeComposerSurface(isFocused: focused, cornerRadius: 19)
                Button(action: send) {
                    Image(systemName: "arrow.up").font(.body.bold())
                        .foregroundStyle(canSend ? ChatPalette.inkInverse : ChatPalette.inkTertiary)
                        .frame(width: 39, height: 39)
                        .background(canSend ? ChatPalette.inkPrimary : ChatPalette.interactiveFill, in: Circle())
                }
                .disabled(!canSend).accessibilityLabel(chatText("chat.send"))
                .accessibilityIdentifier("native.chat.send")
            }
        }
        .buttonStyle(.plain).padding(.horizontal, 12).padding(.vertical, 8)
        .background(ChatPalette.canvas)
        .preference(key: ChatModalKey.self, value: gallery || camera || importing || showContacts)
        .sheet(isPresented: $showContacts, onDismiss: { mentionPrefix = nil; focused = true }) {
            contactPicker.presentationDetents([.medium, .large])
        }
        .modifier(NativeAttachmentSheet(gallery: $gallery, camera: $camera, importing: $importing, busy: $preparing,
                                        budget: DraftAttachment.limit - state.files.reduce(0) { $0 + $1.bytes },
                                        add: { file in
                                            problem = nil
                                            state.files.append(file)
                                            state.flush()
                                        }, failure: { problem = $0 }))
        .onChange(of: state.requestFocus) { focused = true }
        .onChange(of: phase) { if phase != .active { state.flush() } }
        .onDisappear { state.flush() }
    }

    private var field: some View {
        @Bindable var input = state.draft
        return TextField(chatText("chat.placeholder"), text: $input.value, axis: .vertical)
            .lineLimit(1...6)
            .focused($focused)
            .padding(.bottom, 4)
            .accessibilityIdentifier("native.chat.input")
            .onChange(of: input.value) { old, new in
                state.scheduleSave()
                guard new.hasSuffix("@"), new == old + "@", old.isEmpty || old.last?.isWhitespace == true else { return }
                mentionPrefix = old
                showContacts = true
            }
    }

    private func send() {
        guard canSend, let item = state.take() else { return }
        problem = nil
        store.enqueue(item)
    }

    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(state.files) { file in
                    HStack(spacing: 8) {
                        Image(systemName: file.mime.hasPrefix("image/") ? "photo" : "doc")
                        Text(file.name).font(.caption).lineLimit(1).frame(maxWidth: 164)
                        Button {
                            state.files.removeAll { $0.id == file.id }
                            ChatDraftFiles.remove([file])
                            state.flush()
                        } label: { Image(systemName: "xmark.circle.fill").frame(width: 28, height: 32) }
                            .accessibilityLabel(chatText("chat.removeAttachment"))
                    }
                    .padding(.horizontal, 9)
                    .background(ChatPalette.secondarySurface, in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }.scrollIndicators(.hidden)
    }

    private var contactPicker: some View {
        NavigationStack {
            List(contacts, id: \.0) { id, title in
                Button {
                    var chosen = state.recipients
                    if id.hasPrefix("@") { chosen = [id] }
                    else if chosen.contains(id) { chosen.removeAll { $0 == id } }
                    else {
                        chosen.removeAll { $0.hasPrefix("@") }
                        chosen.append(id)
                    }
                    state.recipients = chosen.isEmpty ? ["@foreman"] : chosen
                    if let prefix = mentionPrefix, state.draft.value == prefix + "@" {
                        state.draft.value = prefix
                        showContacts = false
                    }
                    state.flush()
                } label: {
                    HStack(spacing: 12) {
                        NativeActorAvatar(runtime: store.actors.first { $0.id == id }?.runtime, title: title, size: 32)
                        Text(title).foregroundStyle(ChatPalette.inkPrimary)
                        Spacer()
                        if state.recipients.contains(id) {
                            Image(systemName: "checkmark").foregroundStyle(ChatPalette.accentPrimary)
                        }
                    }.contentShape(Rectangle())
                }
                .accessibilityIdentifier("native.chat.recipient." + id)
            }
            .navigationTitle(chatText("chat.mention")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(chatText("common.done")) { showContacts = false } }
            }
        }
    }
}
#endif
