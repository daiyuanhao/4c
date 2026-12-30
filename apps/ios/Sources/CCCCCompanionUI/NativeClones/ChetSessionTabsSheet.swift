#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ThreadNameSheet: View {
    let action: String
    let save: (String) async throws -> Void
    @State private var name: String
    @State private var problem: String?
    @State private var busy = false
    @FocusState private var focus: Bool
    @Environment(\.dismiss) private var dismiss

    init(initial: String, action: String, save: @escaping (String) async throws -> Void) {
        _name = State(initialValue: initial)
        self.action = action
        self.save = save
    }

    private var normalized: String { name.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    var body: some View {
        NavigationStack {
            Form {
                TextField(chetString("sessionName"), text: $name).focused($focus)
                    .accessibilityIdentifier("thread.name")
                    .submitLabel(.done).onSubmit { commit() }
                if let problem { Text(problem).foregroundStyle(.red) }
            }
            .navigationTitle(action)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(chetString("apply")) { commit() }
                        .disabled(busy || normalized.isEmpty || normalized.unicodeScalars.count > 80)
                        .accessibilityIdentifier("thread.name.apply")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
        .onAppear { focus = true }
    }

    private func commit() {
        let text = normalized
        guard !busy, !text.isEmpty, text.unicodeScalars.count <= 80 else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await save(text); dismiss() }
            catch { problem = ChetProblem.describe(error) }
        }
    }
}

struct ChetSessionTabsSheet: View {
    let client: ChetClient
    let profile: ChetProfile
    let selected: NativeThread
    let drafts: ThreadDrafts
    let activate: (NativeThreadSummary) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible
    @State private var rows: [NativeThreadSummary] = []
    @State private var editing: NativeThreadSummary?
    @State private var archiving: NativeThreadSummary?
    @State private var preferences: NativeThreadSummary?
    @State private var issue: String?
    @State private var busy = false
    @State private var creating = false
    @State private var showingArchive = false
    @State private var created: NativeThreadSummary?
    @State private var newID = UUID()

    private var visible: [NativeThreadSummary] { rows.filter { $0.archived == showingArchive } }

    var body: some View {
        NavigationStack {
            List {
                if let issue { Text(issue).font(.footnote).foregroundStyle(.red) }
                if !showingArchive {
                    Button {
                        newID = UUID()
                        creating = true
                    } label: { Label(chetString("newSession"), systemImage: "plus") }
                    .accessibilityIdentifier("chet.session.new")
                }
                ForEach(visible) { row in
                    sessionRow(row)
                }
                if rows.contains(where: \.archived) || showingArchive {
                    Button {
                        showingArchive.toggle()
                    } label: {
                        Label(chetString(showingArchive ? "sessions" : "archiveList"),
                              systemImage: showingArchive ? "bubble.left.and.bubble.right" : "archivebox")
                    }
                }
            }
            .disabled(busy)
            .overlay { if busy && rows.isEmpty { ProgressView() } }
            .refreshable { await load() }
            .navigationTitle(chetString(showingArchive ? "archiveList" : "sessions"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("chet.close")) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .task(id: hostVisible && phase == .active) {
            guard hostVisible, phase == .active else { return }
            await load()
        }
        .sheet(isPresented: $creating, onDismiss: {
            if let created { activate(created); dismiss() }
        }) {
            ThreadNameSheet(initial: "", action: chetString("newSession")) { title in
                created = try await client.createSession(profile.id, id: newID, title: title)
            }
        }
        .sheet(item: $editing) { row in
            ThreadNameSheet(initial: title(row), action: chetString("rename")) { name in
                replace(try await client.update(row.thread, fields: ["title": .string(name)]))
            }
        }
        .sheet(item: $preferences) { row in
            ChetRuntimePickerSheet(client: client, summary: row, onChange: replace)
        }
        .confirmationDialog(chetString("archiveConfirm"), isPresented: Binding(
            get: { archiving != nil }, set: { if !$0 { archiving = nil } }
        ), titleVisibility: .visible, presenting: archiving) { row in
            Button(chetString("archive"), role: .destructive) { archive(row, value: true) }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
    }

    private func title(_ row: NativeThreadSummary) -> String {
        row.title.isEmpty ? chetString(row.thread.isMain ? "mainSession" : "newSession") : row.title
    }

    private func sessionRow(_ row: NativeThreadSummary) -> some View {
        HStack(spacing: 8) {
            Button {
                if row.archived { archive(row, value: false) }
                else { activate(row); dismiss() }
            } label: {
                HStack(spacing: 10) {
                    ChetFace(profile: profile, size: 34)
                        .overlay(alignment: .bottomTrailing) {
                            if row.status.busy {
                                Circle().fill(NativeDesign.Palette.success).frame(width: 9, height: 9)
                                    .accessibilityLabel(L10n.t("chet.working"))
                            }
                        }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title(row)).lineLimit(1)
                        let subtitle = [row.runtime, row.raw["model"]?.threadString("model") ?? ""]
                            .filter { !$0.isEmpty }.joined(separator: " · ")
                        if !subtitle.isEmpty {
                            Text(subtitle).lineLimit(1).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                    if row.archived { Text(chetString("restore")).font(.callout).foregroundStyle(Color.accentColor) }
                    else if row.thread == selected { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
                    else if ThreadReadState.unread(row) {
                        Circle().fill(Color.accentColor).frame(width: 8, height: 8)
                            .accessibilityLabel(chetString("unread"))
                    }
                }.contentShape(Rectangle()).frame(minHeight: 46)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chet.session." + row.id)
            if !row.archived {
                Menu {
                    Button(chetString("rename"), systemImage: "pencil") { editing = row }
                    if !row.thread.isMain {
                        Button(chetString("runtime"), systemImage: "slider.horizontal.3") { preferences = row }
                        Button(chetString("archive"), systemImage: "archivebox", role: .destructive) {
                            if row.status.busy || drafts.containsDraft(row.thread) { archiving = row }
                            else { archive(row, value: true) }
                        }
                    }
                } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle()) }
                .buttonStyle(.borderless)
                .accessibilityLabel(chetString("choose"))
            }
        }
    }

    private func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.threads(chet: profile.id)
            try Task.checkCancellation()
            rows = result
            issue = nil
        } catch { if !Task.isCancelled { issue = ChetProblem.describe(error) } }
    }

    private func replace(_ row: NativeThreadSummary) {
        guard row.thread.chet == profile.id else { return }
        if let i = rows.firstIndex(where: { $0.thread == row.thread }) { rows[i] = row }
        if row.thread == selected && !row.archived { activate(row) }
    }

    private func archive(_ row: NativeThreadSummary, value: Bool) {
        guard !busy, !row.thread.isMain else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let result = try await client.update(row.thread, fields: ["archived": .bool(value)])
                guard result.archived == value else { throw ChetProblem.update }
                replace(result)
                if value {
                    if row.thread == selected, let main = rows.first(where: { $0.thread.isMain }) {
                        activate(main)
                        dismiss()
                    }
                } else {
                    showingArchive = false
                    activate(result)
                    dismiss()
                }
                issue = nil
            } catch { issue = ChetProblem.describe(error) }
        }
    }
}
#endif
