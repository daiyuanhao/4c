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

    init(client: ChetClient, key: NativeThread, draft: ThreadDraft) {
        self.client = client
        thread = key
        self.draft = draft
    }

    func observe() async {
        while !Task.isCancelled {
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
            loading = false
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
            let anchor = lines.first?.id
            lines.insert(contentsOf: result.page.lines.filter { !existing.contains($0.id) }, at: 0)
            files.merge(result.attachments) { existing, _ in existing }
            earlier = result.page.before == cursor ? nil : result.page.before
            return anchor
        } catch {
            if !Task.isCancelled { issue = (error as? ChetProblem) ?? .connection }
            return nil
        }
    }

    private func refresh() async throws {
        var cursor = after
        var pending: [ChetLine] = []
        var images: [String: [ThreadAttachment]] = [:]
        var firstBefore: String?
        var latest: String?
        var reset = false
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
        let initial = reset || (after == nil && (loading || lines.isEmpty))
        if initial || !pending.isEmpty {
            var seen = Set((initial ? [] : lines).map(\.id))
            let incoming = pending.filter { seen.insert($0.id).inserted }
            if initial || !incoming.isEmpty {
                let tail = initial ? incoming : Array(lines.suffix(12)) + incoming
                let ready = await Self.prepareTail(tail, reusing: initial ? [:] : prepared)
                try Task.checkCancellation()
                prepared = ready
                if initial {
                    lines = incoming + (reset ? [] : lines.filter { !seen.contains($0.id) })
                    earlier = firstBefore
                    if reset { files = [:] }
                } else {
                    if incoming.count >= 60 && follows { resetScroll = UUID() }
                    lines.append(contentsOf: incoming)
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
        if let cursor, cursor != after { after = cursor }
        let next = try await client.status(thread)
        try Task.checkCancellation()
        if status != next { status = next }
        var requests: [ThreadInteraction] = []
        var current = ""
        if next.busy || !next.generation.isEmpty && !approvals.isEmpty {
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

    private nonisolated static func prepareTail(
        _ rows: [ChetLine], reusing previous: [String: AttributedString]
    ) async -> [String: AttributedString] {
        var result: [String: AttributedString] = [:]
        for row in rows.suffix(12) where row.text.utf8.count >= 512 {
            guard !Task.isCancelled else { break }
            result[row.id] = previous[row.id] ?? CompanionMarkdownText.renderAttributed(row.text)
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
                if !uploaded.isEmpty { files[item.line.id] = uploaded }
                if !lines.contains(where: { $0.id == item.line.id }) { lines.append(item.line) }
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
