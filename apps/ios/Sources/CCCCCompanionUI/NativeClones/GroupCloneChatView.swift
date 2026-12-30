#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct GroupCloneChatView: View {
    let client: ChetClient
    @State private var row: NativeThreadSummary
    let drafts: ThreadDrafts
    let onChange: (NativeThreadSummary) -> Void
    let onDelete: (NativeThreadSummary) -> Void
    @State private var context: [ThreadContextLine] = []
    @State private var detailLoaded = false
    @State private var editing = false
    @State private var choosingModel = false
    @State private var confirming = false
    @State private var changing = false
    @State private var refresh = UUID()
    @State private var issue: ChetProblem?
    @State private var working = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible

    init(client: ChetClient, summary: NativeThreadSummary, drafts: ThreadDrafts,
         onChange: @escaping (NativeThreadSummary) -> Void, onDelete: @escaping (NativeThreadSummary) -> Void) {
        self.client = client
        _row = State(initialValue: summary)
        self.drafts = drafts
        self.onChange = onChange
        self.onDelete = onDelete
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let issue {
                    HStack {
                        Text(issue.localizedDescription)
                        Spacer()
                        Button(L10n.t("chet.retry")) { refresh = UUID() }
                    }.font(.footnote).padding(.horizontal)
                }
                if detailLoaded {
                    if row.source["available"]?.boolValue == false {
                        Text(chetString("sourceUnavailable")).font(.footnote).foregroundStyle(.secondary)
                    }
                    ThreadChatView(client: client, thread: row.thread, draft: drafts.draft(for: row.thread),
                                   profile: nil, context: context, dial: nil, openGroup: nil, refresh: refresh,
                                   visible: !editing && !choosingModel && !confirming && !changing) {
                        working = $0.busy
                    }
                    .id(row.thread)
                } else if issue == nil { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
                else { Spacer() }
            }
            .background(NativeDesign.Palette.canvas)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(L10n.t("chet.close"))
                }
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 7) {
                        CloneAvatar(client: client, summary: row, size: 32, working: working)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title).font(.headline).lineLimit(1)
                            Text(working ? L10n.t("chet.working") : (title == row.sourceName ? row.runtime : row.sourceName))
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button(chetString("rename"), systemImage: "pencil") { editing = true }
                        Button(chetString("model"), systemImage: "slider.horizontal.3") { choosingModel = true }
                        Button(chetString("cloneDelete"), systemImage: "trash", role: .destructive) { remove() }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityIdentifier("clone.menu")
                    .disabled(changing)
                }
            }
        }
        .task(id: hostVisible && phase == .active ? refresh : nil) {
            guard hostVisible, phase == .active else { return }
            do {
                let (current, lines) = try await client.detail(row.thread)
                try Task.checkCancellation()
                context = lines
                replace(current)
                detailLoaded = true
                issue = nil
            } catch { if !Task.isCancelled { issue = (error as? ChetProblem) ?? .connection } }
        }
        .sheet(isPresented: $editing) {
            ThreadNameSheet(initial: title, action: chetString("rename")) { name in
                replace(try await client.update(row.thread, fields: ["title": .string(name)]))
            }
        }
        .sheet(isPresented: $choosingModel) {
            ChetRuntimePickerSheet(client: client, summary: row) { changed in
                replace(changed)
                refresh = UUID()
            }
        }
        .confirmationDialog(chetString("cloneDeleteConfirm"), isPresented: $confirming, titleVisibility: .visible) {
            Button(chetString("cloneDelete"), role: .destructive) { remove(confirmed: true) }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
    }

    private var title: String { row.title.isEmpty ? row.sourceName : row.title }
    private func replace(_ value: NativeThreadSummary) {
        guard value.thread == row.thread else { return }
        row = value
        onChange(value)
    }

    private func remove(confirmed: Bool = false) {
        guard !changing else { return }
        changing = true
        Task {
            defer { changing = false }
            do {
                if !confirmed {
                    let (latest, _) = try await client.detail(row.thread)
                    if latest.hasWork || drafts.containsDraft(row.thread) || working {
                        confirming = true
                        return
                    }
                }
                try await client.deleteClone(row.thread)
                onDelete(row)
                dismiss()
            } catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }
}
#endif
