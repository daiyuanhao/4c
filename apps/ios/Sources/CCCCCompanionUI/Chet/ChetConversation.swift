#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ChetConversation: View {
    let client: ChetClient
    let profile: ChetProfile
    let dial: (() -> Void)?
    let callPresented: Bool
    let openGroup: (String) -> Void
    @State private var sessions = ThreadDrafts()
    @State private var selection: NativeThreadSummary?
    @State private var editingCoat = false
    @State private var showTabs = false
    @State private var settings: NativeThreadSummary?
    @State private var refresh = UUID()
    @State private var working = false

    private var thread: NativeThread { selection?.thread ?? .init(main: profile.id) }
    private var title: String {
        guard let selection else { return profile.name }
        return selection.title.isEmpty ? (thread.isMain ? profile.name : chetString("newSession")) : selection.title
    }

    var body: some View {
        let address = thread
        ThreadChatView(client: client, thread: address, draft: sessions.draft(for: address),
                       profile: profile, context: [], dial: address.isMain ? dial : nil,
                       openGroup: openGroup, refresh: refresh,
                       visible: !callPresented && !showTabs && !editingCoat && settings == nil, onStatus: { current in
            if address == thread { working = current.busy }
        })
        .id(address)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { showTabs = true } label: {
                    HStack(spacing: 7) {
                        ChetFace(profile: profile, size: 34)
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 5) {
                                Text(title).font(.headline).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
                            }
                            if working { Text(L10n.t("chet.working")).font(.caption).foregroundStyle(.secondary) }
                            else if !address.isMain { Text(profile.name).font(.caption).foregroundStyle(.secondary) }
                        }
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(chetString("sessions"))
                .accessibilityIdentifier("chet.sessions")
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if address.isMain, let dial {
                    Button(action: dial) { Image(systemName: "phone") }
                        .accessibilityLabel(L10n.f("chet.call", profile.name))
                        .accessibilityIdentifier("chet.call")
                }
                Menu {
                    Button(chetString("sessions"), systemImage: "rectangle.stack") { showTabs = true }
                    if let selection, !address.isMain {
                        Button(chetString("runtime"), systemImage: "slider.horizontal.3") { settings = selection }
                    }
                    Button(L10n.t("chet.avatarColor"), systemImage: "paintpalette") { editingCoat = true }
                        .accessibilityIdentifier("chet.appearance")
                } label: { Image(systemName: "ellipsis") }
                .accessibilityLabel(chetString("choose"))
            }
        }
        .sheet(isPresented: $editingCoat) { ChetCoatPicker(profile: profile) }
        .sheet(isPresented: $showTabs) {
            ChetSessionTabsSheet(client: client, profile: profile, selected: address, drafts: sessions) { row in
                working = row.status.busy
                selection = row
                refresh = UUID()
            }
        }
        .sheet(item: $settings) { row in
            ChetRuntimePickerSheet(client: client, summary: row) { updated in
                guard updated.thread == thread else { return }
                selection = updated
                refresh = UUID()
            }
        }
    }
}

/// Shared conversation surface. Only the owning Chet's main timeline has
/// personal briefings, Group navigation and a voice-call entry point.
struct ThreadChatView: View {
    @State private var model: ThreadChatModel
    let profile: ChetProfile?
    let context: [ThreadContextLine]
    let dial: (() -> Void)?
    let openGroup: ((String) -> Void)?
    let refresh: UUID
    let visible: Bool
    let onStatus: (NativeThreadStatus) -> Void
    @State private var briefings: [ChetBriefing] = []
    @State private var requestedPage: String?
    @State private var previewingImage = false
    @State private var choosingPhoto = false
    @State private var requestedGroup: String?
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible
    @FocusState private var composing: Bool

    init(client: ChetClient, thread: NativeThread, draft: ThreadDraft, profile: ChetProfile?,
         context: [ThreadContextLine], dial: (() -> Void)?, openGroup: ((String) -> Void)?,
         refresh: UUID, visible: Bool, onStatus: @escaping (NativeThreadStatus) -> Void) {
        _model = State(initialValue: ThreadChatModel(client: client, key: thread, draft: draft))
        self.profile = profile
        self.context = context
        self.dial = dial
        self.openGroup = openGroup
        self.refresh = refresh
        self.visible = visible
        self.onStatus = onStatus
    }

    private var canPoll: Bool {
        hostVisible && visible && phase == .active && requestedGroup == nil && !previewingImage && !choosingPhoto
    }

    var body: some View {
        VStack(spacing: 0) {
            timeline
            if model.hasNewer {
                Button(NativeWorkspaceStrings.t("chat.latest"), systemImage: "arrow.down") {
                    model.jumpToLatest()
                }
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
                .accessibilityIdentifier("thread.latest")
            }
            if let issue = model.issue ?? model.outgoingProblem {
                HStack {
                    Text(issue.localizedDescription)
                    Spacer()
                    if issue == .stopped {
                        Button(L10n.t("chet.resume")) { model.resume() }.disabled(model.controlling)
                    } else if model.draft.outbox.items.isEmpty {
                        Button(L10n.t("chet.retry")) { model.revision = UUID() }
                    }
                }
                .font(.footnote).padding(.horizontal).padding(.vertical, 5)
            }
            if !model.hasNewer, let approval = model.approvals.first {
                ThreadApproval(request: approval, disabled: model.controlling) { response in
                    model.respond(approval, with: response)
                }.id(approval.id)
            }
            if model.issue != .login && model.issue != .missing {
                ChetComposer(draft: model.draft, composing: $composing, choosingPhoto: $choosingPhoto, dial: dial, send: model.send,
                             stop: model.hasNewer || model.generation.isEmpty || model.controlling ? nil : { model.respond() })
                    .disabled(model.status.stopped)
            }
        }
        .background(NativeDesign.Palette.canvas)
        .navigationBarTitleDisplayMode(.inline)
        .alert(L10n.t("chet.briefing.leaveDraft"), isPresented: Binding(
            get: { requestedGroup != nil }, set: { if !$0 { requestedGroup = nil } }
        ), presenting: requestedGroup) { group in
            Button(L10n.t("chet.briefing.discard"), role: .destructive) { openGroup?(group) }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
        .task(id: canPoll && model.issue != .login && model.issue != .missing) {
            guard canPoll, model.thread.isMain, let profile else { return }
            guard model.issue != .login, model.issue != .missing else { briefings = []; return }
            let reports = try? await model.client.briefings(profile.id)
            guard !Task.isCancelled else { return }
            briefings = reports ?? []
        }
        .task(id: canPoll ? model.revision : nil) {
            guard canPoll else { return }
            await model.observe()
        }
        .onChange(of: canPoll) { if !canPoll { requestedPage = nil } }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            Task { await ThreadImageCache.shared.clear() }
        }
        .onChange(of: refresh) { model.revision = UUID() }
        .onChange(of: model.status.busy) { onStatus(model.status) }
        .onChange(of: model.latestResult) {
            if let id = model.latestResult { ThreadReadState.mark(id, thread: model.thread) }
        }
    }

    private var timeline: some View {
        let entries = ChetTimelineEntry.merge(model.lines, reports: model.loading ? [] : briefings,
                                              hasEarlier: model.earlier != nil)
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 18) {
                    if let cursor = model.earlier {
                        Button(L10n.t("chet.older")) {
                            requestedPage = cursor
                        }.font(.footnote).disabled(model.loadingEarlier || requestedPage != nil).id(cursor)
                    } else if !context.isEmpty && model.issue != .login && model.issue != .missing {
                        contextSection
                    }
                    ForEach(entries) { entry in
                        switch entry {
                        case .message(let line):
                            message(line).id(entry.id)
                        case .briefing(let report):
                            ChetBriefingCard(report: report) { group in
                                if model.draft.hasContent { requestedGroup = group }
                                else { openGroup?(group) }
                            }.id(entry.id)
                        }
                    }
                    if model.issue != .login && model.issue != .missing {
                        ForEach(model.draft.outbox.items) { item in pending(item) }
                    }
                    if model.status.busy && !model.hasNewer {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(model.status.activity.isEmpty ? L10n.t("chet.working") : model.status.activity,
                                  systemImage: "waveform").font(.footnote).foregroundStyle(.secondary)
                            if !model.status.liveText.isEmpty {
                                Text(model.status.liveText).textSelection(.enabled)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("thread.live")
                    }
                    Color.clear.frame(height: 1).id("tail")
                        .onAppear { model.follows = true }.onDisappear { model.follows = false }
                }
                .frame(maxWidth: NativeDesign.Layout.readableColumnMaxWidth)
                .padding(.horizontal, 18).padding(.top, 14)
                .frame(maxWidth: .infinity)
            }
            .task(id: canPoll ? requestedPage : nil) {
                guard canPoll, let requestedPage else { return }
                guard requestedPage == model.earlier else { self.requestedPage = nil; return }
                let anchor = await model.loadEarlier()
                guard !Task.isCancelled else { return }
                self.requestedPage = nil
                if let anchor { proxy.scrollTo(anchor, anchor: .top) }
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .overlay {
                if model.loading && entries.isEmpty && model.draft.outbox.items.isEmpty { ProgressView() }
                else if entries.isEmpty && model.issue == nil && model.draft.outbox.items.isEmpty && !model.status.busy && context.isEmpty {
                    emptyState
                }
            }
            .onChange(of: entries.last?.id) { if model.follows { proxy.scrollTo("tail", anchor: .bottom) } }
            .onChange(of: model.status.liveText) { if model.follows { proxy.scrollTo("tail", anchor: .bottom) } }
            .onChange(of: model.forceBottom) { proxy.scrollTo("tail", anchor: .bottom) }
            .id(model.resetScroll)
        }
    }

    private var contextSection: some View {
        DisclosureGroup {
            ForEach(context) { line in
                VStack(alignment: .leading, spacing: 4) {
                    Text(line.sender).font(.caption.bold()).foregroundStyle(.secondary)
                    Text(line.text).font(.callout).textSelection(.enabled)
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
            }
        } label: {
            Label(chetString("context"), systemImage: "arrow.triangle.branch")
                .font(.subheadline.weight(.medium))
        }
        .accessibilityIdentifier("clone.context")
    }

    @ViewBuilder private var emptyState: some View {
        if let profile {
            VStack(spacing: 16) {
                ChetFace(profile: profile, size: 74)
                Text(profile.name).font(.title2.bold())
                if let dial {
                    Button(L10n.f("chet.call", profile.name), systemImage: "phone.fill", action: dial)
                        .buttonStyle(.bordered).buttonBorderShape(.capsule)
                }
            }
        } else {
            Text(chetString("emptyClone")).font(.callout).foregroundStyle(.secondary)
        }
    }

    private func pending(_ item: ChetOutbox.Item) -> some View {
        VStack(alignment: .trailing, spacing: 4) {
            if let photos = model.draft.pending[item.id], !photos.isEmpty { ThreadPhotoStrip(photos: photos) }
            message(item.line)
            if model.draft.outbox.sending == item.id {
                HStack(spacing: 5) {
                    ProgressView().controlSize(.mini)
                    Text(L10n.t("chet.sending"))
                }.font(.caption).foregroundStyle(.secondary)
            } else {
                Button(L10n.t("chet.retry"), systemImage: "arrow.clockwise") { model.retry(item.id) }
                    .font(.caption).disabled(model.draft.outbox.sending != nil || model.status.stopped)
            }
        }
    }

    private func message(_ line: ChetLine) -> some View {
        VStack(alignment: line.outgoing ? .trailing : .leading, spacing: 4) {
            if line.voice { Image(systemName: "waveform").font(.caption).foregroundStyle(.secondary) }
            if let files = model.files[line.id] {
                ForEach(files.indices, id: \.self) { index in
                    let file = files[index]
                    if file.isImage { ThreadImage(client: model.client, thread: model.thread, file: file, previewing: $previewingImage) }
                    else { Label(file.title, systemImage: "doc").font(.callout) }
                }
            }
            if !line.text.isEmpty {
                Group {
                    if let formatted = model.prepared[line.id] {
                        Text(formatted).tint(CompanionTheme.inkPrimary)
                    } else {
                        CompanionMarkdownText(line.text)
                    }
                }
                .textSelection(.enabled)
                .padding(.horizontal, line.outgoing ? 14 : 0)
                .padding(.vertical, line.outgoing ? 10 : 0)
                .background {
                    if line.outgoing { RoundedRectangle(cornerRadius: 19).fill(NativeDesign.Palette.userBubbleFill) }
                }
                .contextMenu {
                    Button(L10n.t("chet.copy"), systemImage: "doc.on.doc") { UIPasteboard.general.string = line.text }
                }
            }
            if let date = line.date { Text(date, style: .time).font(.caption2).foregroundStyle(.tertiary) }
        }
        .padding(.leading, line.outgoing ? 40 : 0)
        .frame(maxWidth: .infinity, alignment: line.outgoing ? .trailing : .leading)
    }
}

private struct ChetComposer: View {
    let draft: ThreadDraft
    let composing: FocusState<Bool>.Binding
    @Binding var choosingPhoto: Bool
    let dial: (() -> Void)?
    let send: () -> Void
    let stop: (() -> Void)?

    var body: some View {
        @Bindable var text = draft.text
        let sending = draft.outbox.sending != nil
        let canSend = !draft.photos.isEmpty || text.canSend
        VStack(spacing: 5) {
            if draft.photoError { Text(chetString("imageFailed")).font(.footnote).foregroundStyle(.red) }
            if !draft.photos.isEmpty {
                ThreadPhotoStrip(photos: draft.photos) { id in draft.photos.removeAll { $0.id == id } }
                    .padding(.horizontal, 6)
            }
            HStack(alignment: .bottom, spacing: 5) {
                ChetAttachmentPicker(draft: draft, presented: $choosingPhoto)
                TextField(L10n.t("chet.input"), text: $text.value, axis: .vertical)
                    .lineLimit(1...6).focused(composing)
                    .accessibilityIdentifier("chet.input").padding(.vertical, 11)
                if let stop {
                    Button(action: stop) {
                        Image(systemName: "stop.fill").frame(width: 42, height: 44)
                            .background(.secondary.opacity(0.11), in: Circle())
                    }.accessibilityLabel(chetString("stopTurn")).accessibilityIdentifier("thread.stop")
                }
                if sending || canSend {
                    Button(action: send) {
                        Group {
                            if sending { ProgressView().tint(CompanionTheme.inkInverse) }
                            else { Image(systemName: "arrow.up").font(.body.bold()) }
                        }.frame(width: 42, height: 44).foregroundStyle(CompanionTheme.inkInverse)
                            .background(CompanionTheme.inkPrimary, in: Circle())
                    }
                    .accessibilityLabel(L10n.t("chet.send")).accessibilityIdentifier("chet.send")
                    .disabled(sending || draft.preparing)
                } else if let dial, stop == nil {
                    Button { composing.wrappedValue = false; dial() } label: {
                        Image(systemName: "waveform").font(.body.weight(.semibold))
                            .frame(width: 42, height: 44).background(.secondary.opacity(0.12), in: Circle())
                    }.accessibilityLabel(L10n.f("chet.call", "Chet"))
                }
            }
        }
        .buttonStyle(.plain)
        .padding(4)
        .background(NativeDesign.Palette.secondarySurface, in: RoundedRectangle(cornerRadius: 24))
        .padding(.horizontal, 14).padding(.vertical, 10)
    }
}
#endif
