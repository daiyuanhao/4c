import Foundation

/// A missing Chet ID selects the built-in Chet. An invalid named ID must never do so.
public struct ChetAddress: Sendable, Hashable, Identifiable {
    public let hostID: String
    public let chetID: String?
    public var id: Self { self }
    public var prefix: String { chetID.map { "/api/v1/chets/\($0)" } ?? "/api/v1" }

    public init?(hostID: String, chetID: String?) {
        if let id = chetID {
            guard (1...48).contains(id.utf8.count), id.first != "-", id.last != "-",
                  id.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 })
            else { return nil }
        }
        guard !hostID.isEmpty else { return nil }
        self.hostID = hostID
        self.chetID = chetID
    }

    public var calls: String { prefix + "/codex_voice/calls" }
    public func call(_ generation: String) -> String? {
        guard (1...128).contains(generation.utf8.count),
              generation.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) ||
                  (48...57).contains($0) || $0 == 45 || $0 == 95 }) else { return nil }
        return calls + "/" + generation
    }

    public func accepts(_ response: JSONValue) -> Bool {
        if let chetID { return response["chet_id"]?.stringValue == chetID }
        return response["chet_id"] == nil || response["chet_id"] == .null
    }
}

public struct ChetProfile: Sendable, Identifiable, Hashable {
    public let id: ChetAddress
    public let name: String
    public let runtime: String
    public init(id: ChetAddress, name: String, runtime: String) {
        self.id = id
        self.name = name
        self.runtime = runtime
    }

    public static func list(hostID: String, result: JSONValue) -> [Self] {
        guard let first = ChetAddress(hostID: hostID, chetID: nil) else { return [] }
        var seen = Set<ChetAddress>()
        var items = [Self(id: first, name: "Chet", runtime: "")]
        for entry in result["chets"]?.arrayValue ?? [] {
            guard let key = entry["id"]?.stringValue,
                  let id = ChetAddress(hostID: hostID, chetID: key),
                  let name = entry["name"]?.stringValue, !name.isEmpty,
                  seen.insert(id).inserted else { continue }
            items.append(Self(id: id, name: name, runtime: entry["runtime"]?.stringValue ?? ""))
        }
        return items
    }
}

public struct ChetLine: Identifiable, Sendable, Hashable {
    public let id: String
    public let outgoing: Bool
    public let text: String
    public let date: Date?
    public let voice: Bool

    public init(id: String, outgoing: Bool, text: String, date: Date?, voice: Bool = false) {
        self.id = id
        self.outgoing = outgoing
        self.text = text
        self.date = date
        self.voice = voice
    }

    public static func read(_ result: JSONValue) -> [Self] {
        var seen = Set<String>()
        return (result["records"]?.arrayValue ?? []).compactMap { item in
            guard let id = item["id"]?.stringValue, !id.isEmpty, seen.insert(id).inserted else { return nil }
            let isMine: Bool
            let value: String?
            let voice = item["kind"]?.stringValue == "transcript"
            switch item["kind"]?.stringValue {
            case "input":
                isMine = true
                value = item["request"]?["text"]?.stringValue
            case "result":
                isMine = false
                value = item["outcome"]?["text"]?.stringValue
            case "transcript":
                isMine = item["transcript"]?["role"]?.stringValue == "user"
                value = item["transcript"]?["text"]?.stringValue
            case "group_input":
                guard let source = result["sources"]?[id], source["status"]?.stringValue == "available"
                else { return nil }
                isMine = false
                value = source["text"]?.stringValue
            case "im_input":
                isMine = true
                value = item["input"]?["text"]?.stringValue
            default: return nil
            }
            guard let text = value?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
            return Self(id: id, outgoing: isMine, text: text,
                        date: item["created_at"]?.stringValue.flatMap(ISO8601DateParser.parse), voice: voice)
        }
    }
}

/// Keep ports separate even on hosts using a single DNS name, as in the Web service.
public struct ChetEndpoint: Sendable {
    public let hostID: String
    public let base: URL
    public let origin: String
    public let cookieName: String

    public init?(host: HostRecord) {
        guard host.supportsWebWorkspace, var parts = URLComponents(url: host.baseURL, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil, let scheme = parts.scheme?.lowercased() else { return nil }
        let secured = scheme == "https"
        let port = parts.port ?? (secured ? 443 : 80)
        cookieName = (secured ? "__Host-cccc_access_" : "cccc_access_") + String(port)
        hostID = host.hostId
        parts.query = nil
        parts.fragment = nil
        var prefix = parts.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if prefix == "ui" { prefix = "" }
        else if prefix.hasSuffix("/ui") { prefix.removeLast(3) }
        parts.path = ""
        guard let origin = parts.string else { return nil }
        self.origin = origin
        parts.path = prefix.isEmpty ? "" : "/" + prefix
        guard let base = parts.url else { return nil }
        self.base = base
    }

    public func url(path: String, query: [URLQueryItem] = [], socket: Bool = false) -> URL? {
        guard path.hasPrefix("/api/v1/"), !path.contains(".."),
              var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        parts.path += path
        if !query.isEmpty { parts.queryItems = query }
        if socket { parts.scheme = base.scheme == "https" ? "wss" : "ws" }
        return parts.url
    }
}

/// The voice bridge accepts only complete 20 ms frames of mono 24 kHz signed PCM16.
public struct ChetPCMFrames: Sendable {
    public static let byteCount = 960
    private var buffer = Data()
    public init() {}
    public mutating func append(_ bytes: Data) -> [Data] {
        buffer.append(bytes)
        var frames = [Data]()
        while buffer.count >= Self.byteCount {
            frames.append(Data(buffer.prefix(Self.byteCount)))
            buffer.removeFirst(Self.byteCount)
        }
        return frames
    }
    public mutating func reset() { buffer.removeAll(keepingCapacity: true) }
}

/// Preserve the provider's UTF-8 limit for context commands, including CJK text.
public enum ChetVoiceCommands {
    public static func frames(_ command: JSONValue) -> [JSONValue] {
        guard var object = command.objectValue,
              let kind = object["type"]?.stringValue,
              kind == "session.context.append" || kind == "delegation.context.append",
              let content = object["content"]?.arrayValue, content.count == 1,
              content[0]["type"]?.stringValue == "input_text",
              let text = content[0]["text"]?.stringValue, text.utf8.count > 500
        else { return [command] }

        var frames = [JSONValue]()
        var chunk = ""
        var count = 0
        func flush() {
            object["content"] = .array([.object(["type": .string("input_text"), "text": .string(chunk)])])
            frames.append(.object(object))
            chunk = ""
            count = 0
        }
        for scalar in text.unicodeScalars {
            let size = scalar.utf8.count
            if count + size > 500 { flush() }
            chunk.unicodeScalars.append(scalar)
            count += size
        }
        if count > 0 { flush() }
        return frames
    }
}
