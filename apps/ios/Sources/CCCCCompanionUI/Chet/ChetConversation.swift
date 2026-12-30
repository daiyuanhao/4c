#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ChetConversation: View {
    let client: ChetClient
    let profile: ChetProfile
    let dial: (() -> Void)?
    let openGroup: (String) -> Void
    @State private var lines: [ChetLine] = []
    @State private var briefings: [ChetBriefing] = []
    @State private var requestedGroup: String?
    @State private var draft = ComposerDraft()
    @State private var outbox = ChetOutbox()
    @State private var issue: ChetProblem?
    @State private var status = ""
    @State private var loading = true
    @State private var before: String?
    @State private var loadingEarlier = false
    @State private var follows = true
    @State private var scrollRequest = 0
    @Environment(\.scenePhase) private var phase
    @FocusState private var composing: Bool
    @State private var editingCoat = false

    var body: some View {
        VStack(spacing: 0) {
            timeline
            if let issue {
                HStack {
                    Text(issue.localizedDescription)
                    Spacer()
                    if issue == .stopped || outbox.items.isEmpty {
                        Button(L10n.t(issue == .stopped ? "chet.resume" : "chet.retry")) {
                            Task {
                                if issue == .stopped {
                                    do {
                                        try await client.perform(profile.id.prefix + "/chet/start", method: "POST", body: .object([:]))
                                        self.issue = nil
                                    } catch { self.issue = (error as? ChetProblem) ?? .connection }
                                } else { await refresh() }
                            }
                        }
                    }
                }.font(.footnote).padding(.horizontal).padding(.top, 6)
            }
            ChetComposer(draft: draft, composing: $composing, sending: outbox.sending != nil,
                         name: profile.name, dial: dial, send: send)
        }
        .background(CompanionTheme.canvas)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button {
                    composing = false
                    editingCoat = true
                } label: {
                    HStack(spacing: 8) {
                        ChetFace(profile: profile, size: 34)
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 5) {
                                Text(profile.name).font(.headline).lineLimit(1)
                                Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
                            }
                            if !status.isEmpty { Text(status).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                        }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(L10n.t("chet.avatarColor"))
                .accessibilityIdentifier("chet.appearance")
            }
            if let dial {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { composing = false; dial() } label: { Image(systemName: "phone") }
                        .accessibilityLabel(L10n.f("chet.call", profile.name))
                        .accessibilityIdentifier("chet.call")
                }
            }
        }
        .sheet(isPresented: $editingCoat) { ChetCoatPicker(profile: profile) }
        .confirmationDialog(L10n.t("chet.briefing.leaveDraft"), isPresented: Binding(
            get: { requestedGroup != nil }, set: { if !$0 { requestedGroup = nil } }
        ), titleVisibility: .visible, presenting: requestedGroup) { group in
            Button(L10n.t("chet.briefing.discard"), role: .destructive) { openGroup(group) }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
        // Reports change a few times per day. Older hosts only serve history.
        .task(id: phase == .active && issue != .login && issue != .missing) {
            guard phase == .active, issue != .login, issue != .missing else { return }
            let reports = try? await client.briefings(profile.id)
            guard !Task.isCancelled else { return }
            briefings = reports ?? []
        }
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private var timeline: some View {
        let entries = ChetTimelineEntry.merge(lines, reports: loading ? [] : briefings, hasEarlier: before != nil)
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 20) {
                    if let before {
                        Button(L10n.t("chet.older")) {
                            loadingEarlier = true
                            Task {
                                defer { loadingEarlier = false }
                                do {
                                    let page = try await client.history(profile.id, before: before)
                                    let existing = Set(lines.map(\.id))
                                    let anchor = lines.first?.id
                                    lines.insert(contentsOf: page.lines.filter { !existing.contains($0.id) }, at: 0)
                                    self.before = page.before
                                    if let anchor { proxy.scrollTo(anchor, anchor: .top) }
                                } catch { issue = (error as? ChetProblem) ?? .connection }
                            }
                        }.font(.footnote).disabled(loadingEarlier)
                    }
                    ForEach(entries) { entry in
                        switch entry {
                        case .message(let line):
                            message(line).id(entry.id)
                        case .briefing(let report):
                            ChetBriefingCard(report: report) { group in
                                if draft.trimmed.isEmpty && outbox.items.isEmpty { openGroup(group) }
                                else { requestedGroup = group }
                            }.id(entry.id)
                        }
                    }
                    ForEach(outbox.items) { item in
                        VStack(alignment: .trailing, spacing: 4) {
                            message(item.line)
                            if outbox.sending == item.id {
                                HStack(spacing: 5) {
                                    ProgressView().controlSize(.mini)
                                    Text(L10n.t("chet.sending"))
                                }.font(.caption).foregroundStyle(.secondary)
                            } else {
                                Button(L10n.t("chet.retry"), systemImage: "arrow.clockwise") {
                                    if let retry = outbox.retry(item.id) { deliver(retry) }
                                }
                                .font(.caption).disabled(outbox.sending != nil)
                            }
                        }
                    }
                    Color.clear.frame(height: 1).id("tail")
                        .onAppear { follows = true }.onDisappear { follows = false }
                }
                .padding(.horizontal, 18).padding(.top, 14)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .overlay {
                if loading && entries.isEmpty && outbox.items.isEmpty { ProgressView() }
                else if entries.isEmpty && issue == nil && outbox.items.isEmpty {
                    VStack(spacing: 16) {
                        ChetFace(profile: profile, size: 74)
                        Text(profile.name).font(.title2.bold())
                        if let dial {
                            Button(L10n.f("chet.call", profile.name), systemImage: "phone.fill", action: dial)
                                .buttonStyle(.bordered).buttonBorderShape(.capsule)
                        }
                    }
                }
            }
            .onChange(of: entries.last?.id) { if follows { proxy.scrollTo("tail", anchor: .bottom) } }
            .onChange(of: scrollRequest) { proxy.scrollTo("tail", anchor: .bottom) }
        }
    }

    private func message(_ line: ChetLine) -> some View {
        VStack(alignment: line.outgoing ? .trailing : .leading, spacing: 4) {
            if line.voice { Image(systemName: "waveform").font(.caption).foregroundStyle(.secondary) }
            CompanionMarkdownText(line.text)
                .textSelection(.enabled)
                .padding(.horizontal, line.outgoing ? 14 : 0)
                .padding(.vertical, line.outgoing ? 10 : 0)
                .background {
                    if line.outgoing {
                        RoundedRectangle(cornerRadius: 19).fill(.secondary.opacity(0.12))
                    }
                }
                .contextMenu {
                    Button(L10n.t("chet.copy"), systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = line.text
                    }
                }
            if let date = line.date {
                Text(date, style: .time).font(.caption2).foregroundStyle(.tertiary)
            }
        }
        .padding(.leading, line.outgoing ? 40 : 0)
        .frame(maxWidth: .infinity, alignment: line.outgoing ? .trailing : .leading)
    }

    private func refresh() async {
        defer { if !Task.isCancelled && loading { loading = false } }
        do {
            let page = try await client.history(profile.id)
            try Task.checkCancellation()
            if lines.isEmpty {
                if !page.lines.isEmpty { lines = page.lines }
                if before != page.before { before = page.before }
            } else {
                let known = Set(lines.map(\.id))
                let fresh = page.lines.filter { !known.contains($0.id) }
                if !fresh.isEmpty { lines.append(contentsOf: fresh) }
            }
            if !outbox.items.isEmpty { outbox.reconcile(page.lines) }
            let state = try await client.perform(profile.id.prefix + "/chet/status")
            try Task.checkCancellation()
            let working = ["working", "preparing", "queued"].contains { !(state[$0]?.arrayValue ?? []).isEmpty }
            let stopped = state["manually_stopped"]?.boolValue == true
            let newStatus = L10n.t(stopped ? "chet.stopped" : working ? "chet.working" : "chet.ready")
            if status != newStatus { status = newStatus }
            let newIssue: ChetProblem? = stopped ? .stopped : nil
            if outbox.items.isEmpty && issue != newIssue { issue = newIssue }
        } catch {
            if !Task.isCancelled {
                issue = (error as? ChetProblem) ?? .connection
                if issue == .login || issue == .missing { briefings = [] }
            }
        }
    }

    private func send() {
        guard let item = outbox.begin(draft.value) else { return }
        draft.value = ""
        scrollRequest += 1
        deliver(item)
    }

    private func deliver(_ item: ChetOutbox.Item) {
        issue = nil
        Task {
            do {
                try await client.send(item.line.text, id: item.id, to: profile.id)
                guard outbox.finish(item.id, accepted: true) else { return }
                if !lines.contains(where: { $0.id == item.line.id }) { lines.append(item.line) }
                await refresh()
            } catch {
                guard outbox.finish(item.id, accepted: false) else { return }
                issue = (error as? ChetProblem) ?? .connection
            }
        }
    }
}

private struct ChetComposer: View {
    @Bindable var draft: ComposerDraft
    let composing: FocusState<Bool>.Binding
    let sending: Bool
    let name: String
    let dial: (() -> Void)?
    let send: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 6) {
            TextField(L10n.t("chet.input"), text: $draft.value, axis: .vertical)
                .lineLimit(1...6).focused(composing)
                .accessibilityIdentifier("chet.input")
                .padding(.leading, 16).padding(.vertical, 10)
            if sending || draft.canSend {
                Button(action: send) {
                    Group {
                        if sending { ProgressView().tint(CompanionTheme.inkInverse) }
                        else { Image(systemName: "arrow.up").font(.body.bold()) }
                    }.frame(width: 40, height: 40).foregroundStyle(CompanionTheme.inkInverse)
                        .background(CompanionTheme.inkPrimary, in: Circle())
                }.accessibilityLabel(L10n.t("chet.send")).disabled(sending)
            } else if let dial {
                Button { composing.wrappedValue = false; dial() } label: {
                    Image(systemName: "waveform").font(.body.weight(.semibold))
                        .frame(width: 40, height: 40).background(.secondary.opacity(0.12), in: Circle())
                }.accessibilityLabel(L10n.f("chet.call", name))
            }
        }
        .buttonStyle(.plain)
        .padding(4)
        .background(.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 24))
        .padding(.horizontal, 14).padding(.vertical, 10)
    }
}
#endif
