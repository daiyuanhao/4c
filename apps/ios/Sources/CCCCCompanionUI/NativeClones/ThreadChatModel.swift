#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ThreadInteraction: Identifiable, Equatable, Sendable {
    let id: String
    let generation: String
    let requestID: String
    let raw: JSONValue

    init?(_ value: JSONValue, generation: String) {
        guard let requestID = value["request_id"]?.stringValue, !requestID.isEmpty,
              NativeThread.safeSegment(generation) else { return nil }
        self.generation = generation
        self.requestID = requestID
        id = generation + ":" + requestID
        raw = value
    }

    func command(_ response: JSONValue) -> JSONValue {
        if case let .bool(allow) = response {
            return .object(["action": .string("permission"), "request_id": .string(requestID), "allow": .bool(allow)])
        }
        return .object(["action": .string("interaction"), "request_id": .string(requestID), "response": response])
    }
}

/// One instance per visible thread. Changing the thread replaces this model
/// and cancels its read loop. Accepted sends keep their original scope and ID.
@MainActor @Observable
final class ThreadChatModel {
    let client: ChetClient
    let thread: NativeThread
    let draft: ThreadDraft
    var lines: [ChetLine] = []
    var prepared: [String: AttributedString] = [:]
    var files: [String: [ThreadAttachment]] = [:]
    var status = NativeThreadStatus()
    var approvals: [ThreadInteraction] = []
    var generation = ""
    var controlling = false
    var loading = true
    var loadingEarlier = false
    var issue: ChetProblem?
    var outgoingProblem: ChetProblem?
    var earlier: String?
    var revision = UUID()
    var forceBottom = 0
    var resetScroll = UUID()
    var follows = true
    var latestResult: String?
    private var after: String?
    private(set) var hasNewer = false
    private var reloadTail = false

    init(client: ChetClient, key: NativeThread, draft: ThreadDraft) {
        self.client = client
        thread = key
        self.draft = draft
    }

    func observe() async {
        while !Task.isCancelled {
            if hasNewer && !reloadTail { return }
            do {
                try await refresh()
                try Task.checkCancellation()
                issue = status.failed ? .unavailable : status.stopped ? .stopped : nil
            } catch {
                guard !Task.isCancelled else { return }
                issue = (error as? ChetProblem) ?? .connection
                if issue == .login || issue == .missing {
                    lines = []
                    files = [:]
                    prepared = [:]
                    approvals = []
                    generation = ""
                    status = NativeThreadStatus()
                    earlier = nil
                    after = nil
                    loading = false
                    return
                }
            }
            if loading { loading = false }
            let active = status.busy || !approvals.isEmpty || draft.outbox.sending != nil
            try? await Task.sleep(for: .milliseconds(active ? 1500 : 5000))
        }
    }

    func loadEarlier() async -> String? {
        guard !loadingEarlier, let cursor = earlier else { return nil }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let result = try await client.page(thread, before: cursor)
            try Task.checkCancellation()
            guard earlier == cursor else { return nil }
            let existing = Set(lines.map(\.id))
            let fresh = result.page.lines.filter { !existing.contains($0.id) }
            let formatted = await Self.prepare(fresh)
            try Task.checkCancellation()
            guard earlier == cursor, !reloadTail else { return nil }
            let anchor = lines.first?.id
            lines.insert(contentsOf: fresh, at: 0)
            prepared.merge(formatted) { current, _ in current }
            files.merge(result.attachments) { existing, _ in existing }
            earlier = result.page.before == cursor ? nil : result.page.before
            let retained = ThreadHistoryWindow.keepCount(lines)
            if retained < lines.count {
                // Continue reading in the selected direction. The server still
                // has the complete history, including the dropped newer pages.
                lines.removeLast(lines.count - retained)
                let ids = Set(lines.map(\.id))
                files = files.filter { ids.contains($0.key) }
                prepared = prepared.filter { ids.contains($0.key) }
                hasNewer = true
                revision = UUID()
            }
            return anchor
        } catch {
            if !Task.isCancelled { issue = (error as? ChetProblem) ?? .connection }
            return nil
        }
    }

    func jumpToLatest() {
        guard hasNewer else { return }
        reloadTail = true
        revision = UUID()
    }

    private func refresh() async throws {
        var cursor = reloadTail ? nil : after
        var pending: [ChetLine] = []
        var images: [String: [ThreadAttachment]] = [:]
        var firstBefore: String?
        var latest: String?
        var reset = reloadTail
        // Offsets are opaque. Do not advance the committed boundary until every
        // fetched page has succeeded. Drain at most four pages per visible tick.
        for offset in 0..<4 {
            let history: ThreadHistory
            do {
                history = try await client.page(thread, after: cursor)
            } catch ChetProblem.invalid where cursor != nil {
                try Task.checkCancellation()
                history = try await client.page(thread)
                pending = []
                images = [:]
                reset = true
            }
            try Task.checkCancellation()
            if offset == 0 || reset { firstBefore = history.page.before }
            pending.append(contentsOf: history.page.lines)
            if let id = history.latestResult { latest = id }
            images.merge(history.attachments) { _, new in new }
            cursor = history.page.after
            if !history.page.hasMore || reset { break }
        }
        if !reset && after != nil && !pending.isEmpty && !ThreadHistoryWindow.canAppend(lines, pending) {
            if !follows || loadingEarlier {
                // Do not replace the scroll anchor underneath a reader.
                hasNewer = true
                return
            }
            // Forward pages have no before cursor. Re-anchor on a real tail
            // page so the user can still scroll back across the evicted data.
            let tail = try await client.page(thread, limit: 100)
            try Task.checkCancellation()
            pending = tail.page.lines
            cursor = tail.page.after
            firstBefore = tail.page.before
            latest = tail.latestResult
            images = tail.attachments
            reset = true
        }
        let initial = reset || (after == nil && (loading || lines.isEmpty))
        if initial || !pending.isEmpty {
            var seen = Set((initial ? [] : lines).map(\.id))
            let incoming = pending.filter { seen.insert($0.id).inserted }
            if initial || !incoming.isEmpty {
                let ready = await Self.prepare(incoming)
                try Task.checkCancellation()
                // An older page may have landed during off-main formatting.
                if !initial && !ThreadHistoryWindow.canAppend(lines, incoming) {
                    hasNewer = true
                    return
                }
                if initial {
                    lines = incoming + (reset ? [] : lines.filter { !seen.contains($0.id) })
                    earlier = firstBefore
                    if reset {
                        files = [:]
                        hasNewer = false
                        reloadTail = false
                        resetScroll = UUID()
                    }
                    prepared = ready
                } else {
                    if incoming.count >= 60 && follows { resetScroll = UUID() }
                    lines.append(contentsOf: incoming)
                    prepared.merge(ready) { current, _ in current }
                }
            }
            if !images.isEmpty { files.merge(images) { _, new in new } }
            let previous = draft.outbox.items
            if !previous.isEmpty {
                draft.outbox.reconcile(pending)
                for item in previous where !draft.outbox.items.contains(where: { $0.id == item.id }) {
                    draft.forget(item.id)
                }
                if draft.outbox.items.isEmpty { outgoingProblem = nil }
            }
        }
        if let latest, latest != latestResult { latestResult = latest }
        if (reset || cursor != nil) && cursor != after { after = cursor }
        let next = try await client.status(thread)
        try Task.checkCancellation()
        if status != next { status = next }
        var requests: [ThreadInteraction] = []
        var current = ""
        if !next.generation.isEmpty && (next.busy || !approvals.isEmpty) {
            let analyst = try await client.analyst(thread)
            try Task.checkCancellation()
            if let analyst, !next.generation.isEmpty, analyst.threadString("generation") == next.generation {
                current = next.generation
                requests = analyst.threadArray("permissions").compactMap { ThreadInteraction($0, generation: current) }
            }
        }
        if generation != current { generation = current }
        if approvals != requests { approvals = requests }
    }

    // Parse only new messages, once per retained window and off the UI actor.
    private nonisolated static func prepare(_ rows: [ChetLine]) async -> [String: AttributedString] {
        var result: [String: AttributedString] = [:]
        for row in rows {
            guard !Task.isCancelled else { break }
            result[row.id] = CompanionMarkdownText.renderAttributed(row.text) ?? AttributedString(row.text)
        }
        return result
    }

    func send() {
        guard !draft.preparing, issue != .login, issue != .missing, !status.stopped else { return }
        let text = draft.text.trimmed.isEmpty && !draft.photos.isEmpty ? chetString("imageOnly") : draft.text.value
        guard let item = draft.outbox.begin(text) else { return }
        draft.pending[item.id] = draft.photos
        draft.photos.removeAll()
        draft.text.value = ""
        jumpToLatest()
        forceBottom += 1
        deliver(item)
    }

    func retry(_ id: UUID) {
        if let retry = draft.outbox.retry(id) { deliver(retry) }
    }

    private func deliver(_ item: ChetOutbox.Item) {
        outgoingProblem = nil
        Task {
            do {
                var uploaded: [ThreadAttachment] = []
                for photo in draft.pending[item.id] ?? [] {
                    if let existing = draft.uploaded[photo.id] { uploaded.append(existing); continue }
                    let attachment = try await client.uploadImage(photo.upload, for: thread)
                    guard draft.outbox.sending == item.id else { return }
                    draft.uploaded[photo.id] = attachment
                    uploaded.append(attachment)
                }
                guard draft.outbox.sending == item.id else { return }
                try await client.send(item.line.text, id: item.id, files: uploaded, to: thread)
                guard draft.outbox.finish(item.id, accepted: true) else { return }
                draft.forget(item.id)
                if !hasNewer && !lines.contains(where: { $0.id == item.line.id }) {
                    if ThreadHistoryWindow.canAppend(lines, [item.line]) {
                        if !uploaded.isEmpty { files[item.line.id] = uploaded }
                        lines.append(item.line)
                    } else { reloadTail = true }
                }
                revision = UUID()
            } catch {
                guard draft.outbox.finish(item.id, accepted: false) else { return }
                outgoingProblem = (error as? ChetProblem) ?? .connection
                if outgoingProblem == .stopped { issue = .stopped }
            }
        }
    }

    func resume() {
        guard !controlling else { return }
        controlling = true
        Task {
            defer { controlling = false }
            do {
                try await client.perform(thread.prefix + "/chet/start", method: "POST", body: .object([:]))
                outgoingProblem = nil
                issue = nil
                revision = UUID()
            } catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }

    func respond(_ request: ThreadInteraction? = nil, with response: JSONValue? = nil) {
        guard !controlling, !generation.isEmpty else { return }
        let expected = generation
        controlling = true
        Task {
            defer { controlling = false; revision = UUID() }
            do {
                guard let current = try await client.analyst(thread),
                      current.threadString("generation") == expected else { throw ChetProblem.busy }
                let command: JSONValue?
                if let request, let response {
                    guard request.generation == expected,
                          current.threadArray("permissions").contains(request.raw) else { throw ChetProblem.busy }
                    command = request.command(response)
                } else {
                    guard request == nil, response == nil, current.threadString("phase") == "working"
                            || !current.threadArray("permissions").isEmpty else { throw ChetProblem.busy }
                    command = nil
                }
                try await client.control(thread, generation: expected, command: command)
                approvals = []
                generation = ""
            } catch { issue = (error as? ChetProblem) ?? .connection }
        }
    }
}
#endif
