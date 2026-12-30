#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct NativeGroupChatView: View {
    @Environment(\.scenePhase) private var phase
    @Environment(\.nativeChatVisible) private var isVisible
    @State private var clonePresented = false
    @State private var composerPresented = false
    @State private var store: NativeChatStore
    @State private var composer: NativeComposerState
    private let focusEventID: String?
    private let onManage: (NativeWorkspaceClient, String) -> Void
    private let onLogin: (HostRecord) -> Void

    init(client: NativeWorkspaceClient, groupID: String, groupTitle: String,
         focusEventID: String? = nil,
         onManage: @escaping (NativeWorkspaceClient, String) -> Void,
         onLogin: @escaping (HostRecord) -> Void = { _ in }) {
        let model = NativeChatStore(client: client, groupID: groupID, title: groupTitle)
        _store = State(initialValue: model)
        _composer = State(initialValue: NativeComposerState(scope: model.scope, host: client.host))
        self.focusEventID = focusEventID
        self.onManage = onManage
        self.onLogin = onLogin
    }

    var body: some View {
        @Bindable var chat = store
        let client = store.client
        let groupID = store.scope.group
        let foreground = phase == .active && isVisible && !composerPresented
        let streaming = foreground && !clonePresented && !store.needsLogin
        VStack(spacing: 0) {
            GroupCloneListBar(client: client, groupID: groupID, branchEventID: $chat.branchEventID,
                              isVisible: foreground)
                .background(ChatPalette.canvas)
                .overlay(alignment: .bottom) { Rectangle().fill(ChatPalette.hairline).frame(height: 0.5) }
            if let issue = store.error { notice(issue) }
            ZStack(alignment: .bottomTrailing) {
                NativeMessageTimeline(store: store, composer: composer, rows: store.rows,
                                      earlier: store.hasEarlier, loadingEarlier: store.olderLoading,
                                      scroll: store.scroll, highlight: store.highlight,
                                      submissions: store.submissions, actors: store.actors)
                    .overlay {
                        if store.loading && store.rows.isEmpty { ProgressView() }
                        else if store.rows.isEmpty && store.error == nil {
                            ContentUnavailableView(chatText("chat.empty"), systemImage: "bubble.left.and.bubble.right")
                        }
                    }
                if !store.atBottom || store.unseen > 0 || store.hasLater {
                    Button { store.bottom() } label: {
                        HStack(spacing: 5) {
                            if store.unseen > 0 { Text("\(store.unseen)").font(.caption.bold()) }
                            Image(systemName: "arrow.down")
                        }
                        .padding(.horizontal, 13).frame(minHeight: 42)
                        .background(.regularMaterial, in: Capsule())
                        .nativeHairlineBorder(cornerRadius: 22)
                    }
                    .accessibilityLabel(chatText("chat.latest"))
                    .accessibilityIdentifier("native.chat.latest")
                    .padding(12)
                }
            }
            NativeLiveTurnView(store: store)
            if store.readOnly {
                Label(chatText("groups.readOnly"), systemImage: "lock")
                    .font(.footnote).foregroundStyle(.secondary).padding()
            } else if !store.needsLogin {
                NativeGroupComposer(state: composer, store: store)
            }
        }
        .background(ChatPalette.canvas)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { onManage(client, groupID) } label: {
                    VStack(spacing: 2) {
                        Text(store.title).lineLimit(1).font(.headline)
                        HStack(spacing: 4) {
                            Circle().fill(store.reconnecting ? ChatPalette.warning : ChatPalette.success)
                                .frame(width: 6, height: 6)
                            Text(store.reconnecting ? chatText("chat.reconnecting") : client.host.displayName)
                                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }.frame(maxWidth: 236)
                }.buttonStyle(.plain)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { onManage(client, groupID) } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityLabel(chatText("common.more"))
                    .accessibilityIdentifier("native.chat.manage")
            }
        }
        .onPreferenceChange(GroupClonePresentedKey.self) { clonePresented = $0 }
        .onPreferenceChange(ChatModalKey.self) { composerPresented = $0 }
        .onChange(of: store.needsLogin) { _, required in
            if required && isVisible { onLogin(client.host) }
        }
        .task(id: streaming) {
            guard streaming else { return }
            await store.run(focus: focusEventID)
        }
        .task(id: streaming) {
            guard streaming else { return }
            await store.live.follow(client: client, groupID: groupID)
        }
    }

    private func notice(_ issue: String) -> some View {
        HStack {
            Image(systemName: "exclamationmark.circle")
            Text(issue).frame(maxWidth: .infinity, alignment: .leading)
            if store.needsLogin {
                Button(chatText("auth.signIn")) { onLogin(store.client.host) }
            } else {
                Button(chatText("common.retry")) { Task { await store.latest() } }
                Button { store.error = nil } label: { Image(systemName: "xmark") }
                    .accessibilityLabel(chatText("common.close"))
            }
        }
        .font(.footnote)
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(ChatPalette.warningTint)
    }
}
#endif
