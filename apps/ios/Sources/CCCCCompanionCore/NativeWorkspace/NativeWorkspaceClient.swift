import Foundation

/// Authorization is scoped to a single approved origin. Never follow redirects
/// with an administrator credential or fall back to a system cookie store.
private final class WorkspaceTransportPolicy: NSObject, URLSessionTaskDelegate {
    let finished: (@Sendable () -> Void)?

    init(finished: (@Sendable () -> Void)? = nil) { self.finished = finished }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        finished?()
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public final class NativeWorkspaceClient: WorkspaceClient, Sendable {
    public let host: HostRecord
    public var hostID: String { host.hostId }
    let auth: HostAdminAuthStore
    let network: URLSession
    let endpoint: ChetEndpoint?

    public init(host: HostRecord, auth: HostAdminAuthStore = .shared) {
        self.host = host
        self.auth = auth
        endpoint = ChetEndpoint(host: host)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 86_400
        network = URLSession(configuration: config, delegate: WorkspaceTransportPolicy(), delegateQueue: nil)
    }

    deinit { network.finishTasksAndInvalidate() }

    public static func segment(_ raw: String) -> String {
        let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        return raw.addingPercentEncoding(withAllowedCharacters: safe) ?? ""
    }

    static func transportError(_ error: any Error) -> any Error {
        if let error = error as? WorkspaceError { return error }
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return CancellationError() }
        if (error as? URLError)?.code == .timedOut {
            return WorkspaceError(code: "timeout", message: "The host did not respond in time.")
        }
        return WorkspaceError.connection
    }

    func url(_ path: String, query: [URLQueryItem] = [], socket: Bool = false) throws -> URL {
        guard !hostID.isEmpty, let endpoint,
            path.hasPrefix("/api/v1/"), !path.contains("#"), !path.contains("\\"),
            let route = URLComponents(string: path), route.host == nil, route.scheme == nil,
            var base = URLComponents(url: endpoint.base, resolvingAgainstBaseURL: false)
        else {
            throw WorkspaceError.invalid
        }
        let parts = route.percentEncodedPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        for raw in parts {
            guard let value = String(raw).removingPercentEncoding, !value.isEmpty, value != ".", value != "..",
                !value.contains("/"), !value.contains("\\"), !value.contains("%"),
                value.rangeOfCharacter(from: .controlCharacters) == nil
            else { throw WorkspaceError.invalid }
        }
        base.percentEncodedPath += route.percentEncodedPath
        let args = (route.queryItems ?? []) + query
        base.queryItems = args.isEmpty ? nil : args
        base.percentEncodedQuery = base.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        if socket { base.scheme = base.scheme == "https" ? "wss" : "ws" }
        guard let url = base.url else { throw WorkspaceError.invalid }
        return url
    }

    func request(
        _ path: String, method: String = "GET", query: [URLQueryItem] = [],
        socket: Bool = false, token: String?
    ) throws -> URLRequest {
        guard let endpoint, ["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"].contains(method) else {
            throw WorkspaceError.invalid
        }
        let url = try url(path, query: query, socket: socket)
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        request.timeoutInterval = 30
        request.setValue(endpoint.origin, forHTTPHeaderField: "Origin")
        if let token {
            guard HostAdminAuthStore.valid(token) else { throw WorkspaceError.denied }
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }
        return request
    }

    func authorized(
        _ path: String, method: String = "GET", query: [URLQueryItem] = [],
        socket: Bool = false
    ) async throws -> URLRequest {
        try Task.checkCancellation()
        let token = try await auth.token(for: host)
        return try request(path, method: method, query: query, socket: socket, token: token)
    }

    func response(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            try Task.checkCancellation()
            let (data, response) = try await network.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw WorkspaceError.response }
            return (data, http)
        } catch { throw Self.transportError(error) }
    }

    static func decode(_ data: Data, status: Int) throws -> JSONValue {
        let envelope = try? JSONDecoder().decode(JSONValue.self, from: data)
        if (200...299).contains(status), envelope?["ok"]?.boolValue == true, let value = envelope?["result"] {
            return value
        }
        throw failure(envelope?["error"], status: status)
    }

    static func failure(_ fault: JSONValue?, status: Int) -> WorkspaceError {
        let fallback: String =
            switch status {
            case 401: "auth_required"
            case 403: "permission_denied"
            case 404: "not_found"
            case 422: "invalid_args"
            case 429: "rate_limited"
            case 200...299: "invalid_response"
            default: "http_error"
            }
        let code = fault?["code"]?.stringValue ?? fallback
        // Never include raw response bodies, request URLs or provider diagnostics.
        let fallbackMessage: String =
            switch code {
            case "auth_required", "admin_required", "web_login_grant_invalid": WorkspaceError.denied.message
            case "invalid_response": WorkspaceError.response.message
            case "invalid_args": WorkspaceError.invalid.message
            case "permission_denied": "Permission denied."
            case "rate_limited": "Too many requests. Try again later."
            default:
                (200...299).contains(status)
                    ? "Request rejected." : HTTPURLResponse.localizedString(forStatusCode: status)
            }
        // Only the structured business error is suitable for callers. Never
        // surface raw HTML, plain-text rejection bodies or credential diagnostics.
        let supplied = fault?["message"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let sensitive = [
            "authorization:", "bearer ", "cookie", "token", "password", "api_key", "secret", "/", "\\", "\n", "\r",
        ]
        .contains { supplied.localizedCaseInsensitiveContains($0) }
        let safe =
            (400...499).contains(status) && fault?["code"]?.stringValue != nil
            && !supplied.isEmpty && !sensitive && supplied.utf8.count <= 1024
        return WorkspaceError(
            status: status, code: code, message: safe ? supplied : fallbackMessage,
            details: fault?["details"])
    }

    @discardableResult
    public func perform(
        _ path: String, method: String = "GET", body: JSONValue? = nil,
        query: [URLQueryItem] = []
    ) async throws -> JSONValue {
        var req = try await authorized(path, method: method, query: query)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = try JSONEncoder().encode(body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, http) = try await response(req)
        return try Self.decode(data, status: http.statusCode)
    }

    public func socket(_ path: String, query: [URLQueryItem] = []) async throws -> URLSessionWebSocketTask {
        let generation = await auth.revision(hostID)
        let req = try await authorized(path, query: query, socket: true)
        try Task.checkCancellation()
        let socket = network.webSocketTask(with: req)
        let observer = try await auth.observe(hostID, revision: generation) { [weak socket] in
            socket?.cancel(with: .goingAway, reason: nil)
        }
        socket.delegate = WorkspaceTransportPolicy { [auth, hostID] in
            Task { await auth.unobserve(hostID, id: observer) }
        }
        return socket
    }

    private func inspect(_ token: String?) async throws -> WorkspaceSession {
        let req = try request("/api/v1/web_access/session", token: token)
        let (data, http) = try await response(req)
        let result = try Self.decode(data, status: http.statusCode)
        guard let session = result["web_access_session"],
            session["is_admin"]?.boolValue != nil, session["current_browser_signed_in"]?.boolValue != nil,
            session["principal_kind"]?.stringValue != nil
        else { throw WorkspaceError.response }
        return WorkspaceSession(json: result)
    }

    public func session() async throws -> WorkspaceSession {
        let saved = try await auth.token(for: host)
        let state = try await inspect(saved)
        if saved != nil && !state.authenticated && state.principalKind == "anonymous" {
            try await auth.invalidate(saved, for: host)
        }
        return state
    }

    private func verify(_ token: String, revision: UUID) async throws -> WorkspaceSession {
        guard HostAdminAuthStore.valid(token) else { throw WorkspaceError.denied }
        let state = try await inspect(token)
        guard state.authenticated, state.principalKind == "token" else { throw WorkspaceError.denied }
        guard state.isAdmin else {
            throw WorkspaceError(status: 403, code: "admin_required", message: "Administrator access required.")
        }
        try Task.checkCancellation()
        try await auth.save(token: token, for: host, ifCurrent: revision)
        return state
    }

    @discardableResult
    public func login(token: String) async throws -> WorkspaceSession {
        try await verify(token.trimmingCharacters(in: .whitespacesAndNewlines), revision: auth.revision(hostID))
    }

    private func cookieToken(_ raw: String) throws -> String {
        guard let endpoint, !raw.contains("\r"), !raw.contains("\n") else { throw WorkspaceError.invalid }
        let cookie = raw.hasPrefix("Cookie:") ? String(raw.dropFirst(7)) : raw
        let pairs = cookie.split(separator: ";").compactMap { piece -> String? in
            let pair = piece.trimmingCharacters(in: .whitespaces).split(
                separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard pair.count == 2, pair[0] == endpoint.cookieName else { return nil }
            return String(pair[1]).removingPercentEncoding
        }
        guard pairs.count == 1, let value = pairs.first, HostAdminAuthStore.valid(value) else {
            throw WorkspaceError.denied
        }
        return value
    }

    @discardableResult
    public func login(cookie: String) async throws -> WorkspaceSession {
        try await login(token: cookieToken(cookie))
    }

    @discardableResult
    public func exchange(url: URL) async throws -> WorkspaceSession {
        let expected = try self.url("/api/v1/web_access/exchange")
        guard host.isSameOrigin(as: url), url.user == nil, url.password == nil, url.fragment == nil,
            url.path == expected.path, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
            items.count == 1, items[0].name == "code", let code = items[0].value
        else { throw WorkspaceError.invalid }
        return try await exchange(code: code)
    }

    @discardableResult
    public func exchange(code: String) async throws -> WorkspaceSession {
        guard HostAdminAuthStore.valid(code) else { throw WorkspaceError.invalid }
        let revision = await auth.revision(hostID)
        let req = try request(
            "/api/v1/web_access/exchange", query: [URLQueryItem(name: "code", value: code)], token: nil)
        let (data, http) = try await response(req)
        guard http.statusCode == 303, let cookie = http.value(forHTTPHeaderField: "Set-Cookie") else {
            _ = try Self.decode(data, status: http.statusCode)
            throw WorkspaceError.response
        }
        return try await verify(cookieToken(cookie), revision: revision)
    }

    public func logout() async throws {
        let revision = await auth.revision(hostID)
        let req = try? await authorized("/api/v1/web_access/logout", method: "POST")
        try await auth.invalidate(hostID: hostID, revision: revision)
        // Local access is already revoked. Let the host close its LAN routes
        // without keeping the old account on screen while waiting for a reply.
        if let req { network.dataTask(with: req).resume() }
    }
}

extension NativeWorkspaceClient {
    static func groupPath(_ groupID: String) -> String { "/api/v1/groups/" + segment(groupID) }

    public func groups() async throws -> [WorkspaceGroup] {
        let result = try await perform("/api/v1/groups")
        guard let groups = result["groups"]?.arrayValue else { throw WorkspaceError.response }
        return groups.compactMap(WorkspaceGroup.init(json:))
    }

    public func group(groupID: String) async throws -> JSONValue {
        try await perform(Self.groupPath(groupID))
    }

    public func history(groupID: String, before: String? = nil, limit: Int = 50) async throws -> WorkspaceMessagePage {
        var query = [
            URLQueryItem(name: "kind", value: "chat"),
            URLQueryItem(name: "limit", value: String(max(1, min(200, limit)))),
        ]
        var path = Self.groupPath(groupID) + "/ledger/tail"
        if let before, !before.isEmpty {
            query.append(URLQueryItem(name: "before", value: before))
            path = Self.groupPath(groupID) + "/ledger/search"
        }
        let result = try await perform(path, query: query)
        guard result["events"]?.arrayValue != nil else { throw WorkspaceError.response }
        return WorkspaceMessagePage(json: result)
    }

    @discardableResult
    public func send(
        groupID: String, text: String, to: [String], clientID: String,
        replyTo: String? = nil, files: [WorkspaceUpload] = [],
        messageMode: String = "send"
    ) async throws -> JSONValue {
        guard !clientID.isEmpty, replyTo?.isEmpty != true,
            !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw WorkspaceError.invalid }
        let path = Self.groupPath(groupID) + (replyTo == nil ? "/send" : "/reply")
        var fields = ["by": "user", "text": text, "client_id": clientID, "message_mode": messageMode]
        if let replyTo { fields["reply_to"] = replyTo }
        if !files.isEmpty {
            fields["to_json"] = String(decoding: try JSONEncoder().encode(to), as: UTF8.self)
            return try await upload(path + "_upload", fields: fields, files: files)
        }
        var body = fields.mapValues(JSONValue.string)
        body["to"] = .array(to.map(JSONValue.string))
        return try await perform(path, method: "POST", body: .object(body))
    }
}
