import Foundation

/// 本地非敏感 UI 偏好与草稿持久化存储（隔离于 Keychain 凭据）：
/// - 按条目/按群未发送草稿（`reply_drafts.json`）；
/// - 按群上次选中的收件人（`chat_recipients.json`）；
/// - 用户自定义主机别名（`host_aliases.json`，合并 Rust 核心主机快照时优先保留）；
/// - 各主机工作台最近一次的归档分组（`archived_groups.json`）。
public struct CompanionPreferencesStore: Sendable {
    private let baseDirectoryURL: URL?

    public init(directoryURL: URL? = nil) {
        self.baseDirectoryURL = directoryURL
    }

    private var resolvedDirectory: URL {
        baseDirectoryURL ?? CompanionAppGroup.sharedDirectoryURL()
    }

    private var draftsFileURL: URL {
        resolvedDirectory.appendingPathComponent("reply_drafts.json")
    }

    private var recipientsFileURL: URL {
        resolvedDirectory.appendingPathComponent("chat_recipients.json")
    }

    private var hostAliasesFileURL: URL {
        resolvedDirectory.appendingPathComponent("host_aliases.json")
    }

    private var archivedGroupsFileURL: URL {
        resolvedDirectory.appendingPathComponent("archived_groups.json")
    }

    // Only the latest dismissed error identifier per member, never the error text.
    func loadDismissedErrors() -> [String: [String: String]] {
        loadDictionary(from: resolvedDirectory.appendingPathComponent("dismissed_errors.json"))
    }

    func saveDismissedErrors(_ errors: [String: [String: String]]) {
        saveDictionary(errors, to: resolvedDirectory.appendingPathComponent("dismissed_errors.json"))
    }

    public func loadDrafts() -> [String: String] {
        loadDictionary(from: draftsFileURL)
    }

    public func saveDrafts(_ drafts: [String: String]) {
        saveDictionary(drafts, to: draftsFileURL)
    }

    public func loadLastRecipients() -> [String: String] {
        loadDictionary(from: recipientsFileURL)
    }

    public func saveLastRecipients(_ recipients: [String: String]) {
        saveDictionary(recipients, to: recipientsFileURL)
    }

    public func loadHostAliases() -> [String: String] {
        loadDictionary(from: hostAliasesFileURL)
    }

    public func saveHostAliases(_ aliases: [String: String]) {
        saveDictionary(aliases, to: hostAliasesFileURL)
    }

    public func loadArchivedGroups() -> [String: Set<String>] {
        loadDictionary(from: archivedGroupsFileURL)
    }

    public func saveArchivedGroups(_ groups: [String: Set<String>]) {
        saveDictionary(groups, to: archivedGroupsFileURL)
    }

    private func loadDictionary<Value: Decodable>(from url: URL) -> [String: Value] {
        guard let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode([String: Value].self, from: data)
        else { return [:] }
        return decoded
    }

    private func saveDictionary<Value: Encodable>(_ value: [String: Value], to url: URL) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try? data.write(to: url, options: [.atomic])
    }
}
