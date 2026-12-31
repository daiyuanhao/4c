import CCCCCompanionCore
import Foundation
import Testing

@Suite("Native Chet")
struct ChetTests {
    @Test("Chet follows opaque cursors past receipts and only downloads the initial page once")
    func incrementalHistory() async throws {
        let initial = ChetHistoryPage(.object([
            "before": .string("older"), "after": .string("head:0"), "records": .array([])
        ]))
        let page = try await ChetHistoryPage.updates(after: initial.after) { cursor in
            let receipt = cursor == "head:0"
            let item: JSONValue = receipt
                ? .object(["kind": .string("receipt"), "id": .string("internal")])
                : .object(["kind": .string("result"), "id": .string("answer"),
                           "outcome": .object(["text": .string("Done")])])
            return ChetHistoryPage(.object([
                "records": .array([item]), "after": .string(receipt ? "head:1" : "head:2"),
                "has_more": .bool(receipt)
            ]), following: cursor)
        }
        #expect(page.lines.map(\.id) == ["answer"])
        #expect(page.after == "head:2")
        #expect(initial.before == "older")
        #expect(!ChetHistoryPage(.object(["after": .string("head:2"), "has_more": .bool(true)]),
                                  following: page.after).hasMore)
        let legacy = ChetHistoryPage(.object(["records": .array([]), "has_more": .bool(true)]))
        #expect(legacy.after == nil && !legacy.hasMore)
    }

    @Test("A burst spanning more than four pages resumes at the unconsumed boundary")
    func historyBurst() async throws {
        let read: @Sendable (String?) async throws -> ChetHistoryPage = { cursor in
            let start = Int(cursor ?? "") ?? 0
            let end = min(start + 60, 265)
            let records: [JSONValue] = (start..<end).map { i in
                .object(["kind": .string("input"), "id": .string("m\(i)"),
                         "request": .object(["text": .string("test")])])
            }
            return ChetHistoryPage(.object([
                "records": .array(records), "after": .string(String(end)), "has_more": .bool(end < 265)
            ]), following: cursor)
        }
        let first = try await ChetHistoryPage.updates(after: "0", fetch: read)
        #expect(first.lines.count == 240)
        let second = try await ChetHistoryPage.updates(after: first.after, fetch: read)
        #expect((first.lines + second.lines).map(\.id) == (0..<265).map { "m\($0)" })
        let idle = try await ChetHistoryPage.updates(after: second.after, fetch: read)
        #expect(idle.lines.isEmpty && idle.after == "265")
    }

    @Test("Sending appears immediately, retries reuse the ID and a late reply cannot erase a newer send")
    func outbox() throws {
        var box = ChetOutbox()
        #expect(box.begin("  \n ") == nil)
        let started = box.begin("  hello ")
        let first = try #require(started)
        #expect(box.items.map(\.line.text) == ["hello"])
        #expect(box.begin("ignored") == nil)
        let failed = box.finish(first.id, accepted: false)
        #expect(failed)
        let retried = box.retry(first.id)
        let retry = try #require(retried)
        #expect(retry.id == first.id && retry.line == first.line)
        #expect(box.items.count == 1)
        box.reconcile([ChetLine(id: "other", outgoing: true, text: "hello", date: nil)])
        #expect(box.sending == first.id)
        box.reconcile([first.line])
        #expect(box.sending == nil && box.items.isEmpty)
        let next = box.begin("next")
        let second = try #require(next)
        let lateFailure = box.finish(first.id, accepted: false)
        #expect(!lateFailure)
        #expect(box.sending == second.id)
        let confirmed = box.finish(second.id, accepted: true)
        #expect(confirmed)
        #expect(box.retry(second.id) == nil && box.items.isEmpty)
    }

    @Test("Codex voice needs positive host readiness, and cannot borrow a different provider or Chet")
    func voiceAvailability() throws {
        let main = try #require(ChetAddress(hostID: "mac", chetID: nil))
        let ops = try #require(ChetAddress(hostID: "mac", chetID: "ops"))
        let yes: JSONValue = .object(["realtime_credentials_available": .bool(true)])
        let no: JSONValue = .object(["realtime_credentials_available": .bool(false)])
        func provider(_ name: String, enabled: Bool) -> JSONValue {
            .object(["id": .string(name), "credentials_available": .bool(enabled)])
        }
        let ready: JSONValue = .array([provider("codex", enabled: true)])
        #expect(!main.supportsCodexVoice(.object([:])))
        #expect(!main.supportsCodexVoice(.object(["readiness": no, "providers": ready])))
        #expect(!main.supportsCodexVoice(.object(["providers": ready])))
        #expect(!main.supportsCodexVoice(.object(["readiness": yes, "providers": .array([])])))
        #expect(!main.supportsCodexVoice(.object(["readiness": yes, "providers": .array([
            provider("grok", enabled: true), provider("codex", enabled: false)
        ])])))
        #expect(main.supportsCodexVoice(.object(["readiness": yes])))
        #expect(main.supportsCodexVoice(.object(["readiness": yes, "providers": ready])))
        let named: JSONValue = .object(["chet_id": .string("ops"), "readiness": yes, "providers": ready])
        #expect(ops.supportsCodexVoice(named))
        #expect(!main.supportsCodexVoice(named))
        #expect(!ops.supportsCodexVoice(.object(["readiness": yes])))
    }

    @Test("Conversation times accept fractional seconds and UTC offsets")
    func conversationDates() throws {
        let whole = try #require(ISO8601DateParser.parse("2026-12-01T01:02:03Z"))
        let fraction = try #require(ISO8601DateParser.parse("2026-12-01T09:02:03.123456+08:00"))
        #expect(abs(fraction.timeIntervalSince(whole) - 0.123456) < 0.001)
        #expect(ISO8601DateParser.parse(ISO8601DateParser.format(whole)) == whole)
        #expect(ISO8601DateParser.parse("not a timestamp") == nil)
    }

    private func endpoint(_ url: String) throws -> ChetEndpoint {
        let host = HostRecord(hostId: "local", displayName: "Test", baseURL: try #require(URL(string: url)),
                              hostPublicKey: "", deviceId: "test", deviceName: "Test", scopes: [])
        return try #require(ChetEndpoint(host: host))
    }

    @Test("Reports are scoped, deduplicated, and preserve member and group boundaries")
    func briefings() throws {
        let address = try #require(ChetAddress(hostID: "h", chetID: "ops"))
        func item(_ id: String, _ kind: String, _ member: String, _ group: String = "g_a") -> JSONValue {
            .object(["kind": .string(kind), "group_id": .string(group), "task_id": .string(id),
                     "title": .string(""), "member": .string(member)])
        }
        let row: JSONValue = .object([
            "id": .string("r1"), "created_at": .string("2026-12-01T08:04:00Z"), "more": .integer(2),
            "items": .array([item("T1", "waiting_for_user", "Dev"), item("T2", "waiting_for_user", "QA"),
                             item("T3", "member_stopped", "Dev"), item("T4", "member_stopped", "QA"),
                             item("T4", "member_stopped", "QA", "g_b")])
        ])
        let result: JSONValue = .object(["chet_id": .string("ops"), "look_around_reports": .array([row, row])])
        let reports = ChetBriefing.read(result, for: address)
        #expect(reports.count == 1)
        let report = try #require(reports.first)
        #expect(report.shown == 5 && report.more == 2 && report.lookAround)
        #expect(report.sections.map(\.startsGroup) == [true, false, false, true])
        #expect(report.sections.map(\.titles) == [["T1", "T2"], ["T3"], ["T4"], ["T4"]])
        #expect(report.sections.last?.groupTitle == "g_b")
        let first = try #require(ChetAddress(hostID: "h", chetID: nil))
        #expect(ChetBriefing.read(result, for: first).isEmpty)
        #expect(ChetBriefing.read(.object(["briefings": .array([row])]), for: address).isEmpty)
        let earlier = ChetLine(id: "early", outgoing: true, text: "Before", date: report.date.addingTimeInterval(-1))
        let later = ChetLine(id: "late", outgoing: false, text: "After", date: report.date.addingTimeInterval(1))
        #expect(ChetTimelineEntry.merge([later], reports: reports, hasEarlier: true).map(\.id) == ["late"])
        #expect(ChetTimelineEntry.merge([earlier, later], reports: reports, hasEarlier: false).map(\.id)
                == ["early", report.id, "late"])
    }

    @Test("Chet calls stay with the named Chet on the selected host")
    func pinned() throws {
        let first = try #require(ChetAddress(hostID: "local", chetID: nil))
        let other = try #require(ChetAddress(hostID: "local", chetID: "studio-2"))
        #expect(first.calls == "/api/v1/codex_voice/calls")
        #expect(other.call("live_1") == "/api/v1/chets/studio-2/codex_voice/calls/live_1")
        #expect(other != ChetAddress(hostID: "remote", chetID: "studio-2"))
        #expect(first.accepts(.object([:])))
        #expect(!other.accepts(.object([:])))
        #expect(!other.accepts(.object(["chet_id": .null])))
        #expect(!other.accepts(.object(["chet_id": .string("another")])))
        #expect(other.accepts(.object(["chet_id": .string("studio-2")])))
        #expect(!first.accepts(.object(["chet_id": .string("studio-2")])))
        for bad in ["", "a/b", ".", "../", "%2F", "x?group=x", "x#", "🔈"] {
            #expect(ChetAddress(hostID: "local", chetID: bad) == nil)
            #expect(other.call(bad) == nil)
        }
    }

    @Test("Workspace prefixes, ports and media upgrades preserve origin, not stale navigation")
    func endpoints() throws {
        let secure = try endpoint("https://test.example:9443/proxy/ui/?group=sample#tab")
        #expect(secure.cookieName == "__Host-cccc_access_9443")
        #expect(secure.origin == "https://test.example:9443")
        #expect(secure.url(path: "/api/v1/chets")?.absoluteString == "https://test.example:9443/proxy/api/v1/chets")
        #expect(secure.url(path: "/api/v1/chets/a/codex_voice/calls/abc/media", socket: true)?.absoluteString
                == "wss://test.example:9443/proxy/api/v1/chets/a/codex_voice/calls/abc/media")
        #expect(secure.url(path: "https://elsewhere.example") == nil)
        #expect(secure.url(path: "/api/v1/../other") == nil)
        let direct = try endpoint("http://test.example:8848/ui")
        #expect(direct.cookieName == "cccc_access_8848")
        #expect(direct.url(path: "/api/v1/chets")?.absoluteString == "http://test.example:8848/api/v1/chets")
        #expect(direct.url(path: "/api/v1/events", socket: true)?.scheme == "ws")
    }

    @Test("Malformed contacts do not create another default or overwrite a named Chet")
    func list() {
        let contact: JSONValue = .object(["id": .string("design"), "name": .string("Design")])
        let entries: JSONValue = .object(["chets": .array([
            .object(["name": .string("invalid")]), contact, contact,
            .object(["id": .string("a/"), "name": .string("wrong")])
        ])])
        let profiles = ChetProfile.list(hostID: "mac", result: entries)
        #expect(profiles.map(\.name) == ["Chet", "Design"])
        #expect(profiles.last?.id.chetID == "design")
    }

    @Test("Host prompts stay out of Chet history and the most recent contact preview")
    func hostInputOrigins() throws {
        let response = try JSONDecoder().decode(JSONValue.self, from: Data("""
        {"after":"cursor-2","records":[
          {"kind":"input","id":"setup","origin":"first_run","request":{"text":"Welcome prompt"}},
          {"kind":"result","id":"greeting","outcome":{"text":"Welcome!"}},
          {"kind":"input","id":"human","request":{"text":"Organize notes"}},
          {"kind":"input","id":"maintenance","origin":"memory_upkeep","request":{"text":"Organize notes"}},
          {"kind":"not_started","id":"skipped","input_id":"maintenance"},
          {"kind":"result","id":"failed","outcome":{"status":"failed","text":"","error":"internal"}}
        ]}
        """.utf8))
        let page = ChetHistoryPage(response)
        #expect(page.lines.map(\.id) == ["greeting", "human"])
        #expect(page.lines.map(\.outgoing) == [false, true])
        #expect(page.lines.last?.text == "Organize notes")
        #expect(page.after == "cursor-2")
    }

    @Test("A hidden maintenance page advances the cursor without swallowing the next answer")
    func hiddenPage() async throws {
        let page = try await ChetHistoryPage.updates(after: "a") { cursor in
            let maintenance = cursor == "a"
            let record: JSONValue = maintenance
                ? .object(["kind": .string("input"), "id": .string("internal"),
                           "origin": .string("memory_upkeep"), "request": .object(["text": .string("private")])])
                : .object(["kind": .string("result"), "id": .string("reply"),
                           "outcome": .object(["text": .string("Done")])])
            return ChetHistoryPage(.object(["records": .array([record]),
                "after": .string(maintenance ? "b" : "c"), "has_more": .bool(maintenance)]), following: cursor)
        }
        #expect(page.lines.map(\.id) == ["reply"])
        #expect(page.after == "c")
    }

    @Test("Text and completed speech appear once, without internal receipts or unavailable group content")
    func timeline() throws {
        let page = try JSONDecoder().decode(JSONValue.self, from: Data("""
        {"records":[
          {"id":"1","kind":"input","request":{"text":"Question"}},
          {"id":"2","kind":"receipt","input_id":"1"},
          {"id":"3","kind":"result","outcome":{"text":"Answer"}},
          {"id":"4","kind":"transcript","transcript":{"role":"user","text":"Hello"}},
          {"id":"4","kind":"transcript","transcript":{"role":"user","text":"Duplicate"}},
          {"id":"5","kind":"group_input"}
        ],"sources":{"5":{"status":"unavailable","text":"Hidden"}}}
        """.utf8))
        let lines = ChetLine.read(page)
        #expect(lines.map(\.text) == ["Question", "Answer", "Hello"])
        #expect(lines.map(\.voice) == [false, false, true])
        #expect(lines.map(\.outgoing) == [true, false, true])
    }

    @Test("A photo with no caption sends no invented text and reconciles its history echo")
    func uncaptionedPhoto() throws {
        var outbox = ChetOutbox()
        #expect(outbox.begin("  ") == nil)
        let started = outbox.begin("  ", hasAttachments: true)
        let item = try #require(started)
        #expect(item.line.text.isEmpty)
        let rejected = outbox.finish(item.id, accepted: false)
        #expect(rejected)
        let retried = outbox.retry(item.id)
        let retry = try #require(retried)
        #expect(retry.id == item.id && retry.line.text.isEmpty)
        let page = ChetHistoryPage(.object(["records": .array([
            .object(["kind": .string("input"), "id": .string(item.line.id),
                     "request": .object(["text": .string(""), "attachments": .array([
                         .object(["title": .string("example.png"), "mime_type": .string("image/png")])
                     ])])]),
            .object(["kind": .string("input"), "id": .string("blank"),
                     "request": .object(["text": .string(""), "attachments": .array([])])])
        ])]))
        #expect(page.lines.map(\.id) == [item.line.id])
        #expect(page.lines.first?.text == "")
        outbox.reconcile(page.lines)
        #expect(outbox.items.isEmpty && outbox.sending == nil)
    }

    @Test("The bridge receives whole, ordered 20 ms frames and never reuses a partial frame")
    func framing() {
        var framer = ChetPCMFrames()
        let bytes = Data((0..<1920).map { UInt8(truncatingIfNeeded: $0) })
        #expect(framer.append(bytes.prefix(519)).isEmpty)
        let frames = framer.append(bytes.dropFirst(519))
        #expect(frames.map(\.count) == [960, 960])
        #expect(frames.reduce(Data(), +) == bytes)
        _ = framer.append(Data(repeating: 1, count: 48))
        framer.reset()
        let silence = Data(repeating: 0, count: 960)
        #expect(framer.append(silence) == [silence])
    }

    @Test("Provider context frames fit UTF-8 limits without dropping Unicode or delegation identity")
    func providerCommands() throws {
        let text = String(repeating: "中文☕️ abc", count: 120)
        let command: JSONValue = .object([
            "type": .string("delegation.context.append"),
            "delegation_item_id": .string("item"),
            "content": .array([.object(["type": .string("input_text"), "text": .string(text)])])
        ])
        let frames = ChetVoiceCommands.frames(command)
        #expect(frames.count > 1)
        let parts = try frames.map { frame in
            #expect(frame["delegation_item_id"]?.stringValue == "item")
            return try #require(frame["content"]?.arrayValue?.first?["text"]?.stringValue)
        }
        #expect(parts.allSatisfy { $0.utf8.count <= 500 })
        #expect(parts.joined() == text)
        let control: JSONValue = .object(["type": .string("other")])
        #expect(ChetVoiceCommands.frames(control) == [control])
    }

    @Test("A coat follows a Chet on one host, including a Chet literally named default")
    func coatPreferences() throws {
        let a = try #require(ChetAddress(hostID: "mac", chetID: "studio"))
        let b = try #require(ChetAddress(hostID: "mini", chetID: "studio"))
        let primary = try #require(ChetAddress(hostID: "mac", chetID: nil))
        let named = try #require(ChetAddress(hostID: "mac", chetID: "default"))
        #expect(Set([a, b, primary, named].map(ChetCoat.preference(for:))).count == 4)
        #expect(ChetCoat.ink.hex == "#FFFFFF")
        #expect(ChetCoat.amber.hex == "#F79411")
        #expect(Set(ChetCoat.allCases.map(\.hex)).count == ChetCoat.allCases.count)
        for coat in ChetCoat.allCases {
            #expect(L10n.allKeys.contains("chet.coat." + coat.rawValue))
        }
    }
}
