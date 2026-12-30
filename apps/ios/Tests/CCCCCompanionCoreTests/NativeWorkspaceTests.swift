import Foundation
import Testing
@testable import CCCCCompanionCore

struct NativeWorkspaceTests {
    @Test(arguments: [CompanionLanguage.zhHans, .en, .ja])
    func translations(_ language: CompanionLanguage) {
        for key in NativeWorkspaceStrings.allKeys {
            let text = NativeWorkspaceStrings.t(key, language: language)
            #expect(text != key)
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
