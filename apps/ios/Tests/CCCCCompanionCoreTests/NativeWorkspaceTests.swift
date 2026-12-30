import Foundation
import Testing
@testable import CCCCCompanionCore

struct NativeWorkspaceTests {
    @Test(arguments: [CompanionLanguage.zhHans, .en, .ja])
    func translations(_ language: CompanionLanguage) {
        for key in NativeWorkspaceStrings.allKeys {
            let text = NativeWorkspaceStrings.t(key, language: language)
            #expect(text != key)
            #expect(L10n.t(key, language: language) == text)
            #expect(!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "Missing \(language): \(key)")
        }
        let send: [CompanionLanguage: String] = [.zhHans: "发送", .en: "Send", .ja: "送信"]
        #expect(NativeWorkspaceStrings.t("chat.send", language: language) == send[language])
        #expect(NativeWorkspaceStrings.t("language.system", language: language) == L10n.t("language.system", language: language))
    }

    @Test func deviceCredentialsStayScopedAcrossRelaunchAndRevocation() throws {
        let secrets = InMemorySecretStore()
        let initial = DeviceIdentityStore(secretStore: secrets)
        try initial.saveDeviceToken("dev_A", for: "host")
        try initial.saveDeviceToken("dev_B", for: "host-2")
        let reopened = DeviceIdentityStore(secretStore: secrets)
        #expect(reopened.loadDeviceToken(for: "host") == "dev_A")
        #expect(reopened.loadDeviceToken(for: "host-2") == "dev_B")
        #expect(reopened.loadDeviceToken(for: "HOST") == nil)
        try reopened.saveDeviceToken("dev_new", for: "host")
        reopened.deleteDeviceToken(for: "host-2")
        #expect(initial.loadDeviceToken(for: "host") == "dev_new")
        #expect(initial.loadDeviceToken(for: "host-2") == nil)
    }

    @Test func historyUsesServerBoundariesEvenForInvisibleRecords() async throws {
        let batch = try await ChetHistoryPage.updates(after: "a") { cursor in
            let response: JSONValue
            switch cursor {
            case "a":
                response = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
                {"before":"older","after":"b","has_more":true,
                 "records":[{"id":"hidden","kind":"internal"}]}
                """#.utf8))
            case "b":
                response = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
                {"before":"second","after":"b","has_more":true,"records":[
                  {"id":"x","kind":"input","request":{"text":"one"}},
                  {"id":"x","kind":"input","request":{"text":"duplicate"}},
                  {"id":"y","kind":"result","outcome":{"text":"one"}}]}
                """#.utf8))
            default:
                Issue.record("Unexpected cursor: \(String(describing: cursor))")
                response = .null
            }
            return ChetHistoryPage(response, following: cursor)
        }
        #expect(batch.before == "older")
        #expect(batch.after == "b")
        #expect(batch.lines.map(\.id) == ["x", "y"])
        #expect(batch.lines.map(\.text) == ["one", "one"])
    }

    @Test func taskAndMemberBriefingsIgnoreInvalidStatesWithoutMergingMembers() throws {
        let address = try #require(ChetAddress(hostID: "a", chetID: nil))
        let result = try JSONDecoder().decode(JSONValue.self, from: Data(#"""
        {"briefings":[{"id":"b","created_at":"2026-12-30T00:00:00Z","items":[
          {"group_id":"g","task_id":"T1","kind":" done "},
          {"group_id":"g","task_id":"T2","kind":"future_state"},
          {"group_id":"g","task_id":"T3","kind":null},
          {"group_id":"g","task_id":"T4","kind":"member_stopped","member":" a "},
          {"group_id":"g","task_id":"T5","kind":"member_stopped","member":"b"},
          {"group_id":" ","task_id":"T6","kind":"done"}
        ]}]}
        """#.utf8))
        let report = try #require(ChetBriefing.read(result, for: address).first)
        #expect(report.sections.map(\.reason) == [.done, .memberStopped, .memberStopped])
        #expect(report.sections.map(\.member) == ["", "a", "b"])
        #expect(report.sections.flatMap(\.titles) == ["T1", "T4", "T5"])
    }
}

extension NativeWorkspaceTests {
    private func message(
        _ id: String, by: String = "a", to: [String] = ["b"], group: String = "g",
        ts: String = "", data: [String: JSONValue] = [:]
    ) -> JSONValue {
        var payload = data
        payload["to"] = .array(to.map(JSONValue.string))
        return .object(["kind": .string("chat.message"), "id": .string(id), "by": .string(by),
                        "group_id": .string(group), "ts": .string(ts), "data": .object(payload)])
    }

    private func buckets(_ events: [JSONValue]) -> [[String]] {
        NativeWorkspaceRules.topicBuckets(events).map { $0.compactMap { $0["id"]?.stringValue } }
    }

    @Test func overlappingPagesKeepLiveDataAndOrder() {
        let older = [message("1"), message("1"), message("2"), message(" ")]
        let live = [message("2", data: ["text": .string("updated")]), message("3")]
        let merged = NativeWorkspaceRules.merge(older: older, current: live + live)
        #expect(merged == [message("1")] + live)
        #expect(NativeWorkspaceRules.merge(older: older, current: merged) == merged)
    }

    @Test func repliesAliasTasksAndOrderByLatestActivity() {
        let refs: JSONValue = .array([.object(["kind": .string("task_ref"), "task_id": .string("T42")])])
        let run = [
            message("1"), message("2", by: "c"),
            message("3", by: "d", data: ["reply_to": .string("1"), "refs": refs]),
            message("4", by: "e", data: ["text": .string("检查 t42，T42")]),
            message("5", by: "b", to: ["c"], data: ["text": .string("T42 T43")])
        ]
        #expect(buckets(run) == [["1", "3", "4"], ["2", "5"]])
    }

    @Test func threadsChannelsAndSilenceSplitRuns() {
        let reply: [String: JSONValue] = ["reply_to": .string("outside")]
        let run = [
            message("1", data: reply), message("2", by: "c", data: reply),
            message("3", data: ["src_group_id": .string("other")]),
            message("4", data: ["dst_group_id": .string("other")]),
            message("5", data: ["src_group_id": .string("other"), "src_instance_id": .string("i")])
        ]
        #expect(buckets(run) == [["1", "2"], ["3", "4"], ["5"]])
        let timed = [
            message("a", ts: "2026-12-30T10:00:00Z"), message("b", ts: "2026-12-30T10:14:59Z"),
            message("c", ts: "bad"), message("d", ts: "2026-12-30T10:29:59Z"),
            message("e", group: "g2")
        ]
        #expect(buckets(timed) == [["a", "b", "c"], ["d"], ["e"]])
        #expect(buckets([]).isEmpty)
    }

    @Test func explicitCloneTargetsNeverFallBackToForeman() {
        let actors: [JSONValue] = [
            .object(["id": .string("a"), "runtime": .string("codex"), "role": .string("foreman")]),
            .object(["id": .string("b"), "runtime": .string("web_model")]),
            .object(["id": .string("c"), "runtime": .string(" KIMI ")])
        ]
        func resolve(_ event: JSONValue) -> NativeWorkspaceRules.CloneEligibility? {
            NativeWorkspaceRules.cloneEligibility(event: event, actors: actors, remoteActorIDs: ["r"])
        }
        #expect(resolve(.null) == nil)
        #expect(resolve(message("")) == nil)
        #expect(resolve(message("1", data: ["_optimistic": .bool(true)])) == nil)
        #expect(resolve(message("2", by: "user", to: ["@all"])) == .allowed(actorID: "a"))
        #expect(resolve(message("3", by: "user", to: ["r", "c"])) == .allowed(actorID: "c"))
        #expect(resolve(message("4", by: "user", to: ["b", "a"])) == .unsupported)
        #expect(resolve(message("5", by: "user", to: ["r"])) == .remote)
        #expect(resolve(message("6", by: "user", to: ["gone"])) == .missing)
        #expect(resolve(message("7", data: ["src_group_id": .string("elsewhere")])) == .remote)
        #expect(resolve(message("8", by: "gone", data: ["sg": .object(["author": .string("r")])])) == .remote)
        #expect(resolve(message("9")) == .allowed(actorID: "a"))
    }

    @Test func externalAndInternalSessionsCannotBeCloned() {
        for (field, value) in [("external_session_id", "s"), ("runtime_state_source", "EXTERNAL_SESSION"),
                               ("internal_kind", "chet"), ("internal_kind", "voice_secretary"),
                               ("runtime", "custom")] {
            var actor: [String: JSONValue] = ["id": .string("a"), "runtime": .string("claude")]
            actor[field] = .string(value)
            #expect(NativeWorkspaceRules.cloneEligibility(event: message("1"), actors: [.object(actor)]) == .unsupported)
        }
    }
}

extension NativeWorkspaceTests {
    private func adminHost() throws -> HostRecord {
        let url = try #require(URL(string: "https://host.test:8443"))
        // Credential changes also evict host-specific attachment caches.
        return HostRecord(hostId: UUID().uuidString, displayName: "Studio", baseURL: url,
                          hostPublicKey: "key", deviceId: "device", deviceName: "Phone", scopes: [.read])
    }

    @Test func adminSessionsBindHostEndpointAndDevice() async throws {
        let secrets = InMemorySecretStore()
        let store = HostAdminAuthStore(secretStore: secrets)
        let a = try adminHost(), b = try adminHost()
        try await store.save(token: "synthetic-a", for: a)
        try await store.save(token: "synthetic-b", for: b)
        let fresh = HostAdminAuthStore(secretStore: secrets)
        #expect(try await fresh.token(for: a) == "synthetic-a")
        #expect(try await fresh.token(for: b) == "synthetic-b")
        var changed = a
        changed.baseURL = try #require(URL(string: "https://host.test:9443"))
        #expect(try await fresh.token(for: changed) == nil)
        changed = a
        changed.deviceId = "new"
        #expect(try await fresh.token(for: changed) == nil)
        changed = a
        changed.hostPublicKey = "rotated"
        #expect(try await fresh.token(for: changed) == nil)
        let revision = await fresh.revision(a.hostId)
        await fresh.remove(hostID: a.hostId)
        await #expect(throws: CancellationError.self) {
            try await fresh.save(token: "late-response", for: a, ifCurrent: revision)
        }
        #expect(try await store.token(for: a) == nil)
        #expect(try await store.token(for: b) == "synthetic-b")
    }

    @Test func sessionRequiresExplicitAdminPrincipal() {
        func session(_ kind: String, signedIn: Bool = true, admin: Bool = true) -> WorkspaceSession {
            WorkspaceSession(json: .object(["web_access_session": .object([
                "current_browser_signed_in": .bool(signedIn), "principal_kind": .string(kind),
                "is_admin": .bool(admin)
            ])]))
        }
        #expect(session("token").isAdmin)
        #expect(session("local").isAdmin)
        #expect(session("token", signedIn: false).authRequired)
        #expect(session("token", admin: false).authRequired)
        #expect(session("device").authRequired)
        #expect(WorkspaceSession(json: .null).authRequired)
    }

    @Test func groupHistoryCursorUsesFirstValidEventAndStopsOnEmptyPage() {
        func page(_ rows: [JSONValue]) -> WorkspaceMessagePage {
            WorkspaceMessagePage(json: .object(["events": .array(rows), "has_more": .bool(true)]))
        }
        let first: JSONValue = .object(["event_id": .string(" older ")])
        let history = page([.null, message(" "), first, message("older"), message("latest")])
        #expect(history.hasMore)
        #expect(history.before == "older")
        #expect(history.messages.map(\.id) == ["older", "latest"])
        let live = message("latest", data: ["text": .string("edited")])
        let merged = NativeWorkspaceRules.merge(older: history.messages.map(\.raw), current: [live])
        #expect(merged == [first, live])
        #expect(page([.null]).before == nil)
        #expect(!page([]).hasMore)
    }

    @Test func tasksAndActorsKeepUnknownStatesAndRejectMalformedValues() throws {
        #expect(WorkspaceTask(json: .object(["id": .string(" ")])) == nil)
        #expect(WorkspaceActor(json: .object(["actor_id": .integer(2)])) == nil)
        let task = try #require(WorkspaceTask(json: .object([
            "task_id": .string(" T1 "), "title": .string(" "), "status": .string("future"), "rev": .string("7")
        ])))
        #expect(task.title == "T1")
        #expect(task.status == "future")
        #expect(task.rev == 7)
        let malformed = try #require(WorkspaceTask(json: .object([
            "id": .string("T2"), "status": .bool(true), "rev": .string("9999999999999999999999999")
        ])))
        #expect(malformed.status.isEmpty)
        #expect(malformed.rev == 0)
        let actor = try #require(WorkspaceActor(json: .object([
            "actor_id": .string(" a "), "running": .string("true"), "runtime": .string("codex")
        ])))
        #expect(actor.title == "a")
        #expect(!actor.running)
        #expect(NativeWorkspaceRules.cloneEligibility(event: message("e"), actors: [actor.raw]) == .allowed(actorID: "a"))
        #expect(WorkspaceActor(json: .object(["id": .string("b"), "running": .bool(true)]))?.running == true)
    }
}

extension NativeWorkspaceTests {
    @Test func failedLogoutBlocksUseUntilClearCanBeRetried() async throws {
        let secrets = InMemorySecretStore()
        let store = HostAdminAuthStore(secretStore: secrets)
        let host = try adminHost()
        try await store.save(token: "synthetic", for: host)
        #expect(try await store.hasCredential(for: host))
        secrets.setSimulatedFailure("locked")
        #expect(await store.remove(hostID: host.hostId) == false)
        secrets.setSimulatedFailure(nil)
        #expect(try await store.hasCredential(for: host) == false)
        try await store.clear(hostID: host.hostId)
        let reopened = HostAdminAuthStore(secretStore: secrets)
        #expect(try await reopened.hasCredential(for: host) == false)
    }

    @Test func staleUnauthorizedResponseCannotEraseNewLogin() async throws {
        let store = HostAdminAuthStore(secretStore: InMemorySecretStore())
        let host = try adminHost()
        try await store.save(token: "old", for: host)
        try await store.save(token: "new", for: host)
        try await store.invalidate("old", for: host)
        #expect(try await store.token(for: host) == "new")
        try await store.invalidate("new", for: host)
        #expect(try await store.hasCredential(for: host) == false)
    }

    @Test func eventStreamHandlesBOMMultilineJSONAndMixedLineEndings() throws {
        var parser = WorkspaceSSEParser()
        let wire = "\u{FEFF}id: e1\r\nevent: ledger\r\n: heartbeat\r\ndata: {\r\ndata: \"text\":\"你好🌱\"}\r\n\r\n"
            + "id: bad\0id\rdata: first\rdata: second\r\r: ping\n\ndata: unfinished\n"
        let events = try wire.utf8.compactMap { try parser.append($0) }
        #expect(events == [
            WorkspaceEvent(id: "e1", event: "ledger", data: .object(["text": .string("你好🌱")])),
            WorkspaceEvent(id: nil, event: "message", data: .string("first\nsecond"))
        ])
        let last = try parser.append(10)
        #expect(last?.data == .string("unfinished"))
    }

    @Test func responseRequiresSuccessStatusAndEnvelope() throws {
        let body = Data(#"{"ok":true,"result":{"id":"g"}}"#.utf8)
        let result = try NativeWorkspaceClient.decode(body, status: 201)
        #expect(result == .object(["id": .string("g")]))
        for (status, code) in [(200, "invalid_response"), (401, "auth_required"), (403, "permission_denied"),
                               (422, "invalid_args"), (429, "rate_limited"), (503, "http_error")] {
            let input = status == 401 ? body : Data("private diagnostic".utf8)
            let error = try #require(throws: WorkspaceError.self) {
                try NativeWorkspaceClient.decode(input, status: status)
            }
            #expect(error.status == status)
            #expect(error.code == code)
            #expect(!error.message.contains("private diagnostic"))
        }
    }

    @Test func serverFaultPreservesCodeAndDetailsWithoutEchoingDiagnostics() throws {
        let body = Data(#"{"ok":false,"error":{"code":"conflict","message":"private diagnostic","details":{"rev":2}}}"#.utf8)
        let error = try #require(throws: WorkspaceError.self) {
            try NativeWorkspaceClient.decode(body, status: 500)
        }
        #expect(error.code == "conflict")
        #expect(error.details?["rev"] == .integer(2))
        #expect(!error.message.contains("private diagnostic"))
    }
}

extension NativeWorkspaceTests {
    @Test func structuredClientMessagesAreAvailableButNotShownAsDiagnostics() throws {
        for message in ["A newer version exists", "Bearer synthetic", "Read /tmp/secret", "cookie=value"] {
            let json: JSONValue = .object(["ok":.bool(false), "error":.object([
                "code":.string("conflict"), "message":.string(message)
            ])])
            let error = try #require(throws: WorkspaceError.self) {
                try NativeWorkspaceClient.decode(JSONEncoder().encode(json), status:409)
            }
            #expect(error.code == "conflict")
            #expect((error.message == message) == (message == "A newer version exists"))
            #expect(!error.localizedDescription.contains(message))
        }
    }

    @Test func streamErrorsAreNotChatEvents() {
        for code in ["auth_required", "global_stream_lagged", "ledger_replay_failed"] {
            let fault: JSONValue = .object(["code":.string(code), "message":.string("private diagnostic")])
            let event = WorkspaceEvent(id:nil,event:"error",data:.object(["ok":.bool(false),"error":fault]))
            let error = NativeWorkspaceClient.streamFailure(event)
            #expect(error?.code == code)
            #expect(error?.status == (code == "auth_required" ? 401 : 0))
            #expect(error?.message != "private diagnostic")
            #expect(NativeWorkspaceClient.streamFailure(.init(id:nil,event:"ledger",data:fault)) == nil)
        }
    }

    @Test func multipartUsesOneFilePerChetAndSanitizesOnlyTheName() throws {
        let file = WorkspaceUpload(filename:"test\"file\\.txt",mimeType:"text/plain",data:Data("hello".utf8))
        let route = "/api/v1/groups/g/clones/id/chet/attachments"
        let url = try AttachmentTransfer.multipart(path:route, fields:[:], files:[file], boundary:"fixture")
        defer { try? FileManager.default.removeItem(at:url) }
        let body = try String(contentsOf:url,encoding:.utf8)
        #expect(body.contains("name=\"file\"; filename=\"test_file_.txt\""))
        #expect(body.contains("\r\nhello\r\n"))
        #expect(throws: WorkspaceError.self) {
            try AttachmentTransfer.multipart(path:route,fields:[:],files:[file,file],boundary:"fixture")
        }
    }

    @Test func nativeRoutesStayUnderThePairedOriginAndKeepSessionsSeparate() throws {
        let host = try adminHost()
        let client = NativeWorkspaceClient(host:host, auth:HostAdminAuthStore(secretStore: InMemorySecretStore()))
        for path in ["/api/v1/../x","/api/v1/%2e%2e/x","/api/v1/groups/%2f/x","https://other.test/api/v1/chets","//other.test/x","/api/v1/chets#extra"] {
            #expect(throws: WorkspaceError.self) { try client.url(path) }
        }
        let address = try #require(ChetAddress(hostID:host.hostId,chetID:"studio"))
        let side = WorkspaceConversation.chet(address, sessionID:"session")
        #expect(try side.path(hostID:host.hostId) == "/api/v1/chets/studio/chet/sessions/session/chet")
        #expect(throws: WorkspaceError.self) { try side.path(hostID:"other") }
        #expect(try WorkspaceConversation.clone(groupID:"g",cloneID:"c").path(hostID:host.hostId) == "/api/v1/groups/g/clones/c/chet")
        let socket = try client.url("/api/v1/events/ws",socket:true)
        #expect(socket.scheme == "wss" && socket.host == "host.test" && socket.port == 8443)
        let query = try client.url("/api/v1/chet/history",query:[URLQueryItem(name:"before",value:"x+y")])
        #expect(query.absoluteString.hasSuffix("before=x%2By"))
    }

    @Test func conversationLimitsAndMainSessionEdits() throws {
        for (requested, sent) in [(0, "1"), (60, "60"), (101, "100")] {
            let query = try NativeWorkspaceClient.conversationQuery(before: "cursor", after: nil, limit: requested)
            #expect(query == [URLQueryItem(name: "limit", value: sent), URLQueryItem(name: "before", value: "cursor")])
        }
        #expect(throws: WorkspaceError.self) {
            try NativeWorkspaceClient.conversationQuery(before: "a", after: "b", limit: 20)
        }
        try NativeWorkspaceClient.validateSessionChange("main", patch: ["title": .string("Studio")])
        for field in ["runtime", "model", "archived"] {
            #expect(throws: WorkspaceError.self) {
                try NativeWorkspaceClient.validateSessionChange("main", patch: [field: .null, "title": .string("X")])
            }
            try NativeWorkspaceClient.validateSessionChange("other", patch: [field: .null])
        }
    }

    @Test func oldTaskStillSendsRevisionZero() throws {
        let task = try #require(WorkspaceTask(json: .object(["id": .string("T004")])))
        let update = try NativeWorkspaceClient.taskBody(.update, task: task, fields: ["title": .string("Review")])
        let op = try #require(update["ops"]?.arrayValue?.first)
        #expect(op["task_id"] == .string("T004"))
        #expect(op["if_task_rev"] == .integer(0))
        let invalid = WorkspaceTask(json: .object(["id": .string("T004"), "rev": .integer(-1)]))
        #expect(throws: WorkspaceError.self) { try NativeWorkspaceClient.taskBody(.move, task: invalid, fields: [:]) }
    }

    @Test func returnToGroupDoesNotReplayALinkOrChangeHosts() throws {
        var host = try adminHost()
        var navigation = NativeWorkspaceNavigation()
        let link = NativeWorkspaceTarget(hostID: host.hostId, groupID: "same", eventID: "message")
        let opened = navigation.open(link, hosts: [host])
        #expect(opened)
        navigation.prepareReturn()
        #expect(navigation.target == link)
        navigation.didNavigate(link, on: host.hostId)
        #expect(navigation.inGroup && navigation.target == nil)
        navigation.prepareReturn()
        #expect(navigation.target?.groupID == "same")
        #expect(navigation.target?.eventID == nil)
        navigation.didNavigate(navigation.target, on: host.hostId)
        navigation.didNavigate(nil, on: host.hostId)
        #expect(!navigation.inGroup)
        navigation.prepareReturn()
        #expect(navigation.target == nil)
        let reopened = navigation.open(link, hosts: [host])
        #expect(reopened)
        navigation.select("other")
        navigation.didNavigate(link, on: host.hostId)
        navigation.prepareReturn()
        #expect(navigation.hostID == "other" && navigation.target == nil)
        host.isRevoked = true
        let rejected = navigation.open(link, hosts: [host])
        #expect(!rejected)
        #expect(navigation.hostID == "other")
    }

    @Test func avatarLoaderConfinesImagesToPairedInstallation() throws {
        var host = try adminHost()
        host.baseURL = try #require(URL(string: "https://host.test:8443/team/ui"))
        let client = NativeWorkspaceClient(host: host, auth: HostAdminAuthStore(secretStore: InMemorySecretStore()))
        let origin = "https://host.test:8443/team"
        let path = "/api/v1/groups/team/actors/bot/avatar?v=3"
        let actor = try #require(URL(string: origin + path))
        #expect(try client.avatarRoute(actor) == path)
        for raw in ["https://host.test/team" + path, "https://other.test:8443/team" + path,
                    "https://host.test:8443" + path, origin + "/api/v1/groups/team/actors/bot/env_private",
                    origin + "/api/v1/groups/team/actors/%2F/avatar", origin + path + "#ignored"] {
            let url = try #require(URL(string: raw))
            #expect(throws: WorkspaceError.self) { try client.avatarRoute(url) }
        }
    }
}
