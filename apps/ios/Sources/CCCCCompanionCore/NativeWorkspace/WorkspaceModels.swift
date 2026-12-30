import Foundation

/// The HTTP transport returns only the result envelope on success. A status of
/// zero means the request was rejected locally or no HTTP response arrived.
public struct WorkspaceError: LocalizedError, Sendable, Equatable {
    public let status: Int
    public let code: String
    public let message: String
    public let details: JSONValue?
    /// Default display never includes text provided by a remote host.
    public var errorDescription: String? {
        switch status {
        case 401, 403: L10n.t("chet.error.login")
        case 400...599: HTTPURLResponse.localizedString(forStatusCode: status)
        default: L10n.t("chet.error.connection")
        }
    }

    public init(status: Int = 0, code: String, message: String, details: JSONValue? = nil) {
        self.status = status
        self.code = code
        self.message = message
        self.details = details
    }

    static let invalid = WorkspaceError(code: "invalid_request", message: "Invalid workspace request.")
    static let response = WorkspaceError(code: "invalid_response", message: "Unexpected response from the host.")
    static let denied = WorkspaceError(status: 401, code: "auth_required", message: "Administrator sign-in required.")
    static let connection = WorkspaceError(code: "connection_failed", message: "Could not connect to the host.")
}

public struct WorkspaceSession: Sendable, Equatable {
    public let authenticated: Bool
    public let isAdmin: Bool
    public let authRequired: Bool
    public let bootstrapRequired: Bool
    public let principalKind: String
    public let userID: String

    public init(json: JSONValue) {
        let value = json["web_access_session"] ?? json
        authenticated = value["current_browser_signed_in"]?.boolValue == true
        principalKind = value["principal_kind"]?.stringValue ?? "anonymous"
        isAdmin =
            authenticated && value["is_admin"]?.boolValue == true
            && (principalKind == "local" || principalKind == "token")
        authRequired = !isAdmin
        bootstrapRequired = value["bootstrap_required"]?.boolValue == true
        userID = value["user_id"]?.stringValue ?? ""
    }
}

public struct WorkspaceEvent: Sendable, Equatable {
    public let id: String?
    public let event: String
    public let data: JSONValue
    public init(id: String?, event: String, data: JSONValue) {
        self.id = id
        self.event = event
        self.data = data
    }
}

public struct WorkspaceUpload: Sendable {
    public let filename: String
    public let mimeType: String
    public let data: Data
    public init(filename: String, mimeType: String, data: Data) {
        self.filename = filename
        self.mimeType = mimeType
        self.data = data
    }
}

private func identifier(_ value: JSONValue, _ key: String) -> String? {
    guard let id = value[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
        !id.isEmpty
    else { return nil }
    return id
}

public struct WorkspaceGroup: Sendable, Identifiable, Hashable {
    public let id: String
    public let raw: JSONValue
    public var title: String { identifier(raw, "title") ?? id }
    public var topic: String { raw["topic"]?.stringValue ?? "" }
    public init?(json: JSONValue) {
        guard let id = identifier(json, "group_id") ?? identifier(json, "id") else { return nil }
        self.id = id
        raw = json
    }
}

public struct WorkspaceMessage: Sendable, Identifiable, Hashable {
    public let id: String
    public let raw: JSONValue
    public var by: String { raw["by"]?.stringValue ?? "" }
    public var timestamp: String { raw["ts"]?.stringValue ?? "" }
    public var text: String { raw["data"]?["text"]?.stringValue ?? raw["text"]?.stringValue ?? "" }
    public var attachments: [JSONValue] { raw["data"]?["attachments"]?.arrayValue ?? [] }
    public var replyTo: String? { raw["data"]?["reply_to"]?.stringValue }
    public init?(json: JSONValue) {
        guard let id = identifier(json, "id") ?? identifier(json, "event_id") else { return nil }
        self.id = id
        raw = json
    }
}

public struct WorkspaceMessagePage: Sendable, Equatable {
    public let messages: [WorkspaceMessage]
    public let hasMore: Bool
    /// The host's exclusive cursor for older messages. Never infer it from a date.
    public var before: String? { messages.first?.id }
    public init(json: JSONValue) {
        var seen = Set<String>()
        messages = (json["events"]?.arrayValue ?? []).compactMap { event in
            guard let message = WorkspaceMessage(json: event), seen.insert(message.id).inserted else { return nil }
            return message
        }
        hasMore = json["has_more"]?.boolValue == true && !messages.isEmpty
    }
}

public struct WorkspaceActor: Sendable, Identifiable, Hashable {
    public let id: String
    public let raw: JSONValue
    public var title: String { identifier(raw, "title") ?? id }
    public var runtime: String { raw["runtime"]?.stringValue ?? "" }
    public var running: Bool { raw["running"]?.boolValue == true }
    public init?(json: JSONValue) {
        guard let id = identifier(json, "id") ?? identifier(json, "actor_id") else { return nil }
        self.id = id
        raw = json
    }
}

public struct WorkspaceTask: Sendable, Identifiable, Hashable {
    public let id: String
    public let raw: JSONValue
    public var title: String { identifier(raw, "title") ?? id }
    public var status: String { raw["status"]?.stringValue ?? "" }
    public var rev: Int {
        if case .integer(let n) = raw["rev"] { return Int(exactly: n) ?? 0 }
        return Int(raw["rev"]?.stringValue ?? "") ?? 0
    }
    public init?(json: JSONValue) {
        guard let id = identifier(json, "id") ?? identifier(json, "task_id") else { return nil }
        self.id = id
        raw = json
    }
}

public struct WorkspaceClone: Sendable, Identifiable, Hashable {
    public let id: String
    public let raw: JSONValue
    public var title: String { identifier(raw, "title") ?? id }
    public var runtime: String { raw["runtime"]?.stringValue ?? "" }
    public var sourceEventID: String { raw["source"]?["event_id"]?.stringValue ?? "" }
    public init?(json: JSONValue) {
        guard let id = identifier(json, "id") else { return nil }
        self.id = id
        raw = json
    }
}

public protocol WorkspaceClient: Sendable {
    var host: HostRecord { get }
    var hostID: String { get }
    func session() async throws -> WorkspaceSession
    func exchange(code: String) async throws -> WorkspaceSession
    func exchange(url: URL) async throws -> WorkspaceSession
    func login(token: String) async throws -> WorkspaceSession
    func login(cookie: String) async throws -> WorkspaceSession
    func logout() async throws
    func perform(_ path: String, method: String, body: JSONValue?, query: [URLQueryItem]) async throws -> JSONValue
    func socket(_ path: String, query: [URLQueryItem]) async throws -> URLSessionWebSocketTask
    func upload(_ path: String, fields: [String: String], files: [WorkspaceUpload]) async throws -> JSONValue
    func download(_ path: String) async throws -> URL
    func groups() async throws -> [WorkspaceGroup]
    func group(groupID: String) async throws -> JSONValue
    func history(groupID: String, before: String?, limit: Int) async throws -> WorkspaceMessagePage
    func send(
        groupID: String, text: String, to: [String], clientID: String, replyTo: String?,
        files: [WorkspaceUpload], messageMode: String
    ) async throws -> JSONValue
    func events(groupID: String?, lastEventID: String?) -> AsyncThrowingStream<WorkspaceEvent, any Error>
    func headlessEvents(groupID: String) -> AsyncThrowingStream<WorkspaceEvent, any Error>
}

public struct NativeWorkspaceTarget: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let hostID: String
    public let groupID: String
    public let eventID: String?
    public init(hostID: String, groupID: String, eventID: String? = nil) {
        self.hostID = hostID
        self.groupID = groupID
        self.eventID = eventID
    }
}

/// Separate the one-shot link from the last visible group. Restoring a tab
/// must not re-focus an old notification or navigate after the user went back.
public struct NativeWorkspaceNavigation: Sendable {
    public private(set) var hostID: String?
    public private(set) var target: NativeWorkspaceTarget?
    private var currentGroup: String?
    public var inGroup: Bool { currentGroup != nil && target == nil }

    public init() {}

    public mutating func select(_ id: String?) {
        guard id != hostID else { return }
        hostID = id
        currentGroup = nil
        target = nil
    }

    @discardableResult
    public mutating func open(_ link: NativeWorkspaceTarget, hosts: [HostRecord]) -> Bool {
        guard !link.groupID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            hosts.contains(where: { $0.hostId == link.hostID && $0.supportsNativeWorkspace })
        else { return false }
        select(link.hostID)
        currentGroup = nil
        target = link
        return true
    }

    public mutating func didNavigate(_ route: NativeWorkspaceTarget?, on id: String) {
        guard id == hostID, route == nil || route?.hostID == id else { return }
        if let target, target.groupID != route?.groupID { return }
        currentGroup = route?.groupID
        target = nil
    }

    public mutating func prepareReturn() {
        guard target == nil, let hostID, let currentGroup else { return }
        target = NativeWorkspaceTarget(hostID: hostID, groupID: currentGroup)
    }

    public mutating func reset() {
        currentGroup = nil
        target = nil
    }
}
