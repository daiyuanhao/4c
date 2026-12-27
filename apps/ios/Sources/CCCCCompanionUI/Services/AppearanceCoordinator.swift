import CCCCCompanionCore
import Foundation
import Observation
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// 外观模式与地区日出日落自动切换协调器：
/// - 默认按用户当前所在时区对应地区的日出/日落自动切换深浅色（零定位权限、零网络请求）；
/// - 监听 `NSSystemTimeZoneDidChange`（出差/改时区即刻重算）、前后台切换校准，以及精确到下一次日出/日落的定时切换（零空轮询）；
/// - 输出统一的 SwiftUI `ColorScheme?`、UIKit `UIUserInterfaceStyle` 与 WebView 宿主主题信号，保证原生壳与内嵌 Web 100% 同帧变色。
@MainActor
@Observable
public final class AppearanceCoordinator {
    public var mode: CompanionAppearanceMode {
        didSet {
            CompanionAppearancePreference.set(mode)
            recalculate()
            scheduleNextTransitionIfNeeded()
        }
    }

    public private(set) var currentSchedule: SolarSchedule

    @ObservationIgnored private var transitionTask: Task<Void, Never>?
    @ObservationIgnored private var timeZoneTask: Task<Void, Never>?
    @ObservationIgnored private var isActive = false

    public init(initialMode: CompanionAppearanceMode? = nil) {
        let resolvedMode = initialMode ?? CompanionAppearancePreference.current()
        self.mode = resolvedMode
        self.currentSchedule = SolarAppearanceCalculator.schedule(for: Date(), timeZone: .autoupdatingCurrent)
    }

    /// 提供给 SwiftUI `.preferredColorScheme(...)` 的目标外观（`.system` 返回 `nil` 交还系统）。
    public var resolvedColorScheme: ColorScheme? {
        switch mode {
        case .solarAuto:
            return currentSchedule.resolvedScheme == .dark ? .dark : .light
        case .system:
            return nil
        case .light:
            return .light
        case .dark:
            return .dark
        }
    }

    /// 供 `WKWebView` 宿主主题桥接使用的解析色值（`"dark"` | `"light"` | `nil`）。
    public var webHostColorScheme: String? {
        switch mode {
        case .solarAuto:
            return currentSchedule.resolvedScheme.rawValue
        case .system:
            return nil
        case .light:
            return SolarColorScheme.light.rawValue
        case .dark:
            return SolarColorScheme.dark.rawValue
        }
    }

    /// 供 `WKWebView` 宿主主题桥接使用的模式名（`"light" | "dark" | "system" | "solar"`）。
    public var webHostThemeMode: String {
        mode.webThemeMode
    }

    #if os(iOS)
    /// 供 `WKWebView.overrideUserInterfaceStyle` 使用的原生 UIKit 样式。
    public var uiUserInterfaceStyle: UIUserInterfaceStyle {
        switch mode {
        case .solarAuto:
            return currentSchedule.resolvedScheme == .dark ? .dark : .light
        case .system:
            return .unspecified
        case .light:
            return .light
        case .dark:
            return .dark
        }
    }
    #endif

    /// 启动时区监听与下一次日出/日落精准定时切换。
    public func start() {
        isActive = true
        recalculate()
        startTimeZoneObserverIfNeeded()
        scheduleNextTransitionIfNeeded()
    }

    /// 回到前台时立刻按当前时间与系统时区重算。
    public func refreshForForeground() {
        isActive = true
        recalculate()
        startTimeZoneObserverIfNeeded()
        scheduleNextTransitionIfNeeded()
    }

    /// 切到后台时暂停定时器，避免无意义后台唤醒。
    public func stop() {
        isActive = false
        transitionTask?.cancel()
        transitionTask = nil
    }

    /// 供设置页「按地区日出日落」下方展示的一行克制参考信息（如 `上海 · 日出 06:51 / 日落 17:02`）。
    public func solarSummaryLine(language: CompanionLanguage) -> String {
        let schedule = currentSchedule
        let region = schedule.location.localizedRegionName(for: language) ?? schedule.timeZoneIdentifier
        guard let sunrise = schedule.sunrise, let sunset = schedule.sunset else {
            return schedule.isDark
                ? L10n.f("appearance.solar_polar_night", region)
                : L10n.f("appearance.solar_polar_day", region)
        }
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: schedule.timeZoneIdentifier) ?? .autoupdatingCurrent
        formatter.dateFormat = "HH:mm"
        return L10n.f(
            "appearance.solar_schedule_hint",
            region,
            formatter.string(from: sunrise),
            formatter.string(from: sunset)
        )
    }

    // MARK: - Internal Scheduling

    private func recalculate() {
        let tz = TimeZone(identifier: TimeZone.autoupdatingCurrent.identifier) ?? TimeZone.current
        currentSchedule = SolarAppearanceCalculator.schedule(for: Date(), timeZone: tz)
    }

    private func startTimeZoneObserverIfNeeded() {
        guard timeZoneTask == nil else { return }
        timeZoneTask = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: .NSSystemTimeZoneDidChange) {
                guard let self else { break }
                self.recalculate()
                self.scheduleNextTransitionIfNeeded()
            }
        }
    }

    private func scheduleNextTransitionIfNeeded() {
        transitionTask?.cancel()
        transitionTask = nil
        guard isActive, mode == .solarAuto, let nextDate = currentSchedule.nextTransitionDate else {
            return
        }
        // 增加 1 秒冗余避免浮点边界提前醒来导致重复触发
        let waitSeconds = max(1.0, nextDate.timeIntervalSinceNow + 1.0)
        transitionTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(waitSeconds))
            guard !Task.isCancelled, let self else { return }
            self.recalculate()
            self.scheduleNextTransitionIfNeeded()
        }
    }
}
