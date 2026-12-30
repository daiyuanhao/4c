#if os(iOS)
import CCCCCompanionCore
import ImageIO
import SwiftUI

/// The coat is rendered once with Bloub Core. Small icons share thumbnails,
/// and only a large, visible face animates. No web view or microphone here.
struct ChetFace: View {
    enum Pose { case still, idle, listening, speaking, muted }

    let size: CGFloat
    let pose: Pose
    let level: Double
    @AppStorage private var coat: ChetCoat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var blinking = false
    @State private var lookingRight = false

    init(profile: ChetProfile, size: CGFloat, pose: Pose = .still, level: Double = 0) {
        _coat = AppStorage(wrappedValue: .ink, ChetCoat.preference(for: profile.id))
        self.size = size
        self.pose = pose
        self.level = level
    }

    private var animated: Bool { pose != .still && !reduceMotion && scene == .active }

    var body: some View {
        let listening = pose == .listening
        let speaking = pose == .speaking
        let energy = animated && (speaking || listening) ? min(1, max(0, level)) : 0
        let closed = animated && blinking
        let gaze = animated && lookingRight ? 0.044 : -0.031
        ZStack {
            // Transparent padding contains the outer hairs and contact shadow.
            if let image = BloubCoats.image(for: coat, small: size <= 64) {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: size * 1.21, height: size * 1.21)
            } else {
                Circle().fill(coat.swatch).frame(width: size, height: size)
            }
            HStack(spacing: size * 0.148) {
                ForEach(0..<2) { _ in
                    Capsule()
                        .fill(coat == .ink ? Color.black : Color.white)
                        .frame(width: size * 0.103, height: size * (closed ? 0.046 : listening ? 0.247 : 0.222))
                }
            }
            .shadow(color: .black.opacity(0.38), radius: size * 0.012, y: size * 0.006)
            .rotationEffect(.degrees(-3.5))
            .offset(x: size * gaze, y: size * (pose == .muted ? 0.026 : -0.012))
        }
        .frame(width: size, height: size)
        .rotationEffect(.degrees(animated && listening ? -3 : 0))
        .scaleEffect(1 + energy * (speaking ? 0.072 : 0.042))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: energy)
        .animation(reduceMotion ? nil : CompanionMotion.smooth, value: pose)
        .task(id: animated) {
            guard animated else { return }
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(3.7))
                    withAnimation(.easeIn(duration: 0.08)) { blinking = true }
                    try await Task.sleep(for: .milliseconds(95))
                    withAnimation(.easeOut(duration: 0.13)) { blinking = false }
                    withAnimation(.easeInOut(duration: 0.35)) { lookingRight.toggle() }
                }
            } catch {
                blinking = false
                lookingRight = false
            }
        }
        .accessibilityHidden(true)
    }
}

@MainActor
private enum BloubCoats {
    static let images: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()

    static func image(for coat: ChetCoat, small: Bool) -> UIImage? {
        let pixels = small ? 192 : 768
        let key = "\(coat.rawValue)-\(pixels)" as NSString
        if let image = images.object(forKey: key) { return image }
        guard let url = Bundle.main.url(forResource: coat.rawValue, withExtension: "webp", subdirectory: "Bloub"),
              let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let image = UIImage(cgImage: bitmap)
        images.setObject(image, forKey: key, cost: bitmap.bytesPerRow * bitmap.height)
        return image
    }
}

private extension ChetCoat {
    var swatch: Color {
        Color(.sRGB, red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
              blue: Double(rgb & 255) / 255)
    }
}

struct ChetCoatPicker: View {
    let profile: ChetProfile
    @AppStorage private var selection: ChetCoat
    @Environment(\.dismiss) private var dismiss

    init(profile: ChetProfile) {
        self.profile = profile
        _selection = AppStorage(wrappedValue: .ink, ChetCoat.preference(for: profile.id))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    ChetFace(profile: profile, size: 172, pose: .idle)
                        .padding(.vertical, 12)
                    HStack {
                        Text(L10n.t("chet.avatarColor")).font(.headline)
                        Spacer()
                        Text(selection.hex).monospaced().foregroundStyle(.secondary)
                    }
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 6), spacing: 8) {
                        ForEach(ChetCoat.allCases, id: \.self) { option in
                            let selected = selection == option
                            Button {
                                guard !selected else { return }
                                CompanionHaptics.selection()
                                selection = option
                            } label: {
                                Circle().fill(option.swatch)
                                    .overlay { Circle().strokeBorder(.primary.opacity(0.14), lineWidth: 1) }
                                    .frame(width: 34, height: 34)
                                    .overlay {
                                        if selected {
                                            Circle().stroke(.primary, lineWidth: 1.8).frame(width: 41, height: 41)
                                            Image(systemName: "checkmark").font(.headline.bold())
                                                .foregroundStyle(option == .ink ? Color.black : .white)
                                        }
                                    }
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(L10n.t("chet.coat." + option.rawValue))
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityIdentifier("chet.coat." + option.rawValue)
                        }
                    }
                }
                .frame(maxWidth: 380)
                .padding(.horizontal, 22)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(profile.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("common.done")) { dismiss() }.accessibilityIdentifier("chet.coat.done")
                }
            }
        }
        .presentationDetents([.height(465), .large])
        .presentationDragIndicator(.visible)
    }
}
#endif
