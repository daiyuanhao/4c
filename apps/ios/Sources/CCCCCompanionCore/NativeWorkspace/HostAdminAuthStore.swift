import CryptoKit
import Foundation

/// Separate Keychain service, private to the application. Device credentials
/// and push extensions must not gain access to an administrator's login.
public actor HostAdminAuthStore {
    public static let shared = HostAdminAuthStore(
        secretStore: KeychainSecretStore(service: "ai.dweb.4c.workspace.admin.v1", accessGroup: nil)
    )
    private let secrets: any SecretStore
    private var blocked: Set<String> = []
    private var revisions: [String: UUID] = [:]
    private var listeners: [String: [UUID: @Sendable () -> Void]] = [:]

    public init(secretStore: any SecretStore) { secrets = secretStore }

    private struct Login: Codable {
        let endpoint: String
        let deviceID: String
        let publicKey: String
        let value: String
    }

    static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func account(_ id: String) -> String { "admin." + Self.digest(id) }

    // A failed Keychain deletion must not revive a login after an app relaunch.
    // This flag has no credential material. In-memory fixtures stay entirely local.
    private func block(_ id: String, _ value: Bool) {
        if value { blocked.insert(id) } else { blocked.remove(id) }
        guard secrets is KeychainSecretStore else { return }
        let key = account(id) + ".pendingRemoval"
        if value {
            UserDefaults.standard.set(true, forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    func observe(_ hostID: String, revision expected: UUID, onChange: @escaping @Sendable () -> Void) throws -> UUID {
        guard revision(hostID) == expected else { throw CancellationError() }
        let id = UUID()
        listeners[hostID, default: [:]][id] = onChange
        return id
    }

    func unobserve(_ hostID: String, id: UUID) { listeners[hostID]?[id] = nil }

    private func changed(_ hostID: String) {
        revisions[hostID] = UUID()
        let handlers = listeners.removeValue(forKey: hostID) ?? [:]
        for cancel in handlers.values { cancel() }
        AttachmentTransfer.removeCache(hostID: hostID)
    }

    static func valid(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 8192 && value.utf8.allSatisfy { (33...126).contains($0) }
    }

    public func hasCredential(for host: HostRecord) throws -> Bool { try token(for: host) != nil }

    func token(for host: HostRecord) throws -> String? {
        guard let endpoint = ChetEndpoint(host: host), !blocked.contains(host.hostId) else { return nil }
        if secrets is KeychainSecretStore
            && UserDefaults.standard.bool(forKey: account(host.hostId) + ".pendingRemoval")
        {
            try clear(hostID: host.hostId)
            return nil
        }
        guard let data = try secrets.readSecretThrowing(account: account(host.hostId)) else { return nil }
        let login = try JSONDecoder().decode(Login.self, from: data)
        guard login.endpoint == endpoint.base.absoluteString, login.deviceID == host.deviceId,
            login.publicKey == host.hostPublicKey, Self.valid(login.value)
        else { return nil }
        return login.value
    }

    func revision(_ id: String) -> UUID {
        if let existing = revisions[id] { return existing }
        let fresh = UUID()
        revisions[id] = fresh
        return fresh
    }

    func save(token: String, for host: HostRecord, ifCurrent: UUID? = nil) throws {
        guard let endpoint = ChetEndpoint(host: host), !host.hostId.isEmpty, Self.valid(token) else {
            throw WorkspaceError.invalid
        }
        if let ifCurrent, revision(host.hostId) != ifCurrent { throw CancellationError() }
        let record = Login(
            endpoint: endpoint.base.absoluteString, deviceID: host.deviceId,
            publicKey: host.hostPublicKey, value: token)
        try secrets.writeSecret(JSONEncoder().encode(record), account: account(host.hostId))
        block(host.hostId, false)
        changed(host.hostId)
    }

    @discardableResult public func remove(hostID: String) -> Bool {
        do {
            try clear(hostID: hostID)
            return true
        } catch { return false }
    }

    func invalidate(_ token: String?, for host: HostRecord) throws {
        guard let token, try self.token(for: host) == token else { return }
        try clear(hostID: host.hostId)
    }

    func invalidate(hostID: String, revision expected: UUID) throws {
        guard revision(hostID) == expected else { return }
        try clear(hostID: hostID)
    }

    public func clear(hostID: String) throws {
        changed(hostID)
        block(hostID, true)
        try secrets.deleteSecretThrowing(account: account(hostID))
        block(hostID, false)
    }
}
