import CCCCCompanionCore
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// 4C 全原生 iOS 设计系统（通透建筑白浅色 + 纯中性石墨暗色）。
/// - 浅色模式以纯白画布 `#FFFFFF`、高明度中性微灰 `#F7F7F8` 与 1px 建筑丝线建立空间层级，
///   消除厚重灰底与大卡片套娃，保持高信息密度下的呼吸感。
/// - 暗色模式采用纯中性石墨灰 `#141415` / `#19191B`，避免偏蓝或过黑刺眼。
public enum NativeDesign {
    // MARK: - Color Palette

    public enum Palette {
        /// 主阅读与聊天画布（浅色纯白 `#FFFFFF` / 暗色 `#141415`）。
        public static var canvas: Color {
            adaptive(light: 0xFFFFFF, dark: 0x141415)
        }

        /// 侧栏、顶栏、底栏与分栏容器表面（浅色 `#F7F7F8` / 暗色 `#19191B`）。
        public static var chromeSurface: Color {
            adaptive(light: 0xF7F7F8, dark: 0x19191B)
        }

        /// 次级柔和表面（代码块、分组底板、输入胶囊底色）。
        public static var secondarySurface: Color {
            adaptive(light: 0xF7F7F8, dark: 0x19191B)
        }

        /// 第三级表面（次级按钮、标签底色、行内代码底色）。
        public static var tertiarySurface: Color {
            adaptive(light: 0xF0F0F2, dark: 0x202023)
        }

        /// 浮层、输入框、弹窗卡片等抬升表面（浅色纯白 / 暗色 `#222226`）。
        public static var elevatedSurface: Color {
            adaptive(light: 0xFFFFFF, dark: 0x222226)
        }

        /// 左/顶/右三栏统一的选中项表面。
        public static var selectedSurface: Color {
            adaptive(light: 0xFFFFFF, dark: 0x27272B)
        }

        /// 轻悬停 / 按压反馈填充。
        public static var interactiveFill: Color {
            adaptive(light: 0x000000, lightAlpha: 0.04, dark: 0xFFFFFF, darkAlpha: 0.06)
        }

        // MARK: Hairlines & Borders

        /// 1px 建筑丝线：划分区域层次而不抢眼。
        public static var hairline: Color {
            adaptive(light: 0x000000, lightAlpha: 0.065, dark: 0xFFFFFF, darkAlpha: 0.065)
        }

        /// 加强描边：输入框静态边界、强调容器与分段器外框。
        public static var strongHairline: Color {
            adaptive(light: 0x000000, lightAlpha: 0.13, dark: 0xFFFFFF, darkAlpha: 0.13)
        }

        /// 输入框与控件聚焦边界。
        public static var focusHairline: Color {
            adaptive(light: 0x141416, lightAlpha: 0.34, dark: 0xF4F4F6, darkAlpha: 0.28)
        }

        // MARK: Ink Hierarchy (三阶中性炭黑墨水)

        /// 一级主墨（正文、标题）。
        public static var inkPrimary: Color {
            adaptive(light: 0x141416, dark: 0xF4F4F6)
        }

        /// 二级副墨（副标题、元信息、摘要）。
        public static var inkSecondary: Color {
            adaptive(light: 0x52525B, dark: 0xA1A1AA)
        }

        /// 三级弱墨（时间戳、说明标签）。
        public static var inkTertiary: Color {
            adaptive(light: 0x71717A, dark: 0x71717A)
        }

        /// 占位符与最弱辅助提示。
        public static var inkPlaceholder: Color {
            adaptive(light: 0x8B8B94, dark: 0x63636B)
        }

        /// 反色墨水（用于深色主按钮上的文字）。
        public static var inkInverse: Color {
            adaptive(light: 0xFFFFFF, dark: 0x141416)
        }

        // MARK: Conversation & Rich Text

        /// AI / 成员消息表面：浅色模式在纯白画布上完全无盒通透，暗色模式极轻提亮。
        public static var assistantSurface: Color {
            adaptive(light: 0xFFFFFF, lightAlpha: 0.0, dark: 0x1A1A1D, darkAlpha: 1.0)
        }

        /// AI / 成员消息边线：浅色无框，暗色极细丝线。
        public static var assistantBorder: Color {
            adaptive(light: 0x000000, lightAlpha: 0.0, dark: 0xFFFFFF, darkAlpha: 0.055)
        }

        /// 用户消息气泡底色：浅色轻盈中性微灰 `#F2F3F5`，暗色柔和炭灰 `#2F313A`。
        public static var userBubbleFill: Color {
            adaptive(light: 0xF2F3F5, dark: 0x2F313A)
        }

        /// 用户消息气泡细边。
        public static var userBubbleBorder: Color {
            adaptive(light: 0x000000, lightAlpha: 0.06, dark: 0xFFFFFF, darkAlpha: 0.11)
        }

        /// 用户消息气泡主墨（明暗均与底色保持高对比，天然兼容链接与代码）。
        public static var userBubbleInk: Color {
            adaptive(light: 0x141416, dark: 0xF4F4F6)
        }

        /// 高对比超链接前景色（浅色深蓝 `#1D4ED8` / 暗色柔亮蓝 `#93C5FD`）。
        public static var link: Color {
            adaptive(light: 0x1D4ED8, dark: 0x93C5FD)
        }

        /// 超链接下划线色。
        public static var linkUnderline: Color {
            adaptive(light: 0x1D4ED8, lightAlpha: 0.42, dark: 0x93C5FD, darkAlpha: 0.45)
        }

        /// 行内代码底色（AI 消息或通用文本内）。
        public static var inlineCodeFill: Color {
            adaptive(light: 0xF4F4F5, dark: 0x202023)
        }

        /// 用户气泡内的行内代码底色（在微灰气泡上略微提亮以清晰分层）。
        public static var inlineCodeFillOnUserBubble: Color {
            adaptive(light: 0xFFFFFF, dark: 0x22242C)
        }

        /// 代码块表面底色。
        public static var codeBlockFill: Color {
            adaptive(light: 0xF7F7F8, dark: 0x1B1B1E)
        }

        /// 代码块细边。
        public static var codeBlockBorder: Color {
            adaptive(light: 0x000000, lightAlpha: 0.065, dark: 0xFFFFFF, darkAlpha: 0.08)
        }

        /// 代码文本墨水。
        public static var codeInk: Color {
            adaptive(light: 0x27272A, dark: 0xE4E4E7)
        }

        // MARK: Semantic Accents (仅承载明确语义)

        /// 主强调色（主行动按钮、选中指示）。
        public static var accentPrimary: Color {
            adaptive(light: 0x141416, dark: 0xF4F4F6)
        }

        public static var success: Color {
            adaptive(light: 0x059669, dark: 0x10B981)
        }

        public static var successTint: Color {
            adaptive(light: 0x059669, lightAlpha: 0.09, dark: 0x10B981, darkAlpha: 0.14)
        }

        public static var warning: Color {
            adaptive(light: 0xD97706, dark: 0xF59E0B)
        }

        public static var warningTint: Color {
            adaptive(light: 0xD97706, lightAlpha: 0.09, dark: 0xF59E0B, darkAlpha: 0.15)
        }

        public static var danger: Color {
            adaptive(light: 0xC52A42, dark: 0xF43F5E)
        }

        public static var dangerTint: Color {
            adaptive(light: 0xC52A42, lightAlpha: 0.085, dark: 0xF43F5E, darkAlpha: 0.15)
        }

        public static var info: Color {
            adaptive(light: 0x1D4ED8, dark: 0x60A5FA)
        }

        public static var infoTint: Color {
            adaptive(light: 0x1D4ED8, lightAlpha: 0.08, dark: 0x60A5FA, darkAlpha: 0.14)
        }

        /// 柔光接触影与扩散影色（输入框与浮层质感焦点）。
        public static var shadowContact: Color {
            adaptive(light: 0x000000, lightAlpha: 0.045, dark: 0x000000, darkAlpha: 0.28)
        }

        public static var shadowAmbient: Color {
            adaptive(light: 0x000000, lightAlpha: 0.06, dark: 0x000000, darkAlpha: 0.40)
        }

        // MARK: Helper

        public static func adaptive(
            light: UInt32,
            lightAlpha: CGFloat = 1.0,
            dark: UInt32,
            darkAlpha: CGFloat = 1.0
        ) -> Color {
            #if canImport(UIKit)
            Color(
                UIColor { traits in
                    if traits.userInterfaceStyle == .dark {
                        return UIColor(hex: dark, alpha: darkAlpha)
                    }
                    return UIColor(hex: light, alpha: lightAlpha)
                }
            )
            #elseif canImport(AppKit)
            Color(
                NSColor(name: nil) { appearance in
                    let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                    if isDark {
                        return NSColor(hex: dark, alpha: darkAlpha)
                    }
                    return NSColor(hex: light, alpha: lightAlpha)
                }
            )
            #else
            Color(hex: light, alpha: Double(lightAlpha))
            #endif
        }
    }

    // MARK: - Spacing & Radius

    public enum Spacing {
        public static let xxs: CGFloat = 4
        public static let xs: CGFloat = 8
        public static let sm: CGFloat = 12
        public static let md: CGFloat = 16
        public static let lg: CGFloat = 20
        public static let xl: CGFloat = 28
        public static let xxl: CGFloat = 36
    }

    public enum Radius {
        public static let micro: CGFloat = 6
        public static let control: CGFloat = 10
        public static let card: CGFloat = 14
        public static let bubble: CGFloat = 18
        public static let composer: CGFloat = 22
        public static let sheet: CGFloat = 24
        public static let pill: CGFloat = 999
    }

    // MARK: - Typography (遵循 Dynamic Type 与清晰阅读节奏)

    public enum Typography {
        public static let pageTitle = Font.title3.weight(.semibold)
        public static let sectionTitle = Font.headline.weight(.semibold)
        public static let rowTitle = Font.subheadline.weight(.semibold)
        public static let body = Font.body
        public static let bodyCompact = Font.subheadline
        public static let meta = Font.caption
        public static let micro = Font.caption2.weight(.medium)
        public static let codeInline = Font.system(.callout, design: .monospaced)
        public static let codeBlock = Font.system(.footnote, design: .monospaced)
        public static let numericBadge = Font.caption2.weight(.semibold).monospacedDigit()
    }

    // MARK: - Motion

    public enum Motion {
        /// 轻量按压与图标切换（150ms）。
        public static let micro = Animation.easeOut(duration: 0.15)
        /// 常规交互、展开收起与选项切换。
        public static let snappy = Animation.snappy(duration: 0.25, extraBounce: 0.0)
        /// 柔和过渡（表面切换、状态条进出）。
        public static let smooth = Animation.smooth(duration: 0.28)
        /// 弹窗与页面级转场。
        public static let sheet = Animation.spring(response: 0.34, dampingFraction: 0.88)
        /// 底部 Tab 切换指示器节奏。
        public static let tabSwitch = Animation.snappy(duration: 0.22, extraBounce: 0.0)

        /// 在尊重系统「减弱动态效果」的前提下返回动效或 `nil`。
        public static func resolve(_ animation: Animation, reduceMotion: Bool) -> Animation? {
            reduceMotion ? nil : animation
        }
    }

    // MARK: - Layout & Navigation Specs (3-Tab + iPad 分栏)

    public enum Layout {
        /// iPad / macOS 分栏左侧栏宽度约束。
        public static let sidebarMinWidth: CGFloat = 272
        public static let sidebarIdealWidth: CGFloat = 312
        public static let sidebarMaxWidth: CGFloat = 360

        /// 阅读区与表单区在宽屏下的最佳最大行宽，避免视线过长。
        public static let readableColumnMaxWidth: CGFloat = 740
        public static let formColumnMaxWidth: CGFloat = 560

        /// 底部 3-Tab 栏高度与触控热区下限。
        public static let compactTabBarHeight: CGFloat = 52
        public static let minTouchTarget: CGFloat = 44
        public static let composerMinHeight: CGFloat = 44
    }
}

// MARK: - Primary 3-Tab Navigation Spec

/// 全原生 iOS 底部 3-Tab 与 iPad 侧栏主导航统一定义（工作组 / Chet / 待处理）。
public enum NativePrimaryTab: String, CaseIterable, Identifiable, Sendable, Hashable {
    case groups
    case chet
    case inbox

    public var id: String { rawValue }

    public var systemImage: String {
        switch self {
        case .groups: return "square.stack.3d.up"
        case .chet: return "sparkles"
        case .inbox: return "tray"
        }
    }

    public var selectedSystemImage: String {
        switch self {
        case .groups: return "square.stack.3d.up.fill"
        case .chet: return "sparkles"
        case .inbox: return "tray.fill"
        }
    }

    public func title(language: CompanionLanguage? = nil) -> String {
        switch (language ?? CompanionLanguagePreference.current()).resolved {
        case .zhHans:
            switch self {
            case .groups: return "工作组"
            case .chet: return "Chet"
            case .inbox: return "待处理"
            }
        case .ja:
            switch self {
            case .groups: return "グループ"
            case .chet: return "Chet"
            case .inbox: return "受信箱"
            }
        case .en:
            switch self {
            case .groups: return "Groups"
            case .chet: return "Chet"
            case .inbox: return "Inbox"
            }
        }
    }
}

/// 克制的底部 3-Tab 导航栏组件（可用于自定义底栏，也可作为系统 `TabView` 的视觉参考基准）。
public struct NativeBottomTabBar: View {
    @Binding public var selection: NativePrimaryTab
    public var badges: [NativePrimaryTab: Int]
    public var onReselect: ((NativePrimaryTab) -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(
        selection: Binding<NativePrimaryTab>,
        badges: [NativePrimaryTab: Int] = [:],
        onReselect: ((NativePrimaryTab) -> Void)? = nil
    ) {
        self._selection = selection
        self.badges = badges
        self.onReselect = onReselect
    }

    public var body: some View {
        let _ = CompanionLanguagePreference.current()
        HStack(spacing: 4) {
            ForEach(NativePrimaryTab.allCases) { tab in
                let isSelected = selection == tab
                let badgeCount = badges[tab] ?? 0
                Button {
                    if isSelected {
                        onReselect?(tab)
                    } else {
                        CompanionHaptics.selection()
                        withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.tabSwitch, reduceMotion: reduceMotion)) {
                            selection = tab
                        }
                    }
                } label: {
                    VStack(spacing: 3) {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: isSelected ? tab.selectedSystemImage : tab.systemImage)
                                .font(.system(size: 19, weight: isSelected ? .semibold : .regular))
                                .frame(height: 22)
                            if badgeCount > 0 {
                                Text(badgeCount > 99 ? "99+" : "\(badgeCount)")
                                    .font(.system(size: 10, weight: .bold).monospacedDigit())
                                    .foregroundStyle(NativeDesign.Palette.inkInverse)
                                    .padding(.horizontal, 5)
                                    .frame(minWidth: 16, minHeight: 16)
                                    .background(Capsule().fill(NativeDesign.Palette.danger))
                                    .offset(x: 11, y: -5)
                            }
                        }
                        Text(tab.title())
                            .font(.system(size: 10.5, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                    }
                    .foregroundStyle(
                        isSelected
                            ? NativeDesign.Palette.inkPrimary
                            : NativeDesign.Palette.inkTertiary
                    )
                    .frame(maxWidth: .infinity, minHeight: NativeDesign.Layout.compactTabBarHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityLabel(tab.title())
            }
        }
        .padding(.horizontal, NativeDesign.Spacing.xs)
        .padding(.top, 4)
        .background(NativeDesign.Palette.chromeSurface.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) {
            Rectangle()
                .fill(NativeDesign.Palette.hairline)
                .frame(height: 1)
        }
    }
}

// MARK: - Semantic Notice Banner

/// 克制的语义提示条：统一用于报错、权限提醒、离线提示与操作完成反馈。
public struct NativeNoticeBanner: View {
    public enum Tone: Sendable, Hashable {
        case info
        case success
        case warning
        case danger

        var iconName: String {
            switch self {
            case .info: return "info.circle.fill"
            case .success: return "checkmark.circle.fill"
            case .warning: return "exclamationmark.triangle.fill"
            case .danger: return "exclamationmark.octagon.fill"
            }
        }

        var foreground: Color {
            switch self {
            case .info: return NativeDesign.Palette.info
            case .success: return NativeDesign.Palette.success
            case .warning: return NativeDesign.Palette.warning
            case .danger: return NativeDesign.Palette.danger
            }
        }

        var background: Color {
            switch self {
            case .info: return NativeDesign.Palette.infoTint
            case .success: return NativeDesign.Palette.successTint
            case .warning: return NativeDesign.Palette.warningTint
            case .danger: return NativeDesign.Palette.dangerTint
            }
        }
    }

    public let tone: Tone
    public let title: String?
    public let message: String
    public let actionTitle: String?
    public let onAction: (() -> Void)?
    public let onDismiss: (() -> Void)?

    public init(
        tone: Tone,
        title: String? = nil,
        message: String,
        actionTitle: String? = nil,
        onAction: (() -> Void)? = nil,
        onDismiss: (() -> Void)? = nil
    ) {
        self.tone = tone
        self.title = title
        self.message = message
        self.actionTitle = actionTitle
        self.onAction = onAction
        self.onDismiss = onDismiss
    }

    public var body: some View {
        HStack(alignment: .top, spacing: NativeDesign.Spacing.sm) {
            Image(systemName: tone.iconName)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(tone.foreground)
                .padding(.top, 1)

            VStack(alignment: .leading, spacing: 3) {
                if let title, !title.isEmpty {
                    Text(title)
                        .font(NativeDesign.Typography.rowTitle)
                        .foregroundStyle(NativeDesign.Palette.inkPrimary)
                }
                Text(message)
                    .font(NativeDesign.Typography.meta)
                    .foregroundStyle(
                        title == nil ? NativeDesign.Palette.inkPrimary : NativeDesign.Palette.inkSecondary
                    )
                    .fixedSize(horizontal: false, vertical: true)

                if let actionTitle, let onAction {
                    Button(actionTitle, action: onAction)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(tone.foreground)
                        .padding(.top, 4)
                }
            }

            Spacer(minLength: 0)

            if let onDismiss {
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(NativeDesign.Palette.inkTertiary)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, NativeDesign.Spacing.sm)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NativeDesign.Radius.control, style: .continuous)
                .fill(tone.background)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NativeDesign.Radius.control, style: .continuous)
                .strokeBorder(tone.foreground.opacity(0.22), lineWidth: 1)
        )
    }
}

// MARK: - Status Pill

/// 紧凑语义状态胶囊（用于主机权限、连接态、运行态等小标）。
public struct NativeStatusPill: View {
    public enum Tone: Sendable, Hashable {
        case neutral
        case success
        case warning
        case danger
        case info

        var foreground: Color {
            switch self {
            case .neutral: return NativeDesign.Palette.inkSecondary
            case .success: return NativeDesign.Palette.success
            case .warning: return NativeDesign.Palette.warning
            case .danger: return NativeDesign.Palette.danger
            case .info: return NativeDesign.Palette.info
            }
        }

        var background: Color {
            switch self {
            case .neutral: return NativeDesign.Palette.tertiarySurface
            case .success: return NativeDesign.Palette.successTint
            case .warning: return NativeDesign.Palette.warningTint
            case .danger: return NativeDesign.Palette.dangerTint
            case .info: return NativeDesign.Palette.infoTint
            }
        }
    }

    public let text: String
    public let tone: Tone
    public let dot: Bool

    public init(_ text: String, tone: Tone = .neutral, dot: Bool = true) {
        self.text = text
        self.tone = tone
        self.dot = dot
    }

    public var body: some View {
        HStack(spacing: 5) {
            if dot {
                Circle()
                    .fill(tone.foreground)
                    .frame(width: 6, height: 6)
            }
            Text(text)
                .font(NativeDesign.Typography.micro)
                .foregroundStyle(tone.foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Capsule().fill(tone.background))
    }
}

// MARK: - Empty State & Loading Skeletons

/// 通透留白空状态：一句直白结果 + 可选下一步操作，不堆砌口号与冗余装饰。
public struct NativeEmptyState: View {
    public let systemImage: String
    public let title: String
    public let message: String?
    public let actionTitle: String?
    public let onAction: (() -> Void)?

    public init(
        systemImage: String,
        title: String,
        message: String? = nil,
        actionTitle: String? = nil,
        onAction: (() -> Void)? = nil
    ) {
        self.systemImage = systemImage
        self.title = title
        self.message = message
        self.actionTitle = actionTitle
        self.onAction = onAction
    }

    public var body: some View {
        VStack(spacing: NativeDesign.Spacing.sm) {
            Image(systemName: systemImage)
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(NativeDesign.Palette.inkSecondary)
                .frame(width: 52, height: 52)
                .background(
                    Circle()
                        .fill(NativeDesign.Palette.secondarySurface)
                )
                .overlay(
                    Circle()
                        .strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1)
                )

            Text(title)
                .font(NativeDesign.Typography.sectionTitle)
                .foregroundStyle(NativeDesign.Palette.inkPrimary)
                .multilineTextAlignment(.center)

            if let message, !message.isEmpty {
                Text(message)
                    .font(NativeDesign.Typography.bodyCompact)
                    .foregroundStyle(NativeDesign.Palette.inkSecondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 300)
            }

            if let actionTitle, let onAction {
                Button(action: onAction) {
                    Text(actionTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NativeDesign.Palette.inkInverse)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 10)
                        .background(
                            Capsule().fill(NativeDesign.Palette.accentPrimary)
                        )
                }
                .buttonStyle(TactileButtonStyle())
                .padding(.top, 4)
            }
        }
        .padding(.horizontal, NativeDesign.Spacing.lg)
        .padding(.vertical, NativeDesign.Spacing.xxl)
        .frame(maxWidth: .infinity)
    }
}

/// 柔和脉冲占位条（遵循系统减弱动态效果设置）。
public struct NativeSkeletonBlock: View {
    public let width: CGFloat?
    public let height: CGFloat
    public let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    public init(width: CGFloat? = nil, height: CGFloat = 12, cornerRadius: CGFloat = 6) {
        self.width = width
        self.height = height
        self.cornerRadius = cornerRadius
    }

    public var body: some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .fill(NativeDesign.Palette.tertiarySurface)
            .opacity(reduceMotion ? 0.85 : (pulse ? 0.45 : 0.92))
            .frame(maxWidth: width == nil ? .infinity : width, minHeight: height, maxHeight: height)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                    pulse = true
                }
            }
    }
}

/// 聊天流与列表首屏加载骨架：保持与真实消息一致的视觉节奏，不闪烁跳动。
public struct NativeConversationSkeleton: View {
    public let rows: Int

    public init(rows: Int = 4) {
        self.rows = max(1, rows)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: NativeDesign.Spacing.lg) {
            ForEach(0..<rows, id: \.self) { index in
                if index.isMultiple(of: 2) {
                    HStack(alignment: .top, spacing: NativeDesign.Spacing.sm) {
                        NativeSkeletonBlock(width: 28, height: 28, cornerRadius: 14)
                        VStack(alignment: .leading, spacing: 8) {
                            NativeSkeletonBlock(width: 96, height: 11, cornerRadius: 5)
                            NativeSkeletonBlock(height: 13, cornerRadius: 6)
                            NativeSkeletonBlock(width: 210, height: 13, cornerRadius: 6)
                        }
                    }
                } else {
                    HStack {
                        Spacer(minLength: 64)
                        VStack(alignment: .trailing, spacing: 6) {
                            NativeSkeletonBlock(width: 190, height: 14, cornerRadius: 7)
                            NativeSkeletonBlock(width: 120, height: 14, cornerRadius: 7)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(
                            RoundedRectangle(cornerRadius: NativeDesign.Radius.bubble, style: .continuous)
                                .fill(NativeDesign.Palette.userBubbleFill.opacity(0.65))
                        )
                    }
                }
            }
        }
        .padding(.horizontal, NativeDesign.Spacing.md)
        .padding(.vertical, NativeDesign.Spacing.md)
        .accessibilityHidden(true)
    }
}

// MARK: - Surface & Component Modifiers

private struct NativeHairlineStrokeModifier: ViewModifier {
    @Environment(\.displayScale) private var displayScale
    let cornerRadius: CGFloat
    let color: Color

    func body(content: Content) -> some View {
        let lineWidth = max(1.0 / max(displayScale, 1.0), 0.75)
        content.overlay(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(color, lineWidth: lineWidth)
        )
    }
}

private struct NativeComposerSurfaceModifier: ViewModifier {
    let isFocused: Bool
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(NativeDesign.Palette.elevatedSurface)
                    .shadow(color: NativeDesign.Palette.shadowContact, radius: 2, x: 0, y: 1)
                    .shadow(
                        color: NativeDesign.Palette.shadowAmbient.opacity(isFocused ? 1.25 : 0.85),
                        radius: isFocused ? 14 : 9,
                        x: 0,
                        y: isFocused ? 5 : 3
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        isFocused ? NativeDesign.Palette.focusHairline : NativeDesign.Palette.strongHairline,
                        lineWidth: 1
                    )
            )
    }
}

public extension View {
    /// 主阅读画布背景（浅色纯白 `#FFFFFF` / 暗色 `#141415`）。
    func nativeCanvasBackground() -> some View {
        background(NativeDesign.Palette.canvas.ignoresSafeArea())
    }

    /// 侧栏/顶栏/底栏柔和微灰背景（浅色 `#F7F7F8` / 暗色 `#19191B`）。
    func nativeChromeBackground() -> some View {
        background(NativeDesign.Palette.chromeSurface.ignoresSafeArea())
    }

    /// 建筑丝线描边。
    func nativeHairlineBorder(
        cornerRadius: CGFloat = NativeDesign.Radius.card,
        strong: Bool = false
    ) -> some View {
        modifier(
            NativeHairlineStrokeModifier(
                cornerRadius: cornerRadius,
                color: strong ? NativeDesign.Palette.strongHairline : NativeDesign.Palette.hairline
            )
        )
    }

    /// 克制的建筑白信息容器（用于设置项、状态卡与独立浮层，避免厚阴影叠框）。
    func nativeArchitecturalCard(
        cornerRadius: CGFloat = NativeDesign.Radius.card,
        elevated: Bool = false
    ) -> some View {
        background(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(elevated ? NativeDesign.Palette.elevatedSurface : NativeDesign.Palette.secondarySurface)
        )
        .nativeHairlineBorder(cornerRadius: cornerRadius)
    }

    /// 整页材质焦点输入框容器（纯白表面 + 精致描边 + 双层柔光影）。
    func nativeComposerSurface(
        isFocused: Bool,
        cornerRadius: CGFloat = NativeDesign.Radius.composer
    ) -> some View {
        modifier(NativeComposerSurfaceModifier(isFocused: isFocused, cornerRadius: cornerRadius))
    }

    /// 用户消息气泡修饰符（浅色中性微灰 `#F2F3F5` + 极轻边；暗色 `#2F313A` + 细边）。
    func nativeUserMessageBubble(cornerRadius: CGFloat = NativeDesign.Radius.bubble) -> some View {
        background(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(NativeDesign.Palette.userBubbleFill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(NativeDesign.Palette.userBubbleBorder, lineWidth: 1)
        )
        .foregroundStyle(NativeDesign.Palette.userBubbleInk)
    }

    /// AI / 成员消息表面：浅色模式在纯白画布上保持无盒通透，暗色模式轻盈分离。
    func nativeAssistantMessageSurface(cornerRadius: CGFloat = NativeDesign.Radius.card) -> some View {
        background(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(NativeDesign.Palette.assistantSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(NativeDesign.Palette.assistantBorder, lineWidth: 1)
        )
        .foregroundStyle(NativeDesign.Palette.inkPrimary)
    }

    /// iPad 与宽屏可读列宽限制，保持居中呼吸感。
    func nativeReadableColumn(maxWidth: CGFloat = NativeDesign.Layout.readableColumnMaxWidth) -> some View {
        frame(maxWidth: maxWidth).frame(maxWidth: .infinity)
    }
}

// MARK: - Platform Color Initializers

#if canImport(UIKit)
private extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat) {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b, alpha: alpha)
    }
}
#elseif canImport(AppKit)
private extension NSColor {
    convenience init(hex: UInt32, alpha: CGFloat) {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        self.init(srgbRed: r, green: g, blue: b, alpha: alpha)
    }
}
#else
private extension Color {
    init(hex: UInt32, alpha: Double) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}
#endif
