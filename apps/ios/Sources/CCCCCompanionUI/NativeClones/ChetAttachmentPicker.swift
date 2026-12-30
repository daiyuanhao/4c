#if os(iOS)
import CCCCCompanionCore
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

func chetString(_ key: String) -> String {
    NativeWorkspaceStrings.t("chet." + key)
}

/// The selection is local until Send. Strip metadata and constrain decoded
/// image size, including HEIF images with a non-upright source orientation.
struct ThreadPhoto: Identifiable, Sendable {
    let id: UUID
    let upload: WorkspaceUpload

    nonisolated static func prepare(_ data: Data) async throws -> ThreadPhoto {
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = thumbnail(source, pixels: 3072) else { throw ChetProblem.invalid }
        let encoded = NSMutableData()
        guard let writer = CGImageDestinationCreateWithData(encoded, UTType.jpeg.identifier as CFString, 1, nil)
        else { throw ChetProblem.invalid }
        CGImageDestinationAddImage(writer, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        guard CGImageDestinationFinalize(writer) else { throw ChetProblem.invalid }
        let id = UUID()
        return ThreadPhoto(id: id, upload: WorkspaceUpload(filename: "photo-\(id.uuidString.lowercased()).jpg",
                                                           mimeType: "image/jpeg", data: encoded as Data))
    }

    nonisolated static func thumbnail(_ source: CGImageSource, pixels: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceShouldCacheImmediately: true
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    nonisolated static func read(_ url: URL, pixels: Int) async -> UIImage? {
        guard url.isFileURL, let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = thumbnail(source, pixels: pixels) else { return nil }
        return UIImage(cgImage: image)
    }

    nonisolated func preview() async -> UIImage? {
        guard let source = CGImageSourceCreateWithData(upload.data as CFData, nil),
              let image = Self.thumbnail(source, pixels: 150) else { return nil }
        return UIImage(cgImage: image)
    }
}

@MainActor @Observable
final class ThreadDraft {
    let text = ComposerDraft()
    var outbox = ChetOutbox()
    var photos: [ThreadPhoto] = []
    var preparing = false
    var photoError = false
    var pending: [UUID: [ThreadPhoto]] = [:]
    var uploaded: [UUID: ThreadAttachment] = [:]
    var hasContent: Bool { text.canSend || !photos.isEmpty || !outbox.items.isEmpty || preparing }

    func forget(_ id: UUID) {
        for photo in pending.removeValue(forKey: id) ?? [] { uploaded.removeValue(forKey: photo.id) }
    }
}

/// Scoped to this sheet or directory. No drafts are persisted across logins.
@MainActor final class ThreadDrafts {
    private var entries: [NativeThread: ThreadDraft] = [:]
    func draft(for key: NativeThread) -> ThreadDraft {
        if let existing = entries[key] { return existing }
        let entry = ThreadDraft()
        entries[key] = entry
        return entry
    }
    func containsDraft(_ key: NativeThread) -> Bool { entries[key]?.hasContent ?? false }
    func remove(_ key: NativeThread) { entries.removeValue(forKey: key) }
}

struct ChetAttachmentPicker: View {
    let draft: ThreadDraft
    @State private var selection: [PhotosPickerItem] = []

    var body: some View {
        let preparing = draft.preparing
        PhotosPicker(selection: $selection, maxSelectionCount: max(1, 10 - draft.photos.count),
                     selectionBehavior: .ordered, matching: .images) {
            Group {
                if preparing { ProgressView() }
                else { Image(systemName: "photo.on.rectangle").font(.body.weight(.medium)) }
            }.frame(width: 40, height: 44)
        }
        .accessibilityLabel(chetString("image"))
        .accessibilityIdentifier("chet.attach")
        .disabled(draft.preparing || draft.photos.count >= 10)
        .task(id: selection) {
            guard !selection.isEmpty else { return }
            draft.preparing = true
            draft.photoError = false
            defer { draft.preparing = false }
            for item in selection.prefix(10 - draft.photos.count) {
                do {
                    guard let data = try await item.loadTransferable(type: Data.self) else { throw ChetProblem.invalid }
                    let image = try await ThreadPhoto.prepare(data)
                    try Task.checkCancellation()
                    draft.photos.append(image)
                } catch {
                    if Task.isCancelled { return }
                    draft.photoError = true
                }
            }
            selection = []
        }
    }
}

struct ThreadPhotoStrip: View {
    let photos: [ThreadPhoto]
    var remove: ((UUID) -> Void)?

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(photos) { photo in
                    PhotoTile(photo: photo)
                        .overlay(alignment: .topTrailing) {
                            if let remove {
                                Button { remove(photo.id) } label: {
                                    Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.8)).padding(8)
                                }.accessibilityLabel(chetString("removeImage"))
                            }
                        }
                }
            }
        }.scrollIndicators(.hidden)
    }

    private struct PhotoTile: View {
        let photo: ThreadPhoto
        @State private var image: UIImage?
        var body: some View {
            Group {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
                else { ProgressView() }
            }
            .frame(width: 76, height: 76)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .task(id: photo.id) { image = await photo.preview() }
        }
    }
}

struct ThreadImage: View {
    let client: ChetClient
    let thread: NativeThread
    let file: ThreadAttachment
    @State private var preview: UIImage?
    @State private var fullImage: UIImage?
    @State private var opening = false
    @State private var failed = false

    var body: some View {
        Button { opening = true } label: {
            Group {
                if let preview { Image(uiImage: preview).resizable().scaledToFit() }
                else if failed { Label(L10n.t("chet.retry"), systemImage: "arrow.clockwise") }
                else { ProgressView().frame(width: 94, height: 90) }
            }
            .frame(maxWidth: 215, maxHeight: 200)
            .clipShape(RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(file.title)
        .task(id: file.id) { preview = await fetch(500) }
        .fullScreenCover(isPresented: $opening, onDismiss: { fullImage = nil }) {
            ZStack(alignment: .topTrailing) {
                Color.black.ignoresSafeArea()
                Group {
                    if let visible = fullImage ?? preview {
                        Image(uiImage: visible).resizable().scaledToFit()
                    } else if failed { Text(chetString("imageFailed")).foregroundStyle(.white) }
                    else { ProgressView().tint(.white) }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
                Button { opening = false } label: {
                    Image(systemName: "xmark").foregroundStyle(.white).frame(width: 44, height: 44)
                        .background(.black.opacity(0.65), in: Circle())
                }.padding().accessibilityLabel(L10n.t("chet.close"))
            }.task { fullImage = await fetch(3072) }
        }
    }

    private func fetch(_ pixels: Int) async -> UIImage? {
        guard client.hostID == thread.hostID else { return nil }
        do {
            let url = try await client.workspace.download(thread.attachmentRoot + "/" + file.id)
            let image = await ThreadPhoto.read(url, pixels: pixels)
            try Task.checkCancellation()
            failed = image == nil
            return image
        } catch {
            if !Task.isCancelled { failed = true }
            return nil
        }
    }
}
#endif
