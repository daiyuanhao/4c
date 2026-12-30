#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ChetHome: View {
    let hosts: [HostRecord]
    @Binding var hostID: String?
    @Binding var inConversation: Bool
    let openWorkspace: () -> Void
    let openGroup: (ChetAddress, String) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    let presented: Bool
    var isVisible: Bool = true

    private var host: HostRecord? {
        if let hostID { return hosts.first { $0.hostId == hostID } }
        return hosts.first
    }

    var body: some View {
        if let host {
            ChetDirectory(host: host, query: $query, inConversation: $inConversation,
                          openWorkspace: openWorkspace, openGroup: openGroup) {
                HStack(spacing: 8) {
                    if presented {
                        Button { dismiss() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(L10n.t("chet.close"))
                    }
                    Text("Chet").font(.largeTitle.bold())
                    Spacer()
                    Menu {
                        ForEach(hosts) { candidate in
                            Button {
                                query = ""
                                hostID = candidate.hostId
                            } label: {
                                if candidate.hostId == host.hostId {
                                    Label(candidate.displayName, systemImage: "checkmark")
                                } else {
                                    Text(candidate.displayName)
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "desktopcomputer")
                            Text(host.displayName).lineLimit(1).truncationMode(.middle)
                            if hosts.count > 1 { Image(systemName: "chevron.down").font(.caption2) }
                        }
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.secondary)
                        .frame(minHeight: 44)
                    }
                    .disabled(hosts.count < 2)
                }
            }
            .environment(\.threadHostVisible, isVisible)
            .id(host.hostId + "|" + host.deviceId + "|" + host.baseURL.absoluteString)
        } else {
            ContentUnavailableView {
                Label(L10n.t("chet.error.missing"), systemImage: "desktopcomputer")
            } actions: {
                ForEach(hosts) { candidate in
                    Button(candidate.displayName) { query = ""; hostID = candidate.hostId }
                }
                if presented { Button(L10n.t("chet.close")) { dismiss() } }
            }
        }
    }
}

private struct ChetDirectory<Header: View>: View {
    @StateObject private var client: ChetClient
    @State private var profiles: [ChetProfile] = []
    @State private var previewID: UUID?
    @State private var selected: ChetProfile?
    @State private var loading = true
    @State private var problem: ChetProblem?
    @State private var showCreate = false
    @State private var editingCoat: ChetProfile?
    @FocusState private var searching: Bool
    @State private var call: ChetCall?
    @State private var voiceAvailable = false
    @State private var refreshID = UUID()
    @Binding var query: String
    @Binding var inConversation: Bool
    let openWorkspace: () -> Void
    let openGroup: (ChetAddress, String) -> Void
    let header: Header
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.threadHostVisible) private var hostVisible

    init(host: HostRecord, query: Binding<String>, inConversation: Binding<Bool>,
         openWorkspace: @escaping () -> Void, openGroup: @escaping (ChetAddress, String) -> Void,
         @ViewBuilder header: () -> Header) {
        // Recreate only when the host or its address changes.
        _client = StateObject(wrappedValue: ChetClient(client: NativeWorkspaceClient(host: host)))
        _query = query
        _inConversation = inConversation
        self.openWorkspace = openWorkspace
        self.openGroup = openGroup
        self.header = header()
    }

    private var matches: [ChetProfile] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return profiles }
        return profiles.filter {
            $0.name.localizedCaseInsensitiveContains(text) || $0.runtime.localizedCaseInsensitiveContains(text)
        }
    }

    var body: some View {
        // Read the capability here so rows already mounted by LazyVStack also update.
        let canCall = voiceAvailable && problem == nil
        let directoryVisible = hostVisible && scenePhase == .active && selected == nil && call == nil && !showCreate && editingCoat == nil
        let visiblePreviews = directoryVisible ? previewID : nil
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    header
                    Button { searching = false; showCreate = true } label: {
                        Image(systemName: "plus").font(.title3.weight(.medium)).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel(L10n.t("chet.new"))
                    .disabled(problem == .login || loading)
                }
                .foregroundStyle(.primary)
                .padding(.leading, 20).padding(.trailing, 8).padding(.vertical, 12)
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(matches) { profile in
                            HStack(spacing: 6) {
                                Button { searching = false; selected = profile } label: {
                                    ChetContact(profile: profile, client: client, refresh: visiblePreviews)
                                }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    Button(L10n.t("chet.avatarColor"), systemImage: "paintpalette") {
                                        searching = false
                                        editingCoat = profile
                                    }
                                }
                                if canCall {
                                    Button { dial(profile) } label: {
                                        Image(systemName: "phone")
                                            .font(.system(size: 17, weight: .medium))
                                            .foregroundStyle(CompanionTheme.inkSecondary)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Circle())
                                    }
                                    .accessibilityLabel(L10n.f("chet.call", profile.name))
                                    .accessibilityIdentifier("chet.dial." + (profile.id.chetID ?? "default"))
                                }
                            }
                            .padding(.leading, 20).padding(.trailing, 9)
                        }
                    }
                    .padding(.bottom, 16)
                }
                .scrollDismissesKeyboard(.immediately)
                .refreshable {
                    await load()
                    await checkVoice()
                }
                .overlay {
                    if loading && profiles.isEmpty {
                        ProgressView()
                    } else if let problem {
                        ContentUnavailableView {
                            Label(problem.localizedDescription, systemImage: problem == .login ? "person.crop.circle" : "wifi.exclamationmark")
                        } actions: {
                            Button(L10n.t(problem == .login ? "chet.workspace" : "chet.retry")) {
                                if problem == .login { openWorkspace() }
                                else { refreshID = UUID() }
                            }
                        }
                    } else if matches.isEmpty {
                        ContentUnavailableView.search(text: query)
                    }
                }
                if problem == nil {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField(L10n.t("chet.search"), text: $query)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($searching).submitLabel(.search).onSubmit { searching = false }
                        if !query.isEmpty {
                            Button { query = "" } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            }
                            .accessibilityLabel(L10n.t("chet.clear"))
                        }
                    }
                    .padding(.horizontal, 15).frame(minHeight: 44)
                    .background(.secondary.opacity(0.11), in: Capsule())
                    .padding(.horizontal, 16).padding(.vertical, 12)
                }
            }
            .background(CompanionTheme.canvas)
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(item: $selected) { profile in
                ChetConversation(client: client, profile: profile, dial: canCall ? { dial(profile) } : nil,
                                 callPresented: call != nil, openGroup: { openGroup(profile.id, $0) })
                    .id(profile.id)
            }
            .sheet(item: $editingCoat) { ChetCoatPicker(profile: $0) }
            .sheet(isPresented: $showCreate) {
                ChetCreation(client: client) {
                    query = ""
                    previewID = nil
                }
            }
        }
        .task(id: directoryVisible ? refreshID : nil) {
            guard directoryVisible else { return }
            await load()
        }
        // One host-wide check per refresh/foreground, never one per visible contact.
        .task(id: hostVisible && scenePhase == .active && call == nil && problem == nil ? refreshID : nil) {
            // Opening a contact must not cancel its in-flight host capability check.
            guard hostVisible, scenePhase == .active, call == nil, problem == nil else { return }
            await checkVoice()
        }
        .onAppear { inConversation = selected != nil }
        .onChange(of: selected) {
            inConversation = selected != nil
            if selected != nil { previewID = nil }
        }
        .fullScreenCover(item: $call) { current in
            ChetCallView(call: current)
        }
    }

    private func dial(_ profile: ChetProfile) {
        guard voiceAvailable, call == nil else { return }
        searching = false
        call = ChetCall(profile: profile, client: client)
    }

    private func checkVoice() async {
        guard !Task.isCancelled else { return }
        voiceAvailable = false
        guard scenePhase == .active, problem == nil else { return }
        let available = await client.supportsCodexVoice()
        guard !Task.isCancelled, scenePhase == .active, problem == nil else { return }
        voiceAvailable = available
    }

    private func load() async {
        loading = true
        defer { if !Task.isCancelled { loading = false } }
        do {
            let list = try await client.profiles()
            try Task.checkCancellation()
            profiles = list
            problem = nil
            previewID = UUID()
        } catch {
            guard !Task.isCancelled else { return }
            profiles = []
            previewID = nil
            problem = (error as? ChetProblem) ?? .connection
        }
    }
}

/// Only mounted rows request a preview. Offscreen rows cannot delay opening a chat.
private struct ChetContact: View {
    let profile: ChetProfile
    let client: ChetClient
    let refresh: UUID?
    @Environment(\.locale) private var locale
    @State private var preview: String?
    @State private var date: Date?

    var body: some View {
        HStack(spacing: 13) {
            ChetFace(profile: profile, size: 46)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Text(profile.name).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    if let date {
                        Text(date.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated).locale(locale)))
                            .font(.caption2).foregroundStyle(.secondary)
                            .lineLimit(1).layoutPriority(-1)
                    }
                }
                Text(preview ?? (profile.runtime.isEmpty ? L10n.t("chet.start") : profile.runtime))
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 13)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .task(id: refresh) {
            guard refresh != nil, !Task.isCancelled else { return }
            let recent = try? await client.history(profile.id, limit: 12)
            guard !Task.isCancelled else { return }
            let line = recent?.lines.last
            preview = line.map { String($0.text.prefix(180)).replacingOccurrences(of: "\n", with: " ") }
            date = line?.date
        }
    }
}

private struct ChetCreation: View {
    let client: ChetClient
    let created: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var runtime = "codex"
    @State private var errorMessage: String?
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            Form {
                TextField(L10n.t("chet.name"), text: $name)
                Picker(L10n.t("chet.runtime"), selection: $runtime) {
                    Text("Codex").tag("codex")
                    Text("Claude Code").tag("claude")
                    Text("Antigravity").tag("antigravity")
                }
                if let errorMessage { Text(errorMessage).foregroundStyle(.red) }
            }
            .navigationTitle(L10n.t("chet.new"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.t("chet.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("chet.create")) {
                        submitting = true
                        Task {
                            defer { submitting = false }
                            do {
                                try await client.create(name.trimmingCharacters(in: .whitespacesAndNewlines), runtime: runtime)
                                created()
                                dismiss()
                            } catch { errorMessage = ChetProblem.describe(error) }
                        }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || submitting)
                }
            }
        }.presentationDetents([.medium, .large])
    }
}
#endif
