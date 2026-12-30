#if os(iOS)
import CCCCCompanionCore
import Foundation
import Observation

struct ChatScroll: Equatable {
    enum Destination: Equatable { case bottom, message(String) }
    let id = UUID()
    let destination: Destination
}

@MainActor @Observable
final class NativeChatStore {
    let client: NativeWorkspaceClient
    let scope: ChatScope
    let live = NativeLiveTurns()
    let cache = ChatRenderCache()
    var title: String
    var loading = true
    var olderLoading = false
    var hasEarlier = false
    var hasLater = false
    var reconnecting = false
    var needsLogin = false
    var error: String?
    var actors: [WorkspaceActor] = []
    var remoteActorIDs = Set<String>()
    var handle = ""
    var readOnly = false
    var rows: [NativeChatItem] = []
    var scroll: ChatScroll?
    var highlight: String?
    var unseen = 0
    var atBottom = true
    var submissions: [ChatSubmission] = []
    var branchEventID: String?
    private static let windowLimit = 360
    @ObservationIgnored private var history: [WorkspaceMessage] = []
    @ObservationIgnored private var eventIDs = Set<String>()
    @ObservationIgnored private var expanded: [String: Int] = [:]
    @ObservationIgnored private var revealed: String?
    @ObservationIgnored private var lastEventID: String?
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var loadingNewer = false
    @ObservationIgnored private var buffered: [WorkspaceMessage] = []
    @ObservationIgnored private var flushTask: Task<Void, Never>?
    @ObservationIgnored private var highlightTask: Task<Void, Never>?
    @ObservationIgnored private var didOpen = false
    @ObservationIgnored private var sending = Set<String>()

    init(client: NativeWorkspaceClient, groupID: String, title: String) {
        self.client = client
        scope = ChatScope(host: client.hostID, group: groupID)
        self.title = title
    }

    func name(_ id: String) -> String {
        if id == "@all" { return chatText("chat.everyone") }
        if id == "@foreman" { return chatText("members.foreman") }
        return actors.first(where: { $0.id == id })?.title ?? id
    }

    func canBranch(_ message: WorkspaceMessage) -> Bool {
        if case .allowed = NativeWorkspaceRules.cloneEligibility(
            event: message.raw, actors: actors.map(\.raw), remoteActorIDs: remoteActorIDs
        ) { return !readOnly }
        return false
    }

    private func report(_ failure: any Error, fallback: String = "groups.unavailable") {
        guard !Task.isCancelled, !(failure is CancellationError) else { return }
        if let e = failure as? WorkspaceError, e.status == 401 || e.code == "auth_required" {
            cache.clear()
            needsLogin = true
            error = chatText("auth.expired")
        } else {
            error = chatText(fallback)
        }
    }

    func refreshGroup() async {
        do {
            let result = try await client.group(groupID: scope.group)
            guard !Task.isCancelled else { return }
            let doc = result["group"] ?? result
            guard doc.chatString("group_id").isEmpty || doc.chatString("group_id") == scope.group else { return }
            if !doc.chatString("title").isEmpty { title = doc.chatString("title") }
            readOnly = doc["shared"]?["read_only"]?.boolValue == true
            let nextHandle = doc["shared"]?.chatString("handle") ?? ""
            if handle != nextHandle { handle = nextHandle; rebuild() }
            var items = doc["actors"]?.arrayValue ?? []
            if items.isEmpty, let roster = try? await client.perform(scope.path + "/actors") {
                items = roster["actors"]?.arrayValue ?? []
            }
            guard !Task.isCancelled else { return }
            var ids = Set<String>()
            let available = items.compactMap(WorkspaceActor.init(json:)).filter { ids.insert($0.id).inserted }
            if available != actors { actors = available }
            let remotes = doc["shared"]?["remote_actors"]?.arrayValue ?? []
            remoteActorIDs = Set(remotes.compactMap { $0["id"]?.stringValue })
            needsLogin = false
        } catch { report(error) }
    }

    func run(focus: String?) async {
        async let details: Void = refreshGroup()
        if !didOpen {
            if let focus, !focus.isEmpty {
                await jump(to: focus)
                if !didOpen && !Task.isCancelled {
                    let reason = error
                    await latest()
                    if error == nil { error = reason }
                }
            } else {
                await latest()
            }
        }
        await details
        guard !Task.isCancelled, !needsLogin else { return }
        await followLedger()
    }

    private func valid(_ event: WorkspaceMessage) -> Bool {
        let group = event.raw.chatString("group_id")
        return event.isMessage && (group.isEmpty || group == scope.group)
    }

    func latest() async {
        revision += 1
        let ticket = revision
        loading = history.isEmpty
        defer { if ticket == revision { loading = false } }
        do {
            let page = try await client.history(groupID: scope.group, limit: 50)
            guard !Task.isCancelled, ticket == revision else { return }
            history = page.messages.filter(valid)
            eventIDs = Set(history.map(\.id))
            hasEarlier = page.hasMore
            hasLater = false
            lastEventID = history.last?.id
            didOpen = true
            needsLogin = false
            error = nil
            revealed = nil
            unseen = 0
            atBottom = true
            reconcile(history)
            rebuild()
            scroll = ChatScroll(destination: .bottom)
        } catch { if ticket == revision { report(error) } }
    }

    func earlier() async {
        guard !olderLoading, hasEarlier, let first = history.first?.id else { return }
        let ticket = revision
        olderLoading = true
        defer { olderLoading = false }
        do {
            let page = try await client.history(groupID: scope.group, before: first, limit: 50)
            guard ticket == revision, !Task.isCancelled else { return }
            let older = page.messages.filter(valid)
            hasEarlier = page.hasMore && older.first?.id != first && !older.isEmpty
            guard !older.isEmpty else { return }
            let merged = NativeWorkspaceRules.merge(older: older.map(\.raw), current: history.map(\.raw))
            history = merged.compactMap(WorkspaceMessage.init(json:))
            if history.count > Self.windowLimit {
                history.removeLast(history.count - Self.windowLimit)
                hasLater = true
            }
            eventIDs = Set(history.map(\.id))
            rebuild()
        } catch { if ticket == revision { report(error) } }
    }

    func newer() async {
        guard hasLater, !loadingNewer, let last = history.last?.id else { return }
        let ticket = revision
        loadingNewer = true
        defer { loadingNewer = false }
        do {
            let result = try await client.perform(scope.path + "/ledger/search", query: [
                URLQueryItem(name: "kind", value: "chat"), URLQueryItem(name: "after", value: last),
                URLQueryItem(name: "limit", value: "50")
            ])
            guard ticket == revision, !Task.isCancelled else { return }
            let page = WorkspaceMessagePage(json: result)
            hasLater = page.hasMore && page.messages.last?.id != last
            append(page.messages)
            if !hasLater { unseen = 0 }
        } catch { if ticket == revision { report(error) } }
    }

    func jump(to id: String) async {
        guard !id.isEmpty else { return }
        revision += 1
        let ticket = revision
        defer { if ticket == revision { loading = false } }
        if !eventIDs.contains(id) {
            do {
                let result = try await client.perform(scope.path + "/ledger/window", query: [
                    URLQueryItem(name: "kind", value: "chat"), URLQueryItem(name: "center", value: id),
                    URLQueryItem(name: "before", value: "30"), URLQueryItem(name: "after", value: "30")
                ])
                guard !Task.isCancelled, ticket == revision else { return }
                let window = WorkspaceMessagePage(json: result).messages.filter(valid)
                guard window.contains(where: { $0.id == id }) else { error = chatText("chat.jumpFailed"); return }
                history = window
                eventIDs = Set(window.map(\.id))
                hasEarlier = result["has_more_before"]?.boolValue == true
                hasLater = result["has_more_after"]?.boolValue == true
                didOpen = true
                reconcile(window)
            } catch {
                if ticket == revision { report(error, fallback: "chat.jumpFailed") }
                return
            }
        }
        error = nil
        revealed = id
        rebuild()
        atBottom = false
        highlight = id
        scroll = ChatScroll(destination: .message(id))
        highlightTask?.cancel()
        highlightTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(2.4)) } catch { return }
            self?.highlight = nil
        }
    }

    func toggle(_ topic: NativeTopic, more: Bool = false) {
        let revealedIndex = topic.messages.firstIndex { $0.id == revealed }
        let shown = max(expanded[topic.id] ?? 0, revealedIndex.map { topic.messages.count - $0 } ?? 0)
        if revealedIndex != nil { revealed = nil }
        expanded[topic.id] = more ? shown + 12 : (shown == 0 ? 6 : 0)
        rebuild()
    }

    private func rebuild() {
        let optimistic = submissions.compactMap(\.provisional)
        expanded = expanded.filter { key, _ in eventIDs.contains(String(key.dropFirst("topic:".count))) }
        rows = NativeChatItem.rows(history + optimistic, handle: handle, expanded: expanded, reveal: revealed)
    }

    func bottom() {
        atBottom = true
        if hasLater { Task { await latest() } }
        else {
            unseen = 0
            scroll = ChatScroll(destination: .bottom)
        }
    }

    private func reconcile(_ events: [WorkspaceMessage]) {
        guard !submissions.isEmpty else { return }
        let accepted = Set(events.filter { $0.isMine(handle) }.map(\.clientID))
        for item in submissions where accepted.contains(item.id) { ChatDraftFiles.remove(item.files) }
        submissions.removeAll { accepted.contains($0.id) }
    }

    private func append(_ events: [WorkspaceMessage]) {
        let additions = events.filter { valid($0) && eventIDs.insert($0.id).inserted }
        guard !additions.isEmpty else { return }
        history.append(contentsOf: additions)
        if history.count > Self.windowLimit {
            eventIDs.subtract(history.prefix(history.count - Self.windowLimit).map(\.id))
            history.removeFirst(history.count - Self.windowLimit)
            hasEarlier = true
        }
        reconcile(additions)
        for event in additions { live.settle(event) }
        if !atBottom { unseen += additions.filter { !$0.isMine(handle) }.count }
        rebuild()
    }

    private func flush() {
        flushTask = nil
        let batch = buffered
        buffered.removeAll(keepingCapacity: true)
        if hasLater || (!atBottom && history.count + batch.count > Self.windowLimit) {
            hasLater = true
            unseen += batch.filter { !eventIDs.contains($0.id) }.count
        } else { append(batch) }
    }

    private func receive(_ frame: WorkspaceEvent) {
        let record = frame.data["event"] ?? frame.data
        if let id = frame.id, !id.isEmpty { lastEventID = id }
        guard frame.event == "ledger" else { return }
        if let incoming = WorkspaceMessage(json: record), valid(incoming) {
            buffered.append(incoming)
            if flushTask == nil {
                flushTask = Task { [weak self] in
                    do { try await Task.sleep(for: .milliseconds(60)) } catch { return }
                    self?.flush()
                }
            }
        } else if record.chatString("kind").hasPrefix("actor.") {
            scheduleRoster()
        }
    }

    @ObservationIgnored private var rosterTask: Task<Void, Never>?
    private func scheduleRoster() {
        guard rosterTask == nil else { return }
        rosterTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            await self?.refreshGroup()
            self?.rosterTask = nil
        }
    }

    private func followLedger() async {
        defer {
            flushTask?.cancel()
            if !buffered.isEmpty { flush() }
            rosterTask?.cancel()
            rosterTask = nil
        }
        var delay = 1
        while !Task.isCancelled && !needsLogin {
            do {
                if !didOpen { await latest() }
                for try await frame in client.events(groupID: scope.group, lastEventID: lastEventID) {
                    guard !Task.isCancelled else { return }
                    if reconnecting { reconnecting = false }
                    delay = 1
                    receive(frame)
                }
            } catch {
                if let e = error as? WorkspaceError, e.status == 401 { report(e); return }
            }
            guard !Task.isCancelled else { return }
            reconnecting = true
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(20, delay * 2)
            if lastEventID == nil, !hasLater, let page = try? await client.history(groupID: scope.group, limit: 50), !Task.isCancelled {
                append(page.messages)
                lastEventID = page.messages.last?.id ?? lastEventID
            }
        }
    }

    func enqueue(_ item: ChatSubmission) {
        atBottom = true
        submissions.append(item)
        rebuild()
        scroll = ChatScroll(destination: .bottom)
        transmit(item)
    }

    func retry(_ item: ChatSubmission) {
        guard let index = submissions.firstIndex(where: { $0.id == item.id }), !sending.contains(item.id) else { return }
        submissions[index].failed = false
        transmit(submissions[index])
    }

    func remove(_ item: ChatSubmission) {
        guard !sending.contains(item.id) else { return }
        submissions.removeAll { $0.id == item.id }
        ChatDraftFiles.remove(item.files)
        rebuild()
    }

    private func transmit(_ item: ChatSubmission) {
        guard !readOnly, sending.insert(item.id).inserted else { return }
        Task {
            defer { sending.remove(item.id) }
            do {
                let uploads = try await ChatDraftFiles.uploads(item.files)
                let result = try await client.send(groupID: scope.group, text: item.text, to: item.recipients,
                                                   clientID: item.id, replyTo: item.reply?.eventID, files: uploads)
                guard submissions.contains(where: { $0.id == item.id }) else { return }
                if hasLater { await latest() }
                if let message = WorkspaceMessage(json: result["event"] ?? result), valid(message) {
                    submissions.removeAll { $0.id == item.id }
                    ChatDraftFiles.remove(item.files)
                    append([message])
                    rebuild()
                } else {
                    let page = try await client.history(groupID: scope.group, limit: 50)
                    append(page.messages)
                    if submissions.contains(where: { $0.id == item.id }) { throw ChatSendFailure.unconfirmed }
                }
            } catch {
                guard let index = submissions.firstIndex(where: { $0.id == item.id }) else { return }
                submissions[index].failed = true
                if let e = error as? WorkspaceError, e.status == 401 { report(e) }
            }
        }
    }
}

private enum ChatSendFailure: Error { case unconfirmed }
#endif
