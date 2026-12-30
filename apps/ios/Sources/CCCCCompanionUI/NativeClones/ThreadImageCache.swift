#if os(iOS)
import Foundation
import ImageIO
import UIKit

/// One serial decoder for the clone strip, attachments and pending photos.
/// Only thumbnails are retained. The authenticated download URL contains
/// the host and login revision in its cache key; never use a bare blob ID.
actor ThreadImageCache {
    static let shared = ThreadImageCache()
    private let images = NSCache<NSString, UIImage>()

    private init() {
        images.countLimit = 96
        images.totalCostLimit = 24 * 1024 * 1024
    }

    func clear() { images.removeAllObjects() }

    func read(_ url: URL, pixels: Int) -> UIImage? {
        guard url.isFileURL else { return nil }
        return decode(key: "file:\(url.path)", pixels: pixels) {
            CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        }
    }

    func preview(_ photo: ThreadPhoto) -> UIImage? {
        decode(key: "draft:\(photo.id)", pixels: 150) {
            CGImageSourceCreateWithData(photo.upload.data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        }
    }

    private func decode(key: String, pixels: Int, makeSource: () -> CGImageSource?) -> UIImage? {
        guard pixels > 0, !Task.isCancelled else { return nil }
        let cacheKey = "\(pixels):\(key)" as NSString
        let cacheable = pixels <= 512
        if cacheable, let cached = images.object(forKey: cacheKey) { return cached }
        return autoreleasepool {
            guard let source = makeSource(), let cg = ThreadPhoto.thumbnail(source, pixels: pixels),
                  !Task.isCancelled else { return nil }
            let image = UIImage(cgImage: cg)
            if cacheable {
                images.setObject(image, forKey: cacheKey, cost: cg.bytesPerRow * cg.height)
            }
            return image
        }
    }
}
#endif
