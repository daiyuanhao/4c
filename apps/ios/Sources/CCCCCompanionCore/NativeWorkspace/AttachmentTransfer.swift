import CryptoKit
import Foundation

enum AttachmentTransfer {
    static let limit = 100 * 1024 * 1024
    static let tooLarge = WorkspaceError(
        status: 413, code: "attachment_too_large", message: "Attachment exceeds 100 MB.")

    static func directory(_ id: String) -> URL {
        URL.cachesDirectory.appendingPathComponent("NativeAttachments", isDirectory: true)
            .appendingPathComponent(HostAdminAuthStore.digest(id), isDirectory: true)
    }

    static func removeCache(hostID: String) {
        try? FileManager.default.removeItem(at: directory(hostID))
    }

    static func multipart(path: String, fields: [String: String], files: [WorkspaceUpload], boundary: String) throws
        -> URL
    {
        guard !files.isEmpty else { throw WorkspaceError.invalid }
        if path.hasSuffix("/chet/attachments") && (files.count != 1 || !fields.isEmpty) {
            throw WorkspaceError.invalid
        }
        let temp = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        var complete = false
        defer { if !complete { try? FileManager.default.removeItem(at: temp) } }
        var options: Data.WritingOptions = [.withoutOverwriting]
        #if os(iOS)
            options.insert(.completeFileProtection)
        #endif
        try Data().write(to: temp, options: options)
        let handle = try FileHandle(forWritingTo: temp)
        defer { try? handle.close() }
        func line(_ value: String) throws { try handle.write(contentsOf: Data((value + "\r\n").utf8)) }
        for (key, value) in fields.sorted(by: { $0.key < $1.key }) {
            guard !key.isEmpty,
                key.utf8.allSatisfy({
                    (48...57).contains($0) || (65...90).contains($0)
                        || (97...122).contains($0) || $0 == 95
                })
            else { throw WorkspaceError.invalid }
            try line("--" + boundary)
            try line("Content-Disposition: form-data; name=\"\(key)\"")
            try line("")
            try line(value)
        }
        var size = 0
        for file in files {
            try Task.checkCancellation()
            guard file.data.count <= limit - size else { throw tooLarge }
            size += file.data.count
            let name = file.filename.replacingOccurrences(of: "\"", with: "_")
                .replacingOccurrences(of: "\\", with: "_").replacingOccurrences(of: "/", with: "_")
            guard !name.isEmpty, name.utf8.count <= 255, name != ".", name != "..",
                name.rangeOfCharacter(from: .controlCharacters) == nil,
                file.mimeType.utf8.allSatisfy({ (32...126).contains($0) })
            else { throw WorkspaceError.invalid }
            try line("--" + boundary)
            try line("Content-Disposition: form-data; name=\"file\"; filename=\"\(name)\"")
            try line("Content-Type: " + (file.mimeType.isEmpty ? "application/octet-stream" : file.mimeType))
            try line("")
            try handle.write(contentsOf: file.data)
            try line("")
        }
        try line("--" + boundary + "--")
        try handle.synchronize()
        complete = true
        return temp
    }

    static func verify(_ source: URL, digest: String) throws {
        let file = try FileHandle(forReadingFrom: source)
        defer { try? file.close() }
        var hash = SHA256()
        var size = 0
        while let data = try file.read(upToCount: 256 * 1024), !data.isEmpty {
            try Task.checkCancellation()
            size += data.count
            guard size <= limit else { throw tooLarge }
            hash.update(data: data)
        }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == digest else {
            throw WorkspaceError(code: "attachment_corrupt", message: "The downloaded file is incomplete.")
        }
    }
}

extension NativeWorkspaceClient {
    @discardableResult
    public func upload(_ path: String, fields: [String: String] = [:], files: [WorkspaceUpload]) async throws
        -> JSONValue
    {
        var req = try await authorized(path, method: "POST")
        let boundary = "Native-" + UUID().uuidString
        req.setValue("multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 120
        let file = try AttachmentTransfer.multipart(path: path, fields: fields, files: files, boundary: boundary)
        defer { try? FileManager.default.removeItem(at: file) }
        do {
            let (data, res) = try await network.upload(for: req, fromFile: file)
            guard let http = res as? HTTPURLResponse else { throw WorkspaceError.response }
            return try Self.decode(data, status: http.statusCode)
        } catch { throw Self.transportError(error) }
    }

    /// A host can be mounted under a path prefix. Only its own actor endpoint
    /// and verified attachment routes are valid sources for avatar images.
    func avatarRoute(_ url: URL) throws -> String {
        guard let endpoint, host.isSameOrigin(as: url), url.user == nil, url.password == nil,
            url.fragment == nil, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let base = URLComponents(url: endpoint.base, resolvingAgainstBaseURL: false),
            parts.percentEncodedPath.hasPrefix(base.percentEncodedPath + "/api/v1/groups/")
        else { throw WorkspaceError.invalid }
        let path = String(parts.percentEncodedPath.dropFirst(base.percentEncodedPath.count))
        let route = path + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
        _ = try self.url(route)
        let segments = path.split(separator: "/")
        guard (segments.count == 7 && segments[4] == "actors" && segments[6] == "avatar")
                || (segments.count == 6 && segments[4] == "blobs")
        else { throw WorkspaceError.invalid }
        return route
    }

    public func avatarData(from url: URL) async throws -> Data {
        let path = try avatarRoute(url)
        let maximum = 2 * 1024 * 1024
        let revision = await auth.revision(hostID)
        let file: URL
        let temporary = url.lastPathComponent == "avatar"
        if temporary {
            var req = try await authorized(path)
            req.timeoutInterval = 15
            let (location, response) = try await network.download(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                try? FileManager.default.removeItem(at: location)
                throw WorkspaceError.response
            }
            file = location
        } else {
            file = try await download(path)
        }
        defer { if temporary { try? FileManager.default.removeItem(at: file) } }
        try Task.checkCancellation()
        guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
            (1...maximum).contains(size), await auth.revision(hostID) == revision
        else { throw WorkspaceError.response }
        return try Data(contentsOf: file, options: .mappedIfSafe)
    }

    public func download(_ path: String) async throws -> URL {
        let route = path.hasPrefix("/groups/") ? "/api/v1" + path : path
        let revision = await auth.revision(hostID)
        var req = try await authorized(route)
        req.timeoutInterval = 120
        guard let url = req.url, let endpoint else { throw WorkspaceError.invalid }
        let digest = url.lastPathComponent
        guard digest.utf8.count == 64, digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
            ["blobs", "attachments"].contains(url.deletingLastPathComponent().lastPathComponent)
        else {
            throw WorkspaceError.invalid
        }
        let filename = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: {
            $0.name == "filename"
        })?.value
        let ext = ((filename ?? "") as NSString).pathExtension.lowercased()
        let safe =
            !ext.isEmpty && ext.utf8.count <= 12
            && ext.utf8.allSatisfy { (48...57).contains($0) || (97...122).contains($0) }
        let key = HostAdminAuthStore.digest(
            [endpoint.base.absoluteString, host.deviceId, revision.uuidString, url.path].joined(separator: "\n"))
        let folder = AttachmentTransfer.directory(hostID)
        let file = folder.appendingPathComponent(key + (safe ? "." + ext : ""))
        if FileManager.default.fileExists(atPath: file.path), await auth.revision(hostID) == revision { return file }
        do {
            let (temp, res) = try await network.download(for: req)
            defer { try? FileManager.default.removeItem(at: temp) }
            guard let http = res as? HTTPURLResponse else { throw WorkspaceError.response }
            guard http.statusCode == 200 else {
                let input = try FileHandle(forReadingFrom: temp)
                defer { try? input.close() }
                _ = try Self.decode(try input.read(upToCount: 65536) ?? Data(), status: http.statusCode)
                throw WorkspaceError.response
            }
            try AttachmentTransfer.verify(temp, digest: digest)
            try Task.checkCancellation()
            return try await auth.commitDownload(from: temp, to: file, hostID: hostID, revision: revision)
        } catch { throw Self.transportError(error) }
    }
}

extension HostAdminAuthStore {
    fileprivate func commitDownload(from temp: URL, to file: URL, hostID: String, revision: UUID) throws -> URL {
        guard self.revision(hostID) == revision else { throw CancellationError() }
        let fm = FileManager.default
        let folder = AttachmentTransfer.directory(hostID)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        if fm.fileExists(atPath: file.path) { return file }
        #if os(iOS)
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: temp.path)
        #endif
        try fm.moveItem(at: temp, to: file)
        return file
    }
}
