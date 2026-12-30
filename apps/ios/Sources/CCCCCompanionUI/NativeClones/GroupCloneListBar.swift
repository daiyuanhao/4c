#if os(iOS)
import CCCCCompanionCore
import SwiftUI

/// Store only the last result identifier. The Group, host and Chet owner all
/// participate in the key; two machines can legally use the same session UUID.
enum ThreadReadState {
    private static func key(_ thread: NativeThread) -> String {
        "cccc.thread.read.\(thread.hostID.utf8.count).\(thread.hostID)\(thread.resource)"
    }
    static func mark(_ id: String?, thread: NativeThread) {
        UserDefaults.standard.set(id, forKey: key(thread))
    }
    static func unread(_ row: NativeThreadSummary) -> Bool {
        !row.latest.isEmpty && UserDefaults.standard.string(forKey: key(row.thread)) != row.latest
    }
}

/// Report only presentations owned by the strip. The host must keep the
/// strip mounted while pausing its own ledger and headless subscriptions.
struct GroupClonePresentedKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

/// An outer cover (login, management or lock) is independent of any sheet
/// that the thread itself presents. This value also propagates into sheets.
private struct ThreadHostVisibility: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    var threadHostVisible: Bool {
        get { self[ThreadHostVisibility.self] }
        set { self[ThreadHostVisibility.self] = newValue }
    }
}

struct GroupCloneListBar: View {
    let client: NativeWorkspaceClient
    let groupID: String
    @Binding var branchEventID: String?
    var isVisible: Bool = true

    var body: some View {
        CloneStrip(client: ChetClient(client: client), groupID: groupID, branchEventID: $branchEventID)
            .environment(\.threadHostVisible, isVisible)
            .id(client.hostID + "|" + client.host.deviceId + "|" + client.host.baseURL.absoluteString + "|" + groupID)
    }
}

private struct BranchRequest: Identifiable {
    let id = UUID()
    let source: String
}

private struct CloneStrip: View {
    let client: ChetClient
    let groupID: String
    @Binding var branchEventID: String?
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible
    @State private var rows: [NativeThreadSummary] = []
    @State private var selected: NativeThreadSummary?
    @State private var editing: NativeThreadSummary?
    @State private var confirming: NativeThreadSummary?
    @State private var drafts = ThreadDrafts()
    @State private var request: BranchRequest?
    @State private var failedRequest: BranchRequest?
    @State private var issue: ChetProblem?
    @State private var changing = false
    @State private var refresh = UUID()

    private var active: Bool { hostVisible && phase == .active }
    private var presented: Bool { selected != nil || editing != nil || confirming != nil }
    private var canRefresh: Bool { active && !presented && !changing && request == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !rows.isEmpty || request != nil {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        if request != nil { ProgressView().controlSize(.small) }
                        ForEach(rows) { row in
                            Button { selected = row } label: {
                                chip(row).contentShape(Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("clone.open." + row.id)
                            .contextMenu {
                                Button(chetString("rename"), systemImage: "pencil") { editing = row }
                                Button(chetString("cloneDelete"), systemImage: "trash", role: .destructive) {
                                    checkDeletion(row)
                                }
                            }
                        }
                    }.padding(.horizontal, 14)
                }.scrollIndicators(.hidden).frame(height: 48).disabled(changing || request != nil)
            }
            if let issue {
                HStack {
                    Text(issue.localizedDescription).font(.footnote)
                    Spacer()
                    if let failedRequest {
                        Button(L10n.t("chet.retry")) { request = failedRequest; self.failedRequest = nil; self.issue = nil }
                    }
                    Button { self.issue = nil; failedRequest = nil } label: {
                        Image(systemName: "xmark").frame(width: 36, height: 40)
                    }.accessibilityLabel(L10n.t("chet.close"))
                }.padding(.horizontal)
            }
            // Keep the branch listener alive even with no clones and zero visible height.
            Color.clear.frame(height: 0).accessibilityHidden(true)
        }
        .preference(key: GroupClonePresentedKey.self, value: presented)
        .onChange(of: active ? branchEventID : nil, initial: true) { _, event in
            guard let event, !event.isEmpty else { return }
            branchEventID = nil
            guard request == nil, !changing else { issue = .busy; return }
            request = failedRequest?.source == event ? failedRequest : BranchRequest(source: event)
            failedRequest = nil
            issue = nil
        }
        .task(id: active ? request?.id : nil) {
            guard active, let request else { return }
            do {
                let row = try await client.branch(group: groupID, event: request.source, id: request.id)
                try Task.checkCancellation()
                if self.request?.id == request.id {
                    replace(row)
                    selected = row
                }
            } catch {
                if !Task.isCancelled {
                    failedRequest = request
                    issue = (error as? ChetProblem) ?? .connection
                }
            }
            // On a cover, resume with the same idempotency ID.
            if !Task.isCancelled && self.request?.id == request.id { self.request = nil }
        }
        .task(id: canRefresh ? refresh : nil) {
            guard canRefresh else { return }
            while !Task.isCancelled {
                do {
                    let result = try await client.clones(in: groupID)
                    try Task.checkCancellation()
                    if rows != result { rows = result }
                } catch ChetProblem.login {
                    if !Task.isCancelled { rows = []; drafts = ThreadDrafts() }
                    return
                } catch ChetProblem.update { return }
                catch { if Task.isCancelled { return } }
                if Task.isCancelled { return }
                try? await Task.sleep(for: .seconds(rows.contains(where: { $0.status.busy }) ? 3 : 12))
            }
        }
        .sheet(item: $selected, onDismiss: { refresh = UUID() }) { row in
            GroupCloneChatView(client: client, summary: row, drafts: drafts,
                               onChange: replace, onDelete: forget)
        }
        .sheet(item: $editing) { row in
            ThreadNameSheet(initial: label(row), action: chetString("rename")) { name in
                let result = try await client.update(row.thread, fields: ["title": .string(name)])
                replace(result)
            }
        }
        .confirmationDialog(chetString("cloneDeleteConfirm"), isPresented: Binding(
            get: { confirming != nil }, set: { if !$0 { confirming = nil } }
        ), titleVisibility: .visible, presenting: confirming) { row in
            Button(chetString("cloneDelete"), role: .destructive) { remove(row) }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
    }

    private func chip(_ row: NativeThreadSummary) -> some View {
        HStack(spacing: 7) {
            CloneAvatar(client: client, summary: row, size: 25)
            Text(label(row)).font(.subheadline.weight(.medium)).lineLimit(1).frame(maxWidth: 168)
            if ThreadReadState.unread(row) {
                Circle().fill(Color.accentColor).frame(width: 7, height: 7)
                    .accessibilityLabel(chetString("unread"))
            }
        }
        .padding(.leading, 6).padding(.trailing, 11).frame(minHeight: 36)
        .background(NativeDesign.Palette.secondarySurface, in: Capsule())
        .frame(minHeight: 44)
    }

    private func label(_ row: NativeThreadSummary) -> String { row.title.isEmpty ? row.sourceName : row.title }

    private func replace(_ row: NativeThreadSummary) {
        guard row.thread.groupID == groupID, row.thread.hostID == client.hostID else { return }
        if let i = rows.firstIndex(where: { $0.id == row.id }) { rows[i] = row }
        else { rows.append(row) }
        refresh = UUID()
    }

    private func forget(_ row: NativeThreadSummary) {
        rows.removeAll { $0.thread == row.thread }
        drafts.remove(row.thread)
        ThreadReadState.mark(nil, thread: row.thread)
        refresh = UUID()
    }

    private func checkDeletion(_ row: NativeThreadSummary) {
        guard !changing else { return }
        changing = true
        Task {
            defer { changing = false }
            do {
                let (current, _) = try await client.detail(row.thread)
                if current.hasWork || drafts.containsDraft(row.thread) { confirming = current }
                else {
                    try await client.deleteClone(row.thread)
                    forget(row)
                }
            } catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }

    private func remove(_ row: NativeThreadSummary) {
        guard !changing else { return }
        changing = true
        Task {
            defer { changing = false }
            do { try await client.deleteClone(row.thread); forget(row) }
            catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }
}

struct CloneAvatar: View {
    let client: ChetClient
    let summary: NativeThreadSummary
    let size: CGFloat
    var working: Bool? = nil
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible
    @State private var avatar: UIImage?

    private var badge: NativeAvatarBadge? {
        guard let raw = summary.source["avatar_badge"], !raw.threadString("text").isEmpty else { return nil }
        return NativeAvatarBadge(text: raw.threadString("text"),
                                 color: NativeAvatarBadgeColor(rawValue: raw.threadString("color")) ?? .slate)
    }

    var body: some View {
        Group {
            if let avatar {
                Image(uiImage: avatar).resizable().scaledToFill()
                    .frame(width: size, height: size).clipShape(Circle())
            } else {
                NativeActorAvatar(badge: badge, runtime: summary.source.threadString("runtime"),
                                  title: summary.sourceName, size: size)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if working ?? summary.status.busy {
                Circle().fill(NativeDesign.Palette.success).frame(width: 9, height: 9)
                    .overlay(Circle().stroke(NativeDesign.Palette.canvas, lineWidth: 1.5))
                    .accessibilityLabel(L10n.t("chet.working"))
            }
        }
        .onDisappear { avatar = nil }
        .task(id: hostVisible && phase == .active ? summary.source.threadString("avatar_url") : nil) {
            avatar = nil
            guard hostVisible, phase == .active else { return }
            let path = summary.source.threadString("avatar_url")
            guard let groupID = summary.thread.groupID, client.hostID == summary.thread.hostID else { return }
            let prefix = "/api/v1/groups/\(groupID)/blobs/"
            guard path.hasPrefix(prefix) else { return }
            let name = path.dropFirst(prefix.count)
            guard !name.isEmpty, !name.contains(".."), name.allSatisfy({ $0.isLetter || $0.isNumber || "._-".contains($0) }),
                  let url = try? await client.workspace.download(path) else { return }
            let result = await ThreadImageCache.shared.read(url, pixels: 120)
            if !Task.isCancelled { avatar = result }
        }
    }
}
#endif
