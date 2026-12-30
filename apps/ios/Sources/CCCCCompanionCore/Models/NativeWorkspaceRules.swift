import Foundation

private extension JSONValue {
    func field(_ key: String) -> String {
        self[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    var eventID: String { field("id").isEmpty ? field("event_id") : field("id") }
    var actorID: String { field("id").isEmpty ? field("actor_id") : field("id") }

    var recipients: [String] {
        (self["to"]?.arrayValue ?? []).compactMap {
            $0.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty }
    }
}

public enum NativeWorkspaceRules {
    /// Both pages are chronological. Keep the live copy when a page overlaps it.
    public static func merge(older: [JSONValue], current: [JSONValue]) -> [JSONValue] {
        var ids = Set<String>()
        func unseen(_ row: JSONValue) -> Bool {
            let id = row.eventID
            return !id.isEmpty && ids.insert(id).inserted
        }
        let live = current.filter(unseen)
        return older.filter(unseen) + live
    }

    public enum CloneEligibility: Equatable, Sendable {
        case allowed(actorID: String)
        case remote, unsupported, missing
    }

    // Keep in sync with supportsStructuredMode / supportsAcpMode in web/src/types.ts.
    private static let runtimes: Set<String> = [
        "claude", "codex", "antigravity", "copilot", "devin", "cursor", "grok", "kimi",
        "auggie", "kiro", "hermes", "droid", "qoder", "vibe", "acp_plugin"
    ]
    private static let selectors: Set<String> = ["@all", "@peers", "@foreman", "@chet", "user", "@user"]

    private static func supportsClone(_ actor: JSONValue) -> Bool {
        runtimes.contains(actor.field("runtime").lowercased())
            && actor.field("external_session_id").isEmpty
            && actor.field("runtime_state_source").lowercased() != "external_session"
            && !["chet", "voice_secretary"].contains(actor.field("internal_kind").lowercased())
    }

    /// nil hides the action. A disabled reason must never silently redirect to another actor.
    public static func cloneEligibility(
        event: JSONValue, actors: [JSONValue], remoteActorIDs: Set<String> = []
    ) -> CloneEligibility? {
        let data = event["data"] ?? .null
        guard event.field("kind") == "chat.message", !event.eventID.isEmpty,
              data["_optimistic"]?.boolValue != true else { return nil }
        let local = actors.filter { !$0.actorID.isEmpty }
        func result(_ actor: JSONValue) -> CloneEligibility {
            supportsClone(actor) ? .allowed(actorID: actor.actorID) : .unsupported
        }
        let by = event.field("by")
        if by != "user" {
            let sender = local.last { $0.actorID == by }
            if remoteActorIDs.contains(by) || !data.field("src_group_id").isEmpty
                || !data.field("src_instance_id").isEmpty
                || (!by.isEmpty && sender == nil && data["sg"]?["author"]?.stringValue != nil) {
                return .remote
            }
            return sender.map(result) ?? .missing
        }
        let targets = data.recipients.filter { !selectors.contains($0) }
        if !targets.isEmpty {
            for target in targets {
                if let actor = local.last(where: { $0.actorID == target }) { return result(actor) }
            }
            return targets.contains(where: remoteActorIDs.contains) ? .remote : .missing
        }
        let leads = local.filter { $0.field("role") == "foreman" }
        let lead = leads.first { $0["enabled"]?.boolValue != false && $0.field("internal_kind").isEmpty }
            ?? leads.first
        let fallback = lead ?? local.first { $0["enabled"]?.boolValue != false && supportsClone($0) }
        return (fallback ?? local.first).map(result) ?? .missing
    }

    private enum Topic: Hashable {
        case task(String), thread(String), channel(String, String), external(String, String), parties(Set<String>)
    }

    private static func taskInText(_ text: String) -> String? {
        let tokens = text.split { !$0.isASCII || !($0.isLetter || $0.isNumber || $0 == "_") }
        var found: String?
        for token in tokens where token.first == "T" || token.first == "t" {
            guard token.count > 1, token.dropFirst().allSatisfy(\.isNumber) else { continue }
            let id = token.uppercased()
            if let found, found != id { return nil }
            found = id
        }
        return found
    }

    private static func channelOrParties(by: String, data: JSONValue) -> Topic {
        for direction in ["dst", "src"] {
            let instance = data.field(direction + "_instance_id").lowercased()
            let group = data.field(direction + "_group_id").lowercased()
            if !instance.isEmpty || !group.isEmpty { return .channel(instance, group) }
        }
        if let separator = by.range(of: "::") { return .channel("", String(by[..<separator.lowerBound])) }
        if by.hasPrefix("group_bridge:") { return .channel("", String(by.dropFirst("group_bridge:".count))) }
        if by.hasPrefix("connect:") { return .channel(String(by.dropFirst("connect:".count)), "") }
        let platform = data.field("source_platform").lowercased()
        let source = [data.field("source_user_id"), data.field("source_user_name")].first { !$0.isEmpty }
        if !platform.isEmpty && !["group_bridge_session", "cccc_connect"].contains(platform) {
            return .external(platform, source?.lowercased() ?? by)
        }
        if platform.isEmpty, let source, by.hasPrefix("user:") || ["", "user", "system"].contains(by) {
            return .external("external", source.lowercased())
        }
        return .parties(Set((data.recipients + [by]).map { $0.lowercased() }.filter { !$0.isEmpty }))
    }

    /// Pass only contiguous side conversations. The viewer decides which messages break the run.
    public static func topicBuckets(_ run: [JSONValue]) -> [[JSONValue]] {
        var output: [[JSONValue]] = []
        var start = run.startIndex
        var latest: Date?
        for (index, event) in run.enumerated() {
            let date = ISO8601DateParser.parse(event.field("ts"))
            let gap = date.flatMap { now in latest.map { now.timeIntervalSince($0) } } ?? 0
            if gap >= 900 || event.field("group_id") != run[start].field("group_id") {
                output += partition(run[start..<index])
                start = index
                latest = nil
            }
            if let date { latest = max(latest ?? date, date) }
        }
        return output + partition(run[start...])
    }

    private static func partition(_ run: ArraySlice<JSONValue>) -> [[JSONValue]] {
        var topics: [Topic: Int] = [:]
        var parents: [String: Int] = [:]
        var buckets: [(rows: [JSONValue], last: Int)] = []
        for (index, event) in run.enumerated() {
            let data = event["data"] ?? .null
            let reply = data.field("reply_to")
            let refs = data["refs"]?.arrayValue ?? []
            let task = refs.first { $0.field("kind") == "task_ref" && !$0.field("task_id").isEmpty }?
                .field("task_id").uppercased()
            let bucket: Int
            if let parent = parents[reply] {
                bucket = parent
                if let task, topics[.task(task)] == nil { topics[.task(task)] = parent }
            } else {
                let topic: Topic
                if let id = task ?? taskInText(data.field("text")) { topic = .task(id) }
                else if !reply.isEmpty { topic = .thread(reply) }
                else { topic = channelOrParties(by: event.field("by").lowercased(), data: data) }
                bucket = topics[topic] ?? buckets.count
                if bucket == buckets.count {
                    topics[topic] = bucket
                    buckets.append(([], index))
                }
            }
            buckets[bucket].rows.append(event)
            buckets[bucket].last = index
            let id = event.eventID
            if !id.isEmpty { parents[id] = bucket }
        }
        return buckets.sorted { $0.last < $1.last }.map(\.rows)
    }
}
