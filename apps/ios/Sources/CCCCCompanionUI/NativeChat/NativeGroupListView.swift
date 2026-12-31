#if os(iOS)
import CCCCCompanionCore
import SwiftUI

private struct ChatVisibilityKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    var nativeChatVisible: Bool {
        get { self[ChatVisibilityKey.self] }
        set { self[ChatVisibilityKey.self] = newValue }
    }
}

struct NativeGroupListView: View {
    let hosts: [HostRecord]
    @Binding var activeHostID: String?
    let target: NativeWorkspaceTarget?
    let isVisible: Bool
    let onLogin: (HostRecord) -> Void
    let onManage: (NativeWorkspaceClient, String) -> Void
    let onRoute: (NativeWorkspaceTarget?) -> Void
    let onArchived: (String, Set<String>) -> Void

    init(hosts: [HostRecord], activeHostID: Binding<String?>, target: NativeWorkspaceTarget?, isVisible: Bool = true,
         onLogin: @escaping (HostRecord) -> Void,
         onManage: @escaping (NativeWorkspaceClient, String) -> Void,
         onRoute: @escaping (NativeWorkspaceTarget?) -> Void = { _ in },
         onArchived: @escaping (String, Set<String>) -> Void = { _, _ in }) {
        self.hosts = hosts
        _activeHostID = activeHostID
        self.target = target
        self.isVisible = isVisible
        self.onLogin = onLogin
        self.onManage = onManage
        self.onRoute = onRoute
        self.onArchived = onArchived
    }
    @State private var destination: NativeWorkspaceTarget?

    private var available: [HostRecord] { hosts.filter { !$0.isRevoked && !$0.isDemo } }
    private var selected: HostRecord? {
        available.first { $0.hostId == activeHostID } ?? available.first
    }

    var body: some View {
        Group {
            if let selected {
                GroupDirectory(host: selected, hosts: available, activeHostID: $activeHostID,
                               destination: $destination, onLogin: onLogin, onManage: onManage,
                               onRoute: onRoute, onArchived: onArchived)
                    .id(selected.hostId + "|" + selected.baseURL.absoluteString + "|" + selected.deviceId)
            } else {
                ContentUnavailableView(chatText("groups.empty"), systemImage: "rectangle.stack")
            }
        }
        .background(ChatPalette.canvas)
        .environment(\.nativeChatVisible, isVisible)
        .onChange(of: target?.id, initial: true) { _, _ in route() }
        .onChange(of: available.map(\.hostId)) { _, values in
            if let target, !values.contains(activeHostID ?? ""), values.contains(target.hostID) { route() }
            else if !values.contains(activeHostID ?? "") { activeHostID = values.first }
        }
    }

    private func route() {
        guard let target, !target.groupID.isEmpty,
              available.contains(where: { $0.hostId == target.hostID }) else { return }
        destination = target
        activeHostID = target.hostID
    }
}

private struct ChatRoute: Hashable {
    let groupID: String
    let title: String
    let eventID: String?
    let nonce: UUID
}

@MainActor @Observable
private final class GroupDirectoryState {
    let client: NativeWorkspaceClient
    var groups: [WorkspaceGroup] = []
    var archived = Set<String>()
    var pinned: [String] = []
    var counts: [String: JSONValue] = [:]
    var loading = true
    var online = false
    enum AccessGate { case signedOut, adminRequired }
    private(set) var accessGate: AccessGate?
    var needsLogin: Bool { accessGate != nil }
    var loginRequest = 0
    var saving = false
    var error: String?
    @ObservationIgnored private var refreshGeneration = 0
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var dirty = false
    @ObservationIgnored private var accountKey = ""
    @ObservationIgnored private var allOrder: [String] = []

    init(host: HostRecord) {
        client = NativeWorkspaceClient(host: host)
    }

    func refresh() async {
        guard !saving else { return }
        refreshGeneration += 1
        let generation = refreshGeneration
        defer { if generation == refreshGeneration { loading = false } }
        do {
            let session = try await client.session()
            guard generation == refreshGeneration, !Task.isCancelled else { return }
            guard session.isAdmin else {
                clearForLogin(session.authenticated ? .adminRequired : .signedOut)
                return
            }
            let key = "4c.native.pins.\(client.hostID).\(session.userID)"
            if key != accountKey {
                accountKey = key
                groups = []
                counts = [:]
            }
            let result = try await client.perform("/api/v1/groups")
            guard generation == refreshGeneration, !Task.isCancelled else { return }
            let layout = result["group_layout"]
            let list = (result["groups"]?.arrayValue ?? []).compactMap(WorkspaceGroup.init(json:))
            let ids = list.map(\.id)
            var seen = Set<String>()
            allOrder = ((layout?.chatList("order") ?? []) + ids).filter { seen.insert($0).inserted }
            let byID = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let ordered = allOrder.compactMap { byID[$0] }
            if groups != ordered { groups = ordered }
            archived = Set(layout?.chatList("archived") ?? [])
            let stored = Set(UserDefaults.standard.stringArray(forKey: accountKey) ?? [])
            pinned = Array(ordered.prefix(while: { stored.contains($0.id) }).map(\.id))
            error = nil
            online = true
            accessGate = nil
            loading = false
            if let summary = try? await client.perform("/api/v1/needs-you"),
               generation == refreshGeneration, !Task.isCancelled {
                var next: [String: JSONValue] = [:]
                for item in summary["groups"]?.arrayValue ?? [] { next[item.chatString("group_id")] = item }
                if counts != next { counts = next }
            }
        } catch {
            guard generation == refreshGeneration, !Task.isCancelled else { return }
            report(error)
        }
    }

    private func clearForLogin(_ gate: AccessGate = .signedOut) {
        if gate == .signedOut && accessGate != .signedOut { loginRequest += 1 }
        accessGate = gate
        online = false
        groups = []
        counts = [:]
        archived = []
        pinned = []
        accountKey = ""
        error = nil
    }

    private func report(_ failure: any Error) {
        if let e = failure as? WorkspaceError, e.status == 401 || e.code == "auth_required" {
            clearForLogin()
        } else {
            online = false
            error = chatText("groups.unavailable")
        }
    }

    func toggle(_ group: WorkspaceGroup, archive: Bool) async {
        guard !saving, !needsLogin, groups.contains(where: { $0.id == group.id }) else { return }
        saving = true
        refreshGeneration += 1
        var order = allOrder
        var pins = pinned
        var hide = archived
        var body: [String: JSONValue] = [:]
        if archive {
            if !hide.insert(group.id).inserted { hide.remove(group.id) }
            body["archived"] = .array(hide.sorted().map(JSONValue.string))
        } else {
            order.removeAll { $0 == group.id }
            if pins.contains(group.id) {
                pins.removeAll { $0 == group.id }
                order.insert(group.id, at: min(pins.count, order.count))
            } else {
                pins.insert(group.id, at: 0)
                order.insert(group.id, at: 0)
            }
            body["order"] = .array(order.map(JSONValue.string))
        }
        do {
            _ = try await client.perform("/api/v1/group-layout", method: "PUT", body: .object(body))
            if !archive { UserDefaults.standard.set(pins, forKey: accountKey) }
            pinned = pins
            archived = hide
            allOrder = order
            let index = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
            groups.sort { index[$0.id, default: .max] < index[$1.id, default: .max] }
            error = nil
        } catch { report(error) }
        saving = false
    }

    private func invalidate() {
        dirty = true
        guard refreshTask == nil else { return }
        refreshTask = Task { [weak self] in
            while let self, self.dirty {
                do { try await Task.sleep(for: .milliseconds(650)) } catch { return }
                self.dirty = false
                await self.refresh()
                if Task.isCancelled { return }
            }
            self?.refreshTask = nil
        }
    }

    func observe() async {
        defer {
            refreshTask?.cancel()
            refreshTask = nil
            dirty = false
        }
        await refresh()
        while !Task.isCancelled && !needsLogin {
            do {
                for try await _ in client.events() {
                    guard !Task.isCancelled else { return }
                    invalidate()
                    if needsLogin { return }
                }
            } catch {
                guard !Task.isCancelled else { return }
                report(error)
            }
            guard !needsLogin, !Task.isCancelled else { break }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { await refresh() }
        }
    }
}

private struct GroupDirectory: View {
    let host: HostRecord
    let hosts: [HostRecord]
    @Binding var activeHostID: String?
    @Binding var destination: NativeWorkspaceTarget?
    let onLogin: (HostRecord) -> Void
    let onManage: (NativeWorkspaceClient, String) -> Void
    let onRoute: (NativeWorkspaceTarget?) -> Void
    let onArchived: (String, Set<String>) -> Void
    @State private var state: GroupDirectoryState
    @State private var path: [ChatRoute] = []
    @State private var query = ""
    @State private var archivedOnly = false
    @State private var creating = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.nativeChatVisible) private var isVisible

    init(host: HostRecord, hosts: [HostRecord], activeHostID: Binding<String?>,
         destination: Binding<NativeWorkspaceTarget?>, onLogin: @escaping (HostRecord) -> Void,
         onManage: @escaping (NativeWorkspaceClient, String) -> Void,
         onRoute: @escaping (NativeWorkspaceTarget?) -> Void,
         onArchived: @escaping (String, Set<String>) -> Void) {
        self.host = host
        self.hosts = hosts
        _activeHostID = activeHostID
        _destination = destination
        self.onLogin = onLogin
        self.onManage = onManage
        self.onRoute = onRoute
        self.onArchived = onArchived
        _state = State(initialValue: GroupDirectoryState(host: host))
    }

    private var filtered: [WorkspaceGroup] {
        state.groups.filter {
            state.archived.contains($0.id) == archivedOnly &&
                (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query)
                 || $0.topic.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query))
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if let error = state.error {
                    Button { Task { await state.refresh() } } label: {
                        Label(error, systemImage: "arrow.clockwise").foregroundStyle(ChatPalette.warning)
                    }
                }
                ForEach(filtered) { group in
                    Button { open(group.id) } label: { row(group) }
                        .buttonStyle(.plain)
                        .listRowBackground(ChatPalette.canvas)
                        .accessibilityIdentifier("native.group." + group.id)
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) { archive(group) }
                        .swipeActions(edge: .leading) { pin(group) }
                        .contextMenu {
                            pin(group)
                            archive(group)
                            Button { onManage(state.client, group.id) } label: {
                                Label(chatText("common.more"), systemImage: "ellipsis.circle")
                            }
                        }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(ChatPalette.canvas)
            .overlay { placeholder }
            .refreshable { await state.refresh() }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: chatText("groups.search"))
            .navigationTitle(chatText(archivedOnly ? "groups.archived" : "groups.title"))
            .navigationBarTitleDisplayMode(.large)
            .toolbar { tools }
            .navigationDestination(for: ChatRoute.self) { route in
                NativeGroupChatView(client: state.client, groupID: route.groupID,
                                    groupTitle: route.title, focusEventID: route.eventID,
                                    onManage: onManage, onLogin: onLogin)
                    .id(route.nonce)
            }
            .sheet(isPresented: $creating) {
                let transport = ClosureWorkspaceToolsTransport { [client = state.client] path, method, body, query in
                    try await client.perform(path, method: method, body: body, query: query)
                }
                NativeCreateGroupSheet(service: RESTWorkspaceToolsService(transport: transport)) { groupID in
                    creating = false
                    open(groupID)
                }
            }
        }
        .task(id: path.isEmpty && isVisible && !creating && phase == .active && !state.needsLogin) {
            if path.isEmpty && isVisible && !creating && phase == .active && !state.needsLogin { await state.observe() }
        }
        .onChange(of: destination?.id, initial: true) { _, _ in routeIfReady() }
        .onChange(of: state.online) { _, online in
            if online {
                onArchived(host.hostId, state.archived)
                routeIfReady()
            }
        }
        .onChange(of: state.archived) { _, ids in
            if state.online { onArchived(host.hostId, ids) }
        }
        .onChange(of: state.loginRequest) { _, _ in
            if isVisible && path.isEmpty { onLogin(host) }
        }
        .onChange(of: path) { previous, current in
            if let route = current.last {
                onRoute(NativeWorkspaceTarget(hostID: host.hostId, groupID: route.groupID))
            } else if !previous.isEmpty { onRoute(nil) }
        }
    }

    private func routeIfReady() {
        guard let target = destination, target.hostID == host.hostId, state.online else { return }
        destination = nil
        open(target.groupID, eventID: target.eventID)
    }

    private func open(_ groupID: String, eventID: String? = nil) {
        let title = state.groups.first { $0.id == groupID }?.title ?? groupID
        path = [ChatRoute(groupID: groupID, title: title, eventID: eventID, nonce: UUID())]
    }

    @ViewBuilder private var placeholder: some View {
        if let gate = state.accessGate {
            VStack(spacing: 0) {
                NativeEmptyState(
                    systemImage: "lock",
                    title: chatText(gate == .adminRequired ? "auth.groupsAdminOnly" : "auth.groupsSignIn"),
                    actionTitle: chatText(gate == .adminRequired ? "auth.switchAccount" : "auth.title"),
                    onAction: { onLogin(host) }
                )
                Button(chatText("common.retry")) { Task { await state.refresh() } }
                    .frame(minHeight: 44)
            }
        } else if state.loading && state.groups.isEmpty {
            ProgressView()
        } else if filtered.isEmpty && state.error == nil {
            ContentUnavailableView(chatText(!query.isEmpty ? "groups.noResults" :
                    (archivedOnly ? "groups.archivedEmpty" : "groups.empty")), systemImage: "bubble.left.and.bubble.right")
        }
    }

    @ToolbarContentBuilder private var tools: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                ForEach(hosts) { candidate in
                    Button {
                        destination = nil
                        onRoute(nil)
                        activeHostID = candidate.hostId
                    } label: {
                        if candidate.hostId == host.hostId {
                            Label(candidate.displayName, systemImage: "checkmark")
                        } else { Text(candidate.displayName) }
                    }
                }
                Divider()
                Button(chatText("auth.signIn"), systemImage: "person.badge.key") { onLogin(host) }
            } label: {
                HStack(spacing: 6) {
                    Circle().fill(state.online ? ChatPalette.success : ChatPalette.inkTertiary).frame(width: 7, height: 7)
                    Text(host.displayName).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Image(systemName: "chevron.down").font(.caption2)
                }.frame(maxWidth: 206)
            }.accessibilityIdentifier("native.groups.host")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button { archivedOnly.toggle() } label: {
                Image(systemName: archivedOnly ? "tray.full" : "archivebox")
            }.accessibilityLabel(chatText(archivedOnly ? "groups.all" : "groups.archived"))
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button { creating = true } label: { Image(systemName: "plus") }
                .disabled(!state.online)
                .accessibilityLabel(chatText("groups.create"))
                .accessibilityIdentifier("native.groups.create")
        }
    }

    private func row(_ group: WorkspaceGroup) -> some View {
        let counts = state.counts[group.id]
        let unread = counts?.chatCount("unread_count") ?? group.raw.chatCount("unread_count")
        let active = group.raw["runtime_status"]?["runtime_running"]?.boolValue ??
            group.raw["running"]?.boolValue ?? ((counts?.chatCount("running_count") ?? 0) > 0)
        let actors = group.raw["actor_summaries"]?.arrayValue ?? []
        return HStack(spacing: 13) {
            ZStack(alignment: .bottomTrailing) {
                RoundedRectangle(cornerRadius: 14).fill(ChatPalette.secondarySurface)
                    .frame(width: 46, height: 46)
                    .overlay { Image(systemName: "number").font(.title2.weight(.medium)) }
                Circle().fill(active ? ChatPalette.success : ChatPalette.inkTertiary)
                    .frame(width: 11, height: 11).overlay(Circle().stroke(ChatPalette.canvas, lineWidth: 2))
            }
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 5) {
                    Text(group.title).font(.body.weight(.semibold)).lineLimit(1)
                    if state.pinned.contains(group.id) { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
                }
                Text(group.topic.isEmpty ? actors.map { $0.chatString("title").isEmpty ? $0.chatString("id") : $0.chatString("title") }
                    .filter { !$0.isEmpty }.joined(separator: " · ") : group.topic)
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 8)
            if unread > 0 {
                Text(unread > 99 ? "99+" : String(unread)).font(.caption.bold()).monospacedDigit()
                    .padding(.horizontal, 7).frame(minHeight: 22)
                    .foregroundStyle(ChatPalette.inkInverse).background(ChatPalette.accentPrimary, in: Capsule())
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(.vertical, 7).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(chatText(active ? "groups.active" : "groups.inactive") + (unread > 0 ? " \(unread)" : ""))
    }

    private func pin(_ group: WorkspaceGroup) -> some View {
        let pinned = state.pinned.contains(group.id)
        return Button { Task { await state.toggle(group, archive: false) } } label: {
            Label(chatText(pinned ? "groups.unpin" : "groups.pin"), systemImage: pinned ? "pin.slash" : "pin")
        }.tint(.orange).disabled(state.saving)
    }

    private func archive(_ group: WorkspaceGroup) -> some View {
        Button { Task { await state.toggle(group, archive: true) } } label: {
            Label(chatText(archivedOnly ? "groups.restore" : "groups.archive"),
                  systemImage: archivedOnly ? "arrow.uturn.backward" : "archivebox")
        }.tint(.blue).disabled(state.saving)
    }
}
#endif
