import CCCCCompanionCore
import ImageIO
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

// MARK: - Avatar Badge & State Types

/// 与 Web / Rust `AVATAR_BADGE_COLORS` 1:1 对齐的 8 色徽章色板。
public enum NativeAvatarBadgeColor: String, CaseIterable, Codable, Sendable, Hashable {
    case slate
    case rust
    case amber
    case olive
    case teal
    case cobalt
    case plum
    case rose

    public var background: Color {
        switch self {
        case .slate: return NativeDesign.Palette.adaptive(light: 0xECEEF2, dark: 0x2A2D34)
        case .rust: return NativeDesign.Palette.adaptive(light: 0xFBE9E5, dark: 0x3A2420)
        case .amber: return NativeDesign.Palette.adaptive(light: 0xFDF2DC, dark: 0x3A2E1A)
        case .olive: return NativeDesign.Palette.adaptive(light: 0xECF2E4, dark: 0x26311F)
        case .teal: return NativeDesign.Palette.adaptive(light: 0xE2F3F0, dark: 0x1A3230)
        case .cobalt: return NativeDesign.Palette.adaptive(light: 0xE6EEFD, dark: 0x1E2B44)
        case .plum: return NativeDesign.Palette.adaptive(light: 0xF1E8FA, dark: 0x312340)
        case .rose: return NativeDesign.Palette.adaptive(light: 0xFCE8EE, dark: 0x3D212B)
        }
    }

    public var foreground: Color {
        switch self {
        case .slate: return NativeDesign.Palette.adaptive(light: 0x374151, dark: 0xD1D5DB)
        case .rust: return NativeDesign.Palette.adaptive(light: 0xB44326, dark: 0xF4A38C)
        case .amber: return NativeDesign.Palette.adaptive(light: 0xA16207, dark: 0xF6C46A)
        case .olive: return NativeDesign.Palette.adaptive(light: 0x4D6B2A, dark: 0xB4D489)
        case .teal: return NativeDesign.Palette.adaptive(light: 0x116A63, dark: 0x7ED8CE)
        case .cobalt: return NativeDesign.Palette.adaptive(light: 0x1D4ED8, dark: 0x93C5FD)
        case .plum: return NativeDesign.Palette.adaptive(light: 0x6D28D9, dark: 0xC4B5FD)
        case .rose: return NativeDesign.Palette.adaptive(light: 0xBE185D, dark: 0xF9A8D4)
        }
    }

    /// 按 64-bit FNV-1a 从 actorId 推导稳定默认色（与 Web `defaultAvatarBadgeColor` 及 Rust 一致）。
    public static func defaultColor(for actorID: String) -> Self {
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in actorID.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0100_0000_01b3
        }
        let all = Self.allCases
        return all[Int(hash % UInt64(all.count))]
    }
}

/// 1–2 字紧凑文字徽章。
public struct NativeAvatarBadge: Sendable, Hashable {
    public let text: String
    public let color: NativeAvatarBadgeColor

    public init(text: String, color: NativeAvatarBadgeColor) {
        self.text = text
        self.color = color
    }

    /// 校验并返回合法的 1–2 个可见标量字符徽章；含空白、控制符或超长时返回 `nil`。
    public var normalized: Self? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let scalars = Array(trimmed.unicodeScalars)
        guard (1...2).contains(scalars.count) else { return nil }
        for scalar in scalars {
            if CharacterSet.whitespacesAndNewlines.contains(scalar)
                || CharacterSet.controlCharacters.contains(scalar)
            {
                return nil
            }
        }
        return Self(text: trimmed, color: color)
    }

    var isWideTwoChar: Bool {
        let scalars = Array(text.unicodeScalars)
        guard scalars.count >= 2 else { return false }
        return scalars.contains { scalar in
            switch scalar.value {
            case 0x1100...0x115F, 0x2E80...0x9FFF, 0xAC00...0xD7A3,
                 0xF900...0xFAFF, 0xFE10...0xFE19, 0xFE30...0xFE6F,
                 0xFF00...0xFF60, 0xFFE0...0xFFE6:
                return true
            default:
                return false
            }
        }
    }
}

/// Chet Bloub 毛绒头像的表情与活跃状态。
public enum NativeChetAvatarState: Sendable, Hashable {
    /// 常规清醒静态表情（默认）。
    case idle
    /// 正在工作/思考：周期性自然眨眼并轻柔张望。
    case working
    /// 已停止/休眠：闭眼并柔和降饱和。
    case stopped
}

/// 头像外围状态环语气（用于群成员栏、顶栏与聊天消息头）。
public enum NativeAvatarPresenceTone: Sendable, Hashable {
    case none
    case working
    case attention
    case error

    var ringColor: Color? {
        switch self {
        case .none: return nil
        case .working: return NativeDesign.Palette.success
        case .attention: return NativeDesign.Palette.warning
        case .error: return NativeDesign.Palette.danger
        }
    }
}

// MARK: - Unified Actor Avatar Spec & View

/// 全原生统一头像描述模型（供 M2 群聊 / M3 Chet / M4 待处理全局复用）。
/// 渲染优先级严格固定为：
/// 1. 自定义上传图片（`avatarURL`）
/// 2. Chet Bloub 毛绒头像（`chetAddress` / `chetCoatOverride`，无白底圆框、联动 working/stopped）
/// 3. 文字徽章（`badge`）
/// 4. Runtime 标识（`runtime`）
/// 5. 首字母 / 用户标识（`title` / `isUser`）
public struct NativeActorAvatarSpec: Sendable, Hashable {
    public var avatarURL: URL?
    public var authToken: String?
    public var chetAddress: ChetAddress?
    public var chetCoatOverride: ChetCoat?
    public var chetState: NativeChetAvatarState
    public var badge: NativeAvatarBadge?
    public var runtime: String?
    public var title: String
    public var isUser: Bool

    public init(
        avatarURL: URL? = nil,
        authToken: String? = nil,
        chetAddress: ChetAddress? = nil,
        chetCoatOverride: ChetCoat? = nil,
        chetState: NativeChetAvatarState = .idle,
        badge: NativeAvatarBadge? = nil,
        runtime: String? = nil,
        title: String = "",
        isUser: Bool = false
    ) {
        self.avatarURL = avatarURL
        self.authToken = authToken
        self.chetAddress = chetAddress
        self.chetCoatOverride = chetCoatOverride
        self.chetState = chetState
        self.badge = badge
        self.runtime = runtime
        self.title = title
        self.isUser = isUser
    }
}

/// 自定义头像图片加载器签名（Wave 2 可通过环境值注入 M1 `NativeWorkspaceClient.download`，统一走安全单通道）。
public typealias NativeAvatarImageDataLoader = @Sendable (URL) async throws -> Data

private struct NativeAvatarImageDataLoaderKey: EnvironmentKey {
    static let defaultValue: NativeAvatarImageDataLoader? = nil
}

private struct NativeAvatarCacheScopeKey: EnvironmentKey {
    static let defaultValue: UUID = UUID(uuidString: "00000000-0000-0000-0000-000000000000") ?? UUID()
}

public extension EnvironmentValues {
    /// 供 `NativeActorAvatar` 加载私有主机自定义头像的单通道数据加载器。
    var nativeAvatarImageDataLoader: NativeAvatarImageDataLoader? {
        get { self[NativeAvatarImageDataLoaderKey.self] }
        set { self[NativeAvatarImageDataLoaderKey.self] = newValue }
    }

    /// 头像内存缓存隔离域（根视图在登出、切换登录身份或变更主机列表时刷新此 UUID，杜绝同路径命中旧身份缓存）。
    var nativeAvatarCacheScope: UUID {
        get { self[NativeAvatarCacheScopeKey.self] }
        set { self[NativeAvatarCacheScopeKey.self] = newValue }
    }
}

/// 统一成员与 Chet 头像组件：
/// - 自定义图片支持通过环境或构造参数注入安全单通道加载器，后台离主线程降采样并走有界内存缓存，加载失败无缝回退下一优先级；
/// - Chet 毛绒头像无白底圆框且外溢保留绒毛质感，自动同步本机 `ChetCoat` 配色偏好；
/// - 尺寸灵活适配（18pt 折叠行 / 24pt 群消息 / 32pt 列表 / 44pt+ 头部）。
public struct NativeActorAvatar: View {
    public let spec: NativeActorAvatarSpec
    public let size: CGFloat
    public let presence: NativeAvatarPresenceTone
    public let imageDataLoader: NativeAvatarImageDataLoader?

    @Environment(\.nativeAvatarImageDataLoader) private var envImageDataLoader
    @Environment(\.nativeAvatarCacheScope) private var avatarCacheScope
    @State private var loadedRemoteImage: NativePlatformImage?
    @State private var failedRemoteURL: URL?

    /// 主动清空所有已解码的远程头像内存缓存（可在登出或移除主机时按需调用）。
    @MainActor
    public static func clearImageCache() {
        NativeAvatarImageCache.shared.clearAll()
    }

    public init(
        spec: NativeActorAvatarSpec,
        size: CGFloat = 28,
        presence: NativeAvatarPresenceTone = .none,
        imageDataLoader: NativeAvatarImageDataLoader? = nil
    ) {
        self.spec = spec
        self.size = size
        self.presence = presence
        self.imageDataLoader = imageDataLoader
    }

    /// 便捷平铺初始化，减少业务层样板代码。
    public init(
        avatarURL: URL? = nil,
        authToken: String? = nil,
        chetAddress: ChetAddress? = nil,
        chetCoatOverride: ChetCoat? = nil,
        chetState: NativeChetAvatarState = .idle,
        badge: NativeAvatarBadge? = nil,
        runtime: String? = nil,
        title: String = "",
        isUser: Bool = false,
        size: CGFloat = 28,
        presence: NativeAvatarPresenceTone = .none,
        imageDataLoader: NativeAvatarImageDataLoader? = nil
    ) {
        self.init(
            spec: NativeActorAvatarSpec(
                avatarURL: avatarURL,
                authToken: authToken,
                chetAddress: chetAddress,
                chetCoatOverride: chetCoatOverride,
                chetState: chetState,
                badge: badge,
                runtime: runtime,
                title: title,
                isUser: isUser
            ),
            size: size,
            presence: presence,
            imageDataLoader: imageDataLoader
        )
    }

    private var remoteURL: URL? {
        guard !spec.isUser else { return nil }
        return spec.avatarURL
    }

    private var hasChetBloub: Bool {
        !spec.isUser && (spec.chetAddress != nil || spec.chetCoatOverride != nil)
    }

    private var normalizedBadge: NativeAvatarBadge? {
        guard !spec.isUser else { return nil }
        return spec.badge?.normalized
    }

    private var runtimeIdentity: NativeRuntimeGlyph? {
        guard !spec.isUser, let raw = spec.runtime else { return nil }
        return NativeRuntimeGlyph.resolve(raw)
    }

    private var usesFramelessChet: Bool {
        if let url = remoteURL, failedRemoteURL != url, loadedRemoteImage != nil {
            return false
        }
        return hasChetBloub
    }

    public var body: some View {
        NativeAvatarPresenceRing(tone: presence, size: size, framelessContent: usesFramelessChet) {
            avatarCore
        }
        .task(id: remoteTaskKey) {
            await loadRemoteAvatarIfNeeded()
        }
        .accessibilityHidden(true)
    }

    private var remoteTaskKey: String {
        guard let url = remoteURL else { return "" }
        return "\(avatarCacheScope.uuidString)|\(url.absoluteString)|\(spec.authToken?.hashValue ?? 0)"
    }

    @ViewBuilder
    private var avatarCore: some View {
        if let url = remoteURL, failedRemoteURL != url, let image = loadedRemoteImage {
            customImageView(image)
        } else if hasChetBloub {
            NativeChetBloubAvatar(
                address: spec.chetAddress,
                coatOverride: spec.chetCoatOverride,
                state: spec.chetState,
                size: size
            )
        } else if let badge = normalizedBadge {
            badgeView(badge)
        } else if let runtime = runtimeIdentity {
            runtimeView(runtime)
        } else {
            initialsFallbackView
        }
    }

    private func customImageView(_ image: NativePlatformImage) -> some View {
        image.swiftUIImage
            .resizable()
            .scaledToFill()
            .frame(width: size, height: size)
            .clipShape(Circle())
            .overlay(
                Circle().strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1)
            )
    }

    private func badgeView(_ badge: NativeAvatarBadge) -> some View {
        let fontSize: CGFloat = badge.isWideTwoChar
            ? size * 0.36
            : (badge.text.count >= 2 ? size * 0.40 : size * 0.46)
        return Circle()
            .fill(badge.color.background)
            .frame(width: size, height: size)
            .overlay(
                Text(badge.text)
                    .font(.system(size: max(9, fontSize), weight: .bold, design: .rounded))
                    .foregroundStyle(badge.color.foreground)
                    .tracking(badge.isWideTwoChar ? -0.6 : 0)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            )
            .overlay(
                Circle().strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1)
            )
    }

    private func runtimeView(_ runtime: NativeRuntimeGlyph) -> some View {
        Circle()
            .fill(runtime.background)
            .frame(width: size, height: size)
            .overlay {
                if let symbol = runtime.systemSymbol {
                    Image(systemName: symbol)
                        .font(.system(size: max(10, size * 0.46), weight: .semibold))
                        .foregroundStyle(runtime.foreground)
                } else {
                    Text(runtime.monogram)
                        .font(.system(size: max(9, size * 0.38), weight: .bold, design: .rounded))
                        .foregroundStyle(runtime.foreground)
                        .lineLimit(1)
                        .minimumScaleFactor(0.72)
                }
            }
            .overlay(
                Circle().strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1)
            )
    }

    private var initialsFallbackView: some View {
        let label = Self.fallbackInitial(title: spec.title, isUser: spec.isUser)
        return Circle()
            .fill(
                spec.isUser
                    ? NativeDesign.Palette.tertiarySurface
                    : NativeDesign.Palette.secondarySurface
            )
            .frame(width: size, height: size)
            .overlay {
                if spec.isUser && label == "U" {
                    Image(systemName: "person.fill")
                        .font(.system(size: max(10, size * 0.44), weight: .semibold))
                        .foregroundStyle(NativeDesign.Palette.inkSecondary)
                } else {
                    Text(label)
                        .font(.system(size: max(10, size * 0.44), weight: .semibold, design: .rounded))
                        .foregroundStyle(NativeDesign.Palette.inkPrimary)
                        .lineLimit(1)
                }
            }
            .overlay(
                Circle().strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1)
            )
    }

    private static func fallbackInitial(title: String, isUser: Bool) -> String {
        if isUser { return "U" }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "?" }
        return String(first).uppercased()
    }

    @MainActor
    private func loadRemoteAvatarIfNeeded() async {
        guard let url = remoteURL else {
            loadedRemoteImage = nil
            failedRemoteURL = nil
            return
        }
        let maxPixels = max(96, Int((size * 3.0).rounded()))
        let cacheKey = "\(avatarCacheScope.uuidString)|\(url.absoluteString)#\(maxPixels)"
        if let cached = NativeAvatarImageCache.shared.image(forKey: cacheKey) {
            loadedRemoteImage = cached
            failedRemoteURL = nil
            return
        }
        // scope 或 URL 变化时立刻清掉旧身份展示态，避免加载期间闪现上一身份头像
        loadedRemoteImage = nil
        failedRemoteURL = nil

        let activeLoader = imageDataLoader ?? envImageDataLoader
        let authToken = spec.authToken?.trimmingCharacters(in: .whitespacesAndNewlines)

        do {
            let decoded = try await NativeAvatarImageCache.shared.loadOrCoalesce(
                cacheKey: cacheKey,
                url: url,
                maxPixels: maxPixels,
                authToken: authToken,
                loader: activeLoader
            )
            guard !Task.isCancelled else { return }
            guard let decoded else {
                failedRemoteURL = url
                loadedRemoteImage = nil
                return
            }
            loadedRemoteImage = decoded
            failedRemoteURL = nil
        } catch {
            guard !Task.isCancelled else { return }
            failedRemoteURL = url
            loadedRemoteImage = nil
        }
    }
}

// MARK: - Presence Ring Wrapper

/// 统一状态环包裹器（工作绿环 / 注意琥珀环 / 报错红环），与 Web `AvatarPresenceFrame` 视觉同步。
public struct NativeAvatarPresenceRing<Content: View>: View {
    public let tone: NativeAvatarPresenceTone
    public let size: CGFloat
    public let framelessContent: Bool
    private let content: Content

    public init(
        tone: NativeAvatarPresenceTone,
        size: CGFloat,
        framelessContent: Bool = false,
        @ViewBuilder content: () -> Content
    ) {
        self.tone = tone
        self.size = size
        self.framelessContent = framelessContent
        self.content = content()
    }

    public var body: some View {
        let ringDiameter = framelessContent ? size + 6 : size + 4
        ZStack {
            content
            if let ringColor = tone.ringColor {
                Circle()
                    .strokeBorder(ringColor.opacity(0.85), lineWidth: size <= 22 ? 1.5 : 1.75)
                    .frame(width: ringDiameter, height: ringDiameter)
            }
        }
        .frame(width: tone == .none ? size : ringDiameter, height: tone == .none ? size : ringDiameter)
    }
}

// MARK: - Chet Bloub Avatar (Frameless, Coat-Synced, Working/Stopped Expressions)

private struct NativeChetBloubAvatar: View {
    let address: ChetAddress?
    let coatOverride: ChetCoat?
    let state: NativeChetAvatarState
    let size: CGFloat

    @AppStorage private var storedCoat: ChetCoat
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var blinking = false
    @State private var lookingRight = false

    init(
        address: ChetAddress?,
        coatOverride: ChetCoat?,
        state: NativeChetAvatarState,
        size: CGFloat
    ) {
        self.address = address
        self.coatOverride = coatOverride
        self.state = state
        self.size = size
        let key = address.map(ChetCoat.preference(for:)) ?? "cccc.chet.coat.preview.unused"
        _storedCoat = AppStorage(wrappedValue: .ink, key)
    }

    private var effectiveCoat: ChetCoat {
        let chosen = coatOverride ?? (address != nil ? storedCoat : .ink)
        // 默认 `ink`（深色白毛球）在浅色模式下保持柔和反转为炭黑毛球，避免纯白画布发飘。
        if chosen == .ink && colorScheme == .light {
            return .black
        }
        return chosen
    }

    private var shouldAnimate: Bool {
        state == .working && !reduceMotion && scenePhase == .active
    }

    var body: some View {
        let coat = effectiveCoat
        let eyesClosed = state == .stopped || (shouldAnimate && blinking)
        let gazeOffset = shouldAnimate ? (lookingRight ? 0.044 : -0.031) : -0.02
        let eyeHeightRatio: CGFloat = eyesClosed ? 0.046 : 0.222
        let eyeColor: Color = coat == .ink ? Color.black : Color.white

        ZStack {
            // 透明底外溢 1.21x 完整保留 Bloub 外圈绒毛和触地柔影，不加任何白底圆框。
            if let image = NativeBloubCoatLoader.image(for: coat, small: size <= 64) {
                image.swiftUIImage
                    .resizable()
                    .interpolation(.high)
                    .frame(width: size * 1.21, height: size * 1.21)
            } else {
                Circle()
                    .fill(coat.swatchColor)
                    .frame(width: size, height: size)
                    .overlay(
                        Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75)
                    )
            }

            HStack(spacing: size * 0.148) {
                ForEach(0..<2, id: \.self) { _ in
                    Capsule()
                        .fill(eyeColor)
                        .frame(
                            width: max(1.8, size * 0.103),
                            height: max(1.2, size * eyeHeightRatio)
                        )
                }
            }
            .shadow(color: .black.opacity(0.32), radius: size * 0.012, y: size * 0.006)
            .rotationEffect(.degrees(-3.5))
            .offset(x: size * gazeOffset, y: size * (state == .stopped ? 0.024 : -0.012))
        }
        .frame(width: size, height: size)
        .saturation(state == .stopped ? 0.35 : 1.0)
        .opacity(state == .stopped ? 0.72 : 1.0)
        .animation(NativeDesign.Motion.resolve(NativeDesign.Motion.smooth, reduceMotion: reduceMotion), value: state)
        .task(id: shouldAnimate) {
            guard shouldAnimate else {
                blinking = false
                lookingRight = false
                return
            }
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .seconds(3.2))
                    withAnimation(.easeIn(duration: 0.08)) { blinking = true }
                    try await Task.sleep(for: .milliseconds(90))
                    withAnimation(.easeOut(duration: 0.12)) { blinking = false }
                    withAnimation(.easeInOut(duration: 0.32)) { lookingRight.toggle() }
                }
            } catch {
                blinking = false
                lookingRight = false
            }
        }
    }
}

private extension ChetCoat {
    var swatchColor: Color {
        Color(
            .sRGB,
            red: Double((rgb >> 16) & 0xFF) / 255.0,
            green: Double((rgb >> 8) & 0xFF) / 255.0,
            blue: Double(rgb & 0xFF) / 255.0
        )
    }
}

// MARK: - Runtime Visual Identity Mapping

private struct NativeRuntimeGlyph {
    let monogram: String
    let systemSymbol: String?
    let background: Color
    let foreground: Color

    static func resolve(_ raw: String) -> Self? {
        let key = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !key.isEmpty else { return nil }

        switch key {
        case "claude":
            return Self(
                monogram: "C",
                systemSymbol: "sparkle",
                background: NativeDesign.Palette.adaptive(light: 0xFBF0EA, dark: 0x342219),
                foreground: NativeDesign.Palette.adaptive(light: 0xC96442, dark: 0xE68A68)
            )
        case "codex":
            return Self(
                monogram: "CX",
                systemSymbol: "circle.hexagongrid",
                background: NativeDesign.Palette.adaptive(light: 0xF1F2F4, dark: 0x26272B),
                foreground: NativeDesign.Palette.adaptive(light: 0x141416, dark: 0xF4F4F6)
            )
        case "antigravity", "agy":
            return Self(
                monogram: "AG",
                systemSymbol: "paperplane.fill",
                background: NativeDesign.Palette.adaptive(light: 0xE8EEFE, dark: 0x1E2942),
                foreground: NativeDesign.Palette.adaptive(light: 0x2563EB, dark: 0x93C5FD)
            )
        case "gemini":
            return Self(
                monogram: "G",
                systemSymbol: "sparkles",
                background: NativeDesign.Palette.adaptive(light: 0xECEBFF, dark: 0x252340),
                foreground: NativeDesign.Palette.adaptive(light: 0x4F46E5, dark: 0xA5B4FC)
            )
        case "grok", "grok_web_model":
            return Self(
                monogram: "GX",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xF0F0F2, dark: 0x242428),
                foreground: NativeDesign.Palette.adaptive(light: 0x18181B, dark: 0xF4F4F6)
            )
        case "opencode":
            return Self(
                monogram: "OC",
                systemSymbol: "chevron.left.forwardslash.chevron.right",
                background: NativeDesign.Palette.adaptive(light: 0xE7F4F1, dark: 0x1B312D),
                foreground: NativeDesign.Palette.adaptive(light: 0x0F766E, dark: 0x5EEAD4)
            )
        case "cursor":
            return Self(
                monogram: "CR",
                systemSymbol: "cursorarrow.rays",
                background: NativeDesign.Palette.adaptive(light: 0xEFEFF2, dark: 0x27272C),
                foreground: NativeDesign.Palette.adaptive(light: 0x18181B, dark: 0xF4F4F6)
            )
        case "copilot":
            return Self(
                monogram: "CP",
                systemSymbol: "cpu",
                background: NativeDesign.Palette.adaptive(light: 0xE9F1FD, dark: 0x1C2B40),
                foreground: NativeDesign.Palette.adaptive(light: 0x1D4ED8, dark: 0x93C5FD)
            )
        case "cline":
            return Self(
                monogram: "CL",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xEEF2F6, dark: 0x242A33),
                foreground: NativeDesign.Palette.adaptive(light: 0x334155, dark: 0xCBD5E1)
            )
        case "droid", "factory":
            return Self(
                monogram: "DR",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xFEF1E6, dark: 0x362417),
                foreground: NativeDesign.Palette.adaptive(light: 0xC2410C, dark: 0xFDBA74)
            )
        case "amp":
            return Self(
                monogram: "AM",
                systemSymbol: "bolt.fill",
                background: NativeDesign.Palette.adaptive(light: 0xFDF2DC, dark: 0x382D18),
                foreground: NativeDesign.Palette.adaptive(light: 0xB45309, dark: 0xFCD34D)
            )
        case "auggie":
            return Self(
                monogram: "AU",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xF1E8FA, dark: 0x2F223D),
                foreground: NativeDesign.Palette.adaptive(light: 0x6D28D9, dark: 0xC4B5FD)
            )
        case "kiro":
            return Self(
                monogram: "KR",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xF3E8FF, dark: 0x302140),
                foreground: NativeDesign.Palette.adaptive(light: 0x7E22CE, dark: 0xD8B4FE)
            )
        case "kilocode":
            return Self(
                monogram: "KC",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xFBE9EE, dark: 0x3B212A),
                foreground: NativeDesign.Palette.adaptive(light: 0xBE185D, dark: 0xF9A8D4)
            )
        case "neovate":
            return Self(
                monogram: "NV",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xE6F5EC, dark: 0x1A3325),
                foreground: NativeDesign.Palette.adaptive(light: 0x15803D, dark: 0x86EFAC)
            )
        case "devin":
            return Self(
                monogram: "DV",
                systemSymbol: nil,
                background: NativeDesign.Palette.adaptive(light: 0xE4F5F2, dark: 0x19322F),
                foreground: NativeDesign.Palette.adaptive(light: 0x0F766E, dark: 0x5EEAD4)
            )
        default:
            let letters = String(key.prefix(2)).uppercased()
            return Self(
                monogram: letters,
                systemSymbol: nil,
                background: NativeDesign.Palette.secondarySurface,
                foreground: NativeDesign.Palette.inkSecondary
            )
        }
    }
}

// MARK: - Platform Image, Safe No-Redirect Fetcher & Bounded Caches

private struct NativePlatformImage {
    #if canImport(UIKit)
    let raw: UIImage
    var swiftUIImage: Image { Image(uiImage: raw) }
    #elseif canImport(AppKit)
    let raw: NSImage
    var swiftUIImage: Image { Image(nsImage: raw) }
    #endif

    static func fromCGImage(_ cgImage: CGImage) -> Self {
        #if canImport(UIKit)
        Self(raw: UIImage(cgImage: cgImage))
        #elseif canImport(AppKit)
        Self(raw: NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height)))
        #endif
    }

    /// 离主线程安全降采样为 `CGImage` 并返回实际解码像素字节占用。
    nonisolated static func decodeThumbnail(from data: Data, maxPixelSize: Int) -> (CGImage, Int)? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { return nil }
        let byteCost = max(1, cgImage.bytesPerRow * cgImage.height)
        return (cgImage, byteCost)
    }
}

/// 禁止 3xx 重定向的兜底会话（仅在未注入 M1 `nativeAvatarImageDataLoader` 时使用，防止带 Bearer 请求跳出同源泄露凭据）。
private final class NativeNoRedirectAvatarSession: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = NativeNoRedirectAvatarSession()

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 15
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        // 严禁跟随重定向，避免将 Authorization 凭据泄露至第三方域名。
        completionHandler(nil)
    }

    func fetchData(url: URL, authToken: String?) async throws -> Data {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw URLError(.unsupportedURL)
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 12
        if let authToken, !authToken.isEmpty {
            request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        return data
    }
}

@MainActor
private final class NativeAvatarImageCache {
    static let shared = NativeAvatarImageCache()

    #if canImport(UIKit)
    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 128
        cache.totalCostLimit = 12 * 1024 * 1024
        return cache
    }()
    #elseif canImport(AppKit)
    private let cache: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 128
        cache.totalCostLimit = 12 * 1024 * 1024
        return cache
    }()
    #endif

    private var inFlight: [String: Task<NativePlatformImage?, any Error>] = [:]

    func image(forKey key: String) -> NativePlatformImage? {
        guard let found = cache.object(forKey: key as NSString) else { return nil }
        return NativePlatformImage(raw: found)
    }

    func store(_ image: NativePlatformImage, forKey key: String, cost: Int) {
        cache.setObject(image.raw, forKey: key as NSString, cost: max(1, cost))
    }

    func clearAll() {
        cache.removeAllObjects()
        for task in inFlight.values {
            task.cancel()
        }
        inFlight.removeAll()
    }

    /// 合并同一头像 URL 的并发请求，并将下载与 ImageIO 降采样放在后台线程执行，零阻塞主线程滚动。
    func loadOrCoalesce(
        cacheKey: String,
        url: URL,
        maxPixels: Int,
        authToken: String?,
        loader: NativeAvatarImageDataLoader?
    ) async throws -> NativePlatformImage? {
        if let cached = image(forKey: cacheKey) {
            return cached
        }
        if let existing = inFlight[cacheKey] {
            return try await existing.value
        }

        let task = Task<NativePlatformImage?, any Error> {
            let decoded: (CGImage, Int)? = try await Task.detached(priority: .utility) {
                let data: Data
                if let loader {
                    data = try await loader(url)
                } else {
                    data = try await NativeNoRedirectAvatarSession.shared.fetchData(url: url, authToken: authToken)
                }
                return NativePlatformImage.decodeThumbnail(from: data, maxPixelSize: maxPixels)
            }.value
            guard let (cgImage, cost) = decoded else { return nil }
            let image = NativePlatformImage.fromCGImage(cgImage)
            self.store(image, forKey: cacheKey, cost: cost)
            return image
        }

        inFlight[cacheKey] = task
        defer { inFlight.removeValue(forKey: cacheKey) }
        return try await task.value
    }
}

@MainActor
private enum NativeBloubCoatLoader {
    #if canImport(UIKit)
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 24
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()
    #elseif canImport(AppKit)
    private static let cache: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 24
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()
    #endif

    static func image(for coat: ChetCoat, small: Bool) -> NativePlatformImage? {
        let pixels = small ? 192 : 768
        let key = "\(coat.rawValue)-\(pixels)" as NSString
        if let cached = cache.object(forKey: key) {
            return NativePlatformImage(raw: cached)
        }
        guard let url = Bundle.main.url(forResource: coat.rawValue, withExtension: "webp", subdirectory: "Bloub"),
              let source = CGImageSourceCreateWithURL(url as CFURL, nil)
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { return nil }
        let cost = bitmap.bytesPerRow * bitmap.height
        #if canImport(UIKit)
        let image = UIImage(cgImage: bitmap)
        #elseif canImport(AppKit)
        let image = NSImage(cgImage: bitmap, size: NSSize(width: bitmap.width, height: bitmap.height))
        #endif
        cache.setObject(image, forKey: key, cost: cost)
        return NativePlatformImage(raw: image)
    }
}
