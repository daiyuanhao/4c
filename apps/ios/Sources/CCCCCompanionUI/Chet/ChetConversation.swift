#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ChetConversation: View {
    let client: ChetClient
    let profile: ChetProfile
    let dial: () -> Void
    let openGroup: (String) -> Void
    @State private var lines: [ChetLine] = []
    @State private var briefings: [ChetBriefing] = []
    @State private var requestedGroup: String?
    @State private var draft = ""
    @State private var pending: (id: UUID, text: String)?
    @State private var sending = false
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

    private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            timeline
            if let issue {
                HStack {
                    Text(issue.localizedDescription)
                    Spacer()
                    Button(L10n.t(issue == .stopped ? "chet.resume" : "chet.retry")) {
                        Task {
                            if issue == .stopped {
                                do {
                                    try await client.perform(profile.id.prefix + "/chet/start", method: "POST", body: .object([:]))
                                    self.issue = nil
                                } catch { self.issue = (error as? ChetProblem) ?? .connection }
                            } else if pending != nil { send() }
                            else { await refresh() }
                        }
                    }
                }.font(.footnote).padding(.horizontal).padding(.top, 6)
            }
            HStack(alignment: .bottom, spacing: 6) {
                TextField(L10n.t("chet.input"), text: $draft, axis: .vertical)
                    .lineLimit(1...6).focused($composing)
                    .accessibilityIdentifier("chet.input")
                    .padding(.leading, 16).padding(.vertical, 10)
                if text.isEmpty && !sending {
                    Button { composing = false; dial() } label: {
                        Image(systemName: "waveform").font(.body.weight(.semibold))
                            .frame(width: 40, height: 40).background(.secondary.opacity(0.12), in: Circle())
                    }.accessibilityLabel(L10n.f("chet.call", profile.name))
                } else {
                    Button(action: send) {
                        Group {
                            if sending { ProgressView().tint(CompanionTheme.inkInverse) }
                            else { Image(systemName: "arrow.up").font(.body.bold()) }
                        }.frame(width: 40, height: 40).foregroundStyle(CompanionTheme.inkInverse).background(CompanionTheme.inkPrimary, in: Circle())
                    }.accessibilityLabel(L10n.t("chet.send")).disabled(sending)
                }
            }
            .buttonStyle(.plain)
            .padding(4)
            .background(.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 24))
            .padding(.horizontal, 14).padding(.vertical, 10)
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
            ToolbarItem(placement: .topBarTrailing) {
                Button { composing = false; dial() } label: { Image(systemName: "phone") }
                    .accessibilityLabel(L10n.f("chet.call", profile.name))
                    .accessibilityIdentifier("chet.call")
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
                                if text.isEmpty && pending == nil { openGroup(group) }
                                else { requestedGroup = group }
                            }.id(entry.id)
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
                if loading && entries.isEmpty { ProgressView() }
                else if entries.isEmpty && issue == nil {
                    VStack(spacing: 16) {
                        ChetFace(profile: profile, size: 74)
                        Text(profile.name).font(.title2.bold())
                        Button(L10n.f("chet.call", profile.name), systemImage: "phone.fill", action: dial)
                            .buttonStyle(.bordered).buttonBorderShape(.capsule)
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
        defer { if !Task.isCancelled { loading = false } }
        do {
            let page = try await client.history(profile.id)
            try Task.checkCancellation()
            if lines.isEmpty { lines = page.lines; before = page.before }
            else {
                let known = Set(lines.map(\.id))
                lines.append(contentsOf: page.lines.filter { !known.contains($0.id) })
            }
            if let pending, lines.contains(where: { $0.id == pending.id.uuidString.lowercased() }) {
                if text == pending.text { draft = "" }
                self.pending = nil
            }
            let state = try await client.perform(profile.id.prefix + "/chet/status")
            try Task.checkCancellation()
            let working = ["working", "preparing", "queued"].contains { !(state[$0]?.arrayValue ?? []).isEmpty }
            let stopped = state["manually_stopped"]?.boolValue == true
            status = L10n.t(stopped ? "chet.stopped" : working ? "chet.working" : "chet.ready")
            if pending == nil { issue = stopped ? .stopped : nil }
        } catch {
            if !Task.isCancelled {
                issue = (error as? ChetProblem) ?? .connection
                if issue == .login || issue == .missing { briefings = [] }
            }
        }
    }

    private func send() {
        guard !text.isEmpty, !sending else { return }
        let id = pending.flatMap { $0.text == text ? $0.id : nil } ?? UUID()
        let outgoing = text
        pending = (id, outgoing)
        sending = true
        Task {
            defer { sending = false }
            do {
                try await client.send(outgoing, id: id, to: profile.id)
                if text == outgoing { draft = "" }
                pending = nil
                issue = nil
                if !lines.contains(where: { $0.id == id.uuidString.lowercased() }) {
                    lines.append(ChetLine(id: id.uuidString.lowercased(), outgoing: true, text: outgoing, date: Date()))
                }
                scrollRequest += 1
                await refresh()
            } catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }
}
#endif
