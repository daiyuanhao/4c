import Foundation

/// 单个 Host 当前实际生效的传输通道（与 Rust `cccc-client-core` `TransportMode` 1:1 对齐）。
public enum HostTransportMode: String, Codable, Sendable, Hashable {
    case direct
    case relay
    case offline

    public var displayLabel: String {
        switch self {
        case .direct: return L10n.t("transport.direct")
        case .relay: return L10n.t("transport.relay")
        case .offline: return L10n.t("transport.offline")
        }
    }
}

/// 单个 Host 的连接健康状态（单 Host 故障隔离，不阻塞其他 Host）。
public enum HostConnectionState: Codable, Sendable, Equatable {
    case online
    case syncing
    case offline(reason: String)
    case revoked

    public var isHealthy: Bool {
        switch self {
        case .online, .syncing: return true
        case .offline, .revoked: return false
        }
    }

    public var label: String {
        switch self {
        case .online: return L10n.t("connection.connected")
        case .syncing: return L10n.t("connection.syncing")
        case .offline: return L10n.t("connection.offline")
        case .revoked: return L10n.t("connection.revoked")
        }
    }
}

/// 已配对 Host 的本地元数据（bearer token 与 Ed25519 私钥仅存 Keychain，不落明文 JSON）。
public struct HostRecord: Codable, Sendable, Hashable, Identifiable {
    public let hostId: String
    public var displayName: String
    public var baseURL: URL
    public var hostPublicKey: String
    public var deviceId: String
    public var deviceName: String
    public var scopes: [DeviceScope]
    public var allowedGroups: [String]
    public var pairedAt: String
    public var lastSyncedAt: Date?
    public var isDemo: Bool
    public var isRevoked: Bool
    public var relayUrl: String?
    public var e2eeFingerprint: String?
    public var transportMode: HostTransportMode

    public init(
        hostId: String,
        displayName: String,
        baseURL: URL,
        hostPublicKey: String,
        deviceId: String,
        deviceName: String,
        scopes: [DeviceScope],
        allowedGroups: [String] = [],
        pairedAt: String = ISO8601DateParser.format(),
        lastSyncedAt: Date? = nil,
        isDemo: Bool = false,
        isRevoked: Bool = false,
        relayUrl: String? = nil,
        e2eeFingerprint: String? = nil,
        transportMode: HostTransportMode = .direct
    ) {
        self.hostId = hostId
        self.displayName = displayName
        self.baseURL = baseURL
        self.hostPublicKey = hostPublicKey
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.scopes = scopes
        self.allowedGroups = allowedGroups
        self.pairedAt = pairedAt
        self.lastSyncedAt = lastSyncedAt
        self.isDemo = isDemo
        self.isRevoked = isRevoked
        self.relayUrl = relayUrl
        self.e2eeFingerprint = e2eeFingerprint
        self.transportMode = transportMode
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.hostId = try container.decode(String.self, forKey: .hostId)
        self.displayName = try container.decode(String.self, forKey: .displayName)
        self.baseURL = try container.decode(URL.self, forKey: .baseURL)
        self.hostPublicKey = try container.decode(String.self, forKey: .hostPublicKey)
        self.deviceId = try container.decode(String.self, forKey: .deviceId)
        self.deviceName = try container.decode(String.self, forKey: .deviceName)
        self.scopes = try container.decode([DeviceScope].self, forKey: .scopes)
        self.allowedGroups = try container.decodeIfPresent([String].self, forKey: .allowedGroups) ?? []
        self.pairedAt = try container.decodeIfPresent(String.self, forKey: .pairedAt)
            ?? ISO8601DateParser.format()
        self.lastSyncedAt = try container.decodeIfPresent(Date.self, forKey: .lastSyncedAt)
        self.isDemo = try container.decodeIfPresent(Bool.self, forKey: .isDemo) ?? false
        self.isRevoked = try container.decodeIfPresent(Bool.self, forKey: .isRevoked) ?? false
        self.relayUrl = try container.decodeIfPresent(String.self, forKey: .relayUrl)
        self.e2eeFingerprint = try container.decodeIfPresent(String.self, forKey: .e2eeFingerprint)
        self.transportMode = try container.decodeIfPresent(HostTransportMode.self, forKey: .transportMode) ?? .direct
    }

    public var id: String { hostId }

    public func hasScope(_ scope: DeviceScope) -> Bool {
        scopes.contains(scope)
    }

    /// 是否具备可直接通过内嵌 `WKWebView` 加载完整 Web 工作台的地址（排除示例主机、已撤销主机与纯中继占位地址）。
    public var supportsWebWorkspace: Bool {
        guard !isDemo, !isRevoked else { return false }
        guard let scheme = baseURL.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = baseURL.host?.lowercased(),
              !host.isEmpty,
              host != "relay.invalid"
        else {
            return false
        }
        return true
    }

    /// 构造该主机的 Web 工作台地址，支持通过 `?group=<id>&event=<id>&tab=chat` 直达对应群聊或原消息。
    public func webWorkspaceURL(groupId: String? = nil, eventId: String? = nil) -> URL? {
        guard supportsWebWorkspace else { return nil }
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            return nil
        }
        components.fragment = nil
        let basePath = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if basePath.isEmpty {
            components.path = "/ui/"
        } else if basePath == "ui" || basePath.hasSuffix("/ui") {
            components.path = "/\(basePath)/"
        } else {
            components.path = "/\(basePath)/ui/"
        }

        var queryItems: [URLQueryItem] = []
        if let groupId = groupId?.trimmingCharacters(in: .whitespacesAndNewlines), !groupId.isEmpty {
            queryItems.append(URLQueryItem(name: "group", value: groupId))
            if let eventId = eventId?.trimmingCharacters(in: .whitespacesAndNewlines), !eventId.isEmpty {
                queryItems.append(URLQueryItem(name: "event", value: eventId))
            }
            queryItems.append(URLQueryItem(name: "tab", value: "chat"))
        }
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        return components.url
    }

    /// Only the exact chat links this app generates may reuse the open workspace.
    /// Login exchanges and other paths, including other installations on the same host,
    /// must still go through WebKit navigation.
    public func webWorkspaceJump(from current: URL, to target: URL) -> (group: String, event: String)? {
        guard let home = webWorkspaceURL(),
              isSameOrigin(as: current), current.user == nil, current.password == nil,
              current.path == home.path,
              let query = URLComponents(url: target, resolvingAgainstBaseURL: false)?.queryItems,
              let group = query.first(where: { $0.name == "group" })?.value,
              !group.isEmpty else { return nil }
        let event = query.first(where: { $0.name == "event" })?.value ?? ""
        guard let canonical = webWorkspaceURL(groupId: group, eventId: event),
              canonical.absoluteString == target.absoluteString else { return nil }
        return (group, event)
    }

    /// 判断目标 URL 是否与当前主机同源（同 scheme + host + 有效端口），用于区分 WebView 内跳转与系统浏览器外链。
    public func isSameOrigin(as candidate: URL) -> Bool {
        guard let lhsScheme = baseURL.scheme?.lowercased(),
              let rhsScheme = candidate.scheme?.lowercased(),
              lhsScheme == rhsScheme,
              let lhsHost = baseURL.host?.lowercased(),
              let rhsHost = candidate.host?.lowercased(),
              lhsHost == rhsHost
        else {
            return false
        }
        let defaultPort: (String) -> Int = { $0 == "https" ? 443 : 80 }
        let lhsPort = baseURL.port ?? defaultPort(lhsScheme)
        let rhsPort = candidate.port ?? defaultPort(rhsScheme)
        return lhsPort == rhsPort
    }

    /// 校验用户粘贴的 Web 登录链接（如 `/api/v1/web_access/exchange?code=...`），仅允许有效 `http/https` 地址。
    public static func validatedWebLoginURL(from raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host?.lowercased(),
              !host.isEmpty,
              host != "relay.invalid"
        else {
            return nil
        }
        return url
    }

    /// 将用户粘贴的一次性 Web 登录链接匹配到已配对且支持 Web 工作台的同源主机，防止跨源跳转到外部 Safari 误消费登录码。
    public static func resolveWebLoginTarget(
        from raw: String,
        among hosts: [HostRecord]
    ) -> (host: HostRecord, url: URL)? {
        guard let url = validatedWebLoginURL(from: raw),
              let matchedHost = hosts.first(where: { $0.supportsWebWorkspace && $0.isSameOrigin(as: url) })
        else {
            return nil
        }
        return (matchedHost, url)
    }
}

/// 多主机 `WKWebView` LRU 保活池淘汰策略（纯值类型，便于核心层单元测试与 iOS 池容器共用）：
/// - 默认最多同时保活 4 台最近访问的主机 WebView；
/// - 切回已保活主机时 0ms 秒开不重刷；超限、主机移除/吊销或系统内存警告时精准返回应销毁的主机 ID 列表。
public struct WebWorkspacePoolPolicy: Sendable, Equatable {
    public let maxCapacity: Int
    /// 按访问先后排列的活跃主机 ID（队尾为最近访问）。
    public private(set) var accessOrder: [String]

    public init(maxCapacity: Int = 4, accessOrder: [String] = []) {
        self.maxCapacity = max(1, maxCapacity)
        self.accessOrder = accessOrder
    }

    /// 标记指定主机为最近访问；若超出上限，返回被淘汰的最旧主机 ID（绝不淘汰刚访问的 `hostId`）。
    @discardableResult
    public mutating func touch(_ hostId: String) -> [String] {
        accessOrder.removeAll { $0 == hostId }
        accessOrder.append(hostId)
        var evicted: [String] = []
        while accessOrder.count > maxCapacity {
            let oldest = accessOrder.removeFirst()
            if oldest != hostId {
                evicted.append(oldest)
            }
        }
        return evicted
    }

    /// 清理已从主机列表移除或被撤销的主机，返回应立即销毁的 ID。
    @discardableResult
    public mutating func prune(validHostIds: Set<String>) -> [String] {
        let evicted = accessOrder.filter { !validHostIds.contains($0) }
        accessOrder.removeAll { !validHostIds.contains($0) }
        return evicted
    }

    /// 收到系统内存警告时，仅保留当前正在展示的主机，淘汰其余所有后台非活跃主机。
    @discardableResult
    public mutating func evictInactive(keeping activeHostId: String?) -> [String] {
        let evicted = accessOrder.filter { $0 != activeHostId }
        if let activeHostId, accessOrder.contains(activeHostId) {
            accessOrder = [activeHostId]
        } else {
            accessOrder.removeAll()
        }
        return evicted
    }
}

/// 跨 Host 聚合后的组摘要（同时支撑顶部筛选与 Working 分组展示）。
public struct GroupSummary: Codable, Sendable, Hashable, Identifiable {
    public let hostId: String
    public let hostName: String
    public let groupId: String
    public let title: String
    public let unreadCount: Int
    public let runningCount: Int
    public let needsYouCount: Int

    public init(
        hostId: String,
        hostName: String,
        groupId: String,
        title: String,
        unreadCount: Int,
        runningCount: Int,
        needsYouCount: Int
    ) {
        self.hostId = hostId
        self.hostName = hostName
        self.groupId = groupId
        self.title = title
        self.unreadCount = unreadCount
        self.runningCount = runningCount
        self.needsYouCount = needsYouCount
    }

    public var id: String { "\(hostId)::\(groupId)" }
}

/// 按需懒加载的群聊轻量消息条目（仅在用户打开详情展开上下文时拉取，首页绝不预拉）。
public struct ThreadMessage: Codable, Sendable, Hashable, Identifiable {
    public let id: String
    public let sender: String
    public let isUser: Bool
    public let text: String
    public let timestamp: String

    public init(
        id: String,
        sender: String,
        isUser: Bool,
        text: String,
        timestamp: String
    ) {
        self.id = id
        self.sender = sender
        self.isUser = isUser
        self.text = text
        self.timestamp = timestamp
    }

    public var date: Date? {
        ISO8601DateParser.parse(timestamp)
    }
}
