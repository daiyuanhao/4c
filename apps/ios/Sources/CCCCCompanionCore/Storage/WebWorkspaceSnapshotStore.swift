import CryptoKit
import Foundation

/// 每台主机上次离开时的网页画面，按深浅色各存一张，供下次打开时先铺上。
///
/// 画面里有聊天内容，只放在本机缓存目录：不进备份，手机锁定时不可读，移除主机时一并删除。
public struct WebWorkspaceSnapshotStore: Sendable {
    public let directoryURL: URL

    public init(directoryURL: URL? = nil) {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        self.directoryURL = directoryURL ?? caches.appendingPathComponent("WebSnapshots", isDirectory: true)
    }

    /// 文件名用主机 ID 的摘要，任何字符都不会跳出目录，不同主机也不会重名。
    public func fileURL(hostId: String, scheme: SolarColorScheme) -> URL {
        let digest = SHA256.hash(data: Data(hostId.utf8)).map { String(format: "%02x", $0) }.joined()
        return directoryURL.appendingPathComponent("\(digest)_\(scheme.rawValue).jpg")
    }

    public func load(hostId: String, scheme: SolarColorScheme) -> Data? {
        try? Data(contentsOf: fileURL(hostId: hostId, scheme: scheme))
    }

    public func save(_ data: Data, hostId: String, scheme: SolarColorScheme) throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtection)
        #endif
        try data.write(to: fileURL(hostId: hostId, scheme: scheme), options: options)
    }

    public func remove(hostId: String) {
        for scheme in [SolarColorScheme.light, .dark] {
            try? FileManager.default.removeItem(at: fileURL(hostId: hostId, scheme: scheme))
        }
    }
}
