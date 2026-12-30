import Foundation
import CCCCCompanionCore

/// A thread is always anchored to its original host. A malformed session
/// must never turn into a request against the default Chet.
struct NativeThread: Hashable, Sendable, Identifiable {
    let hostID: String
    let chet: ChetAddress?
    let groupID: String?
    let sessionID: String
    let resource: String
    let prefix: String
    let attachmentRoot: String
    var id: Self { self }
    var isMain: Bool { sessionID == "main" }
    var isGroup: Bool { groupID != nil }

    init(main: ChetAddress) {
        hostID = main.hostID
        chet = main
        groupID = nil
        sessionID = "main"
        prefix = main.prefix
        resource = main.prefix + "/chet/sessions/main"
        attachmentRoot = main.prefix + "/chet/attachments"
    }

    init?(chet: ChetAddress, sessionID: String) {
        if sessionID == "main" { self.init(main: chet); return }
        guard Self.validID(sessionID) else { return nil }
        self.init(hostID: chet.hostID, chet: chet, groupID: nil, sessionID: sessionID,
                  path: chet.prefix + "/chet/sessions/" + sessionID)
    }

    init?(hostID: String, groupID: String, cloneID: String) {
        guard !hostID.isEmpty, let base = Self.clonesPath(groupID), Self.validID(cloneID) else { return nil }
        self.init(hostID: hostID, chet: nil, groupID: groupID, sessionID: cloneID, path: base + "/" + cloneID)
    }

    private init(hostID: String, chet: ChetAddress?, groupID: String?, sessionID: String, path: String) {
        self.hostID = hostID
        self.chet = chet
        self.groupID = groupID
        self.sessionID = sessionID
        prefix = path
        resource = path
        // Chet sessions share the parent's files. Group clones have private storage.
        attachmentRoot = (chet?.prefix ?? path) + "/chet/attachments"
    }

    static func validID(_ id: String) -> Bool {
        guard let uuid = UUID(uuidString: id) else { return false }
        return uuid.uuidString.lowercased() == id && id != "00000000-0000-0000-0000-000000000000"
    }

    static func safeSegment(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 160 && value.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
        }
    }

    static func clonesPath(_ group: String) -> String? {
        guard group.hasPrefix("g_"), group.count >= 5, safeSegment(group), !group.contains("-") else { return nil }
        return "/api/v1/groups/" + group + "/clones"
    }

    func analyst(_ generation: String) -> String? {
        guard Self.safeSegment(generation) else { return nil }
        return prefix + "/codex_voice/analysts/" + generation
    }
}

extension JSONValue {
    func threadString(_ key: String) -> String {
        self[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
    func threadArray(_ key: String) -> [JSONValue] { self[key]?.arrayValue ?? [] }
}

struct NativeThreadStatus: Sendable, Equatable {
    let busy: Bool
    let stopped: Bool
    let generation: String
    let liveText: String
    let activity: String
    let model: String
    let effort: String
    let runtime: String
    let failed: Bool

    init(_ value: JSONValue = .null) {
        busy = ["working", "preparing", "queued"].contains { !value.threadArray($0).isEmpty }
            || value["owner_busy"]?.boolValue == true
        stopped = value["manually_stopped"]?.boolValue == true
        generation = value.threadString("generation")
        model = value.threadString("effective_model")
        effort = value.threadString("effective_effort")
        runtime = value.threadString("runtime")
        failed = value["history_write_failed"]?.boolValue == true ||
            (value["start_problem"] != nil && value["start_problem"] != .null)
        let live = value["live"] ?? .null
        liveText = live["text"]?.stringValue ?? ""
        activity = live.threadArray("activities").last?.threadString("summary") ?? ""
    }
}

struct NativeThreadSummary: Identifiable, Sendable, Hashable {
    let thread: NativeThread
    let raw: JSONValue
    var id: String { thread.sessionID }
    var title: String { raw.threadString("title") }
    var archived: Bool { raw["archived"]?.boolValue == true }
    var latest: String { raw.threadString("latest_result_id") }
    var status: NativeThreadStatus { .init(raw["status"] ?? .null) }
    var runtime: String { raw.threadString(thread.isGroup ? "runtime" : "effective_runtime") }
    var source: JSONValue { raw["source"] ?? .null }
    var hasWork: Bool { raw["has_user_turns"]?.boolValue != false || status.busy || !latest.isEmpty }
    var sourceName: String {
        let name = source.threadString("actor_title")
        return name.isEmpty ? source.threadString("actor_id") : name
    }

    init?(thread: NativeThread, raw: JSONValue) {
        guard raw.threadString("id") == thread.sessionID else { return nil }
        if let group = thread.groupID {
            guard raw.threadString("group_id") == group,
                  let source = raw["source"], !source.threadString("event_id").isEmpty,
                  !source.threadString("actor_id").isEmpty else { return nil }
        }
        self.thread = thread
        self.raw = raw
    }
}

struct ThreadContextLine: Identifiable, Sendable {
    let id: String
    let sender: String
    let text: String
    init?(_ record: JSONValue) {
        id = record.threadString("event_id")
        let title = record.threadString("by_title")
        sender = title.isEmpty ? record.threadString("by") : title
        text = record.threadString("text")
        guard !id.isEmpty, !text.isEmpty else { return nil }
    }
}
