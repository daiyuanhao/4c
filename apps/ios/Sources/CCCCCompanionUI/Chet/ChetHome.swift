#if os(iOS)
import CCCCCompanionCore
import SwiftUI

/// The same pair of eyes as the Chet mark in the desktop app.
struct ChetFace: View {
    let profile: ChetProfile
    let size: CGFloat

    var tint: Color {
        let colors: [Color] = [
            Color(red: 0.29, green: 0.51, blue: 0.99), Color(red: 0.93, green: 0.42, blue: 0.26),
            Color(red: 0.38, green: 0.68, blue: 0.57), Color(red: 0.64, green: 0.47, blue: 0.91),
            Color(red: 0.83, green: 0.41, blue: 0.60), Color(red: 0.16, green: 0.65, blue: 0.79)
        ]
        guard let key = profile.id.chetID else { return colors[0] }
        let hash = key.utf8.reduce(0) { ($0 * 37 + Int($1)) % 65521 }
        return colors[1 + hash % (colors.count - 1)]
    }

    var body: some View {
        Circle()
            .fill(tint)
            .overlay {
                Circle().fill(RadialGradient(
                    colors: [.white.opacity(0.46), .clear, .black.opacity(0.16)],
                    center: UnitPoint(x: 0.34, y: 0.22), startRadius: 0, endRadius: size * 0.8
                ))
                HStack(spacing: size * 0.15) {
                    ForEach(0..<2) { _ in
                        Capsule().fill(.white).frame(width: size * 0.11, height: size * 0.25)
                    }
                }.offset(y: -size * 0.02)
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct ChetHome: View {
    let hosts: [HostRecord]
    @Binding var hostID: String?
    @Binding var inConversation: Bool
    let openWorkspace: () -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    let presented: Bool

    private var host: HostRecord? {
        hosts.first { $0.hostId == hostID } ?? hosts.first
    }

    var body: some View {
        if let host, let endpoint = ChetEndpoint(host: host) {
            ChetDirectory(endpoint: endpoint, query: $query, inConversation: $inConversation,
                          openWorkspace: openWorkspace) {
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
            .id(endpoint.base.absoluteString + host.hostId)
        }
    }
}

private struct ChetDirectory<Header: View>: View {
    @Environment(\.locale) private var locale
    @State private var client: ChetClient
    @State private var profiles: [ChetProfile] = []
    @State private var previews: [ChetAddress: ChetLine] = [:]
    @State private var selected: ChetProfile?
    @State private var loading = true
    @State private var problem: ChetProblem?
    @State private var showCreate = false
    @FocusState private var searching: Bool
    @State private var call: ChetCall?
    @State private var refreshID = UUID()
    @Binding var query: String
    @Binding var inConversation: Bool
    let openWorkspace: () -> Void
    let header: Header
    @Environment(\.scenePhase) private var scenePhase

    init(endpoint: ChetEndpoint, query: Binding<String>, inConversation: Binding<Bool>,
         openWorkspace: @escaping () -> Void, @ViewBuilder header: () -> Header) {
        _client = State(initialValue: ChetClient(endpoint: endpoint))
        _query = query
        _inConversation = inConversation
        self.openWorkspace = openWorkspace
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
                                    contact(profile)
                                }
                                .buttonStyle(.plain)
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
                            .padding(.leading, 20).padding(.trailing, 9)
                        }
                    }
                    .padding(.bottom, 16)
                }
                .scrollDismissesKeyboard(.immediately)
                .refreshable { await load() }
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
                ChetConversation(client: client, profile: profile, dial: { dial(profile) })
            }
            .sheet(isPresented: $showCreate) {
                ChetCreation(client: client) {
                    query = ""
                    refreshID = UUID()
                }
            }
        }
        .task(id: refreshID) { await load() }
        .onAppear { inConversation = selected != nil }
        .onChange(of: selected) {
            inConversation = selected != nil
            if selected == nil { refreshID = UUID() }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active, selected == nil, call == nil { refreshID = UUID() }
        }
        .fullScreenCover(item: $call, onDismiss: { refreshID = UUID() }) { current in
            ChetCallView(call: current)
        }
    }

    private func contact(_ profile: ChetProfile) -> some View {
        let line = previews[profile.id]
        return HStack(spacing: 13) {
            ChetFace(profile: profile, size: 46)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Text(profile.name).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    if let date = line?.date {
                        Text(date.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated).locale(locale)))
                            .font(.caption2).foregroundStyle(.secondary)
                            .lineLimit(1).layoutPriority(-1)
                    }
                }
                Text(line?.text.replacingOccurrences(of: "\n", with: " ") ??
                     (profile.runtime.isEmpty ? L10n.t("chet.start") : profile.runtime))
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 13)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func dial(_ profile: ChetProfile) {
        guard call == nil else { return }
        searching = false
        call = ChetCall(profile: profile, client: client)
    }

    private func load() async {
        loading = true
        defer { if !Task.isCancelled { loading = false } }
        do {
            let list = try await client.profiles()
            try Task.checkCancellation()
            profiles = list
            problem = nil
            loading = false
            for profile in list {
                try Task.checkCancellation()
                let recent = try? await client.history(profile.id, limit: 12)
                try Task.checkCancellation()
                previews[profile.id] = recent?.lines.last
            }
        } catch {
            guard !Task.isCancelled else { return }
            profiles = []
            previews = [:]
            problem = (error as? ChetProblem) ?? .connection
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
