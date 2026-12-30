#if os(iOS)
import CCCCCompanionCore
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

enum ChatDraftFiles {
    static let root = URL.applicationSupportDirectory.appending(path: "NativeChatAttachments", directoryHint: .isDirectory)

    static func stage(_ data: Data, name: String, mime: String, budget: Int) throws -> DraftAttachment {
        guard data.count <= budget, !data.isEmpty else { throw CocoaError(.fileWriteOutOfSpace) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let id = UUID()
        let url = root.appending(path: id.uuidString)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        return DraftAttachment(id: id, url: url, name: name, mime: mime, bytes: data.count)
    }

    static func localFile(_ url: URL, budget: Int) throws -> DraftAttachment {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let attrs = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .contentTypeKey])
        guard attrs.isRegularFile == true, (attrs.fileSize ?? 0) <= budget else { throw CocoaError(.fileWriteOutOfSpace) }
        return try stage(Data(contentsOf: url, options: .mappedIfSafe), name: url.lastPathComponent,
                         mime: attrs.contentType?.preferredMIMEType ?? "application/octet-stream", budget: budget)
    }

    static func uploads(_ files: [DraftAttachment]) async throws -> [WorkspaceUpload] {
        var budget = DraftAttachment.limit
        return try files.map { file in
            guard file.url == root.appending(path: file.id.uuidString), file.bytes <= budget else {
                throw CocoaError(.fileReadUnknown)
            }
            let data = try Data(contentsOf: file.url, options: .mappedIfSafe)
            guard data.count == file.bytes else { throw CocoaError(.fileReadCorruptFile) }
            budget -= data.count
            return WorkspaceUpload(filename: file.name, mimeType: file.mime, data: data)
        }
    }

    static func remove(_ files: [DraftAttachment]) {
        for file in files where file.url == root.appending(path: file.id.uuidString) {
            try? FileManager.default.removeItem(at: file.url)
        }
    }
}

struct NativeAttachmentSheet: ViewModifier {
    @Binding var gallery: Bool
    @Binding var camera: Bool
    @Binding var importing: Bool
    @Binding var busy: Bool
    let budget: Int
    let add: (DraftAttachment) -> Void
    let failure: (String) -> Void
    @State private var picks: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: $gallery, selection: $picks, maxSelectionCount: 12, matching: .images)
            .onChange(of: picks) { _, next in
                guard !next.isEmpty else { return }
                picks = []
                importItems(next) { item, remaining in
                    guard let data = try await item.loadTransferable(type: Data.self) else {
                        throw CocoaError(.fileReadUnknown)
                    }
                    let type = item.supportedContentTypes.first(where: { $0.conforms(to: .image) }) ?? .jpeg
                    return try ChatDraftFiles.stage(data, name: "Photo-\(UUID().uuidString.prefix(8)).\(type.preferredFilenameExtension ?? "jpg")",
                                                    mime: type.preferredMIMEType ?? "image/jpeg", budget: remaining)
                }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
                guard case let .success(urls) = result else { return }
                importItems(urls) { url, remaining in
                    try ChatDraftFiles.localFile(url, budget: remaining)
                }
            }
            .fullScreenCover(isPresented: $camera) {
                ChatCamera { image in
                    camera = false
                    if let image {
                        importItems([image]) { photo, remaining in
                            guard let bytes = photo.jpegData(compressionQuality: 0.9) else {
                                throw CocoaError(.fileReadUnknown)
                            }
                            return try ChatDraftFiles.stage(bytes, name: "Camera-\(UUID().uuidString.prefix(8)).jpg",
                                                            mime: "image/jpeg", budget: remaining)
                        }
                    }
                }.ignoresSafeArea()
            }
    }

    private func importItems<T: Sendable>(_ values: [T],
        load: @escaping @Sendable (T, Int) async throws -> DraftAttachment) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            var remaining = budget
            do {
                for item in values {
                    let file = try await load(item, remaining)
                    remaining -= file.bytes
                    add(file)
                }
            } catch {
                failure(chatText((error as? CocoaError)?.code == .fileWriteOutOfSpace ? "chat.sizeLimit" : "chat.failed"))
            }
        }
    }
}

private struct ChatCamera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(finish) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let finish: (UIImage?) -> Void
        init(_ finish: @escaping (UIImage?) -> Void) { self.finish = finish }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finish(info[.originalImage] as? UIImage)
        }
    }
}

struct NativeFilePreview: UIViewControllerRepresentable {
    let url: URL
    func makeCoordinator() -> Coordinator { Coordinator(url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}
    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(_ url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
            url as NSURL
        }
    }
}
#endif
