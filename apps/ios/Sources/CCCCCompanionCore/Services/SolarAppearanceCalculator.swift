import Foundation

/// iOS 伴侣端外观模式：默认按设备当前所在地区的真实日出/日落自动切换，亦支持跟随系统或手动固定。
public enum CompanionAppearanceMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case solarAuto = "solar_auto"
    case system = "system"
    case light = "light"
    case dark = "dark"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .solarAuto: return L10n.t("appearance.solar_auto")
        case .system: return L10n.t("appearance.system")
        case .light: return L10n.t("appearance.light")
        case .dark: return L10n.t("appearance.dark")
        }
    }

    public var systemImage: String {
        switch self {
        case .solarAuto: return "sun.horizon"
        case .system: return "circle.lefthalf.filled"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }

    /// 与 Web 端 `Theme`（`"light" | "dark" | "system" | "solar"`）对齐的双向同步字符串。
    public var webThemeMode: String {
        switch self {
        case .solarAuto: return "solar"
        case .system: return "system"
        case .light: return "light"
        case .dark: return "dark"
        }
    }

    /// 从 Web 端发送的主题模式字符串解析为原生 `CompanionAppearanceMode`。
    public init?(webThemeMode: String) {
        switch webThemeMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "solar", "solar_auto":
            self = .solarAuto
        case "system":
            self = .system
        case "light":
            self = .light
        case "dark":
            self = .dark
        default:
            return nil
        }
    }
}

/// 持久化当前选择的外观模式（默认 `.solarAuto`，免定位权限与网络请求）。
public enum CompanionAppearancePreference {
    private static let defaultsKey = "cccc.companion.appearance.mode"

    public static func current(defaults: UserDefaults = .standard) -> CompanionAppearanceMode {
        if let raw = defaults.string(forKey: defaultsKey),
           let mode = CompanionAppearanceMode(rawValue: raw)
        {
            return mode
        }
        return .solarAuto
    }

    public static func set(_ mode: CompanionAppearanceMode, defaults: UserDefaults = .standard) {
        defaults.set(mode.rawValue, forKey: defaultsKey)
    }
}

/// 独立于 SwiftUI 的深浅色枚举，方便核心层单测与 WKWebView JS 桥接。
public enum SolarColorScheme: String, Sendable, Equatable {
    case light
    case dark
}

/// 由 IANA 时区映射或经度估算得到的参考地区坐标（零 GPS 定位权限）。
public struct SolarLocation: Sendable, Equatable {
    public let latitude: Double
    public let longitude: Double
    public let regionNameEn: String?
    public let regionNameZh: String?
    public let regionNameJa: String?
    public let isEstimatedFallback: Bool

    public init(
        latitude: Double,
        longitude: Double,
        regionNameEn: String? = nil,
        regionNameZh: String? = nil,
        regionNameJa: String? = nil,
        isEstimatedFallback: Bool = false
    ) {
        self.latitude = latitude
        self.longitude = longitude
        self.regionNameEn = regionNameEn
        self.regionNameZh = regionNameZh
        self.regionNameJa = regionNameJa
        self.isEstimatedFallback = isEstimatedFallback
    }

    public func localizedRegionName(for language: CompanionLanguage = CompanionLanguagePreference.current()) -> String? {
        switch language.resolved {
        case .zhHans: return regionNameZh ?? regionNameEn
        case .ja: return regionNameJa ?? regionNameEn
        case .en: return regionNameEn
        }
    }
}

/// 指定时刻在用户所在地区的日出/日落与深浅色计算结果。
public struct SolarSchedule: Sendable, Equatable {
    public let location: SolarLocation
    public let timeZoneIdentifier: String
    public let sunrise: Date?
    public let sunset: Date?
    public let isDark: Bool
    public let nextTransitionDate: Date?

    public var resolvedScheme: SolarColorScheme {
        isDark ? .dark : .light
    }

    public init(
        location: SolarLocation,
        timeZoneIdentifier: String,
        sunrise: Date?,
        sunset: Date?,
        isDark: Bool,
        nextTransitionDate: Date?
    ) {
        self.location = location
        self.timeZoneIdentifier = timeZoneIdentifier
        self.sunrise = sunrise
        self.sunset = sunset
        self.isDark = isDark
        self.nextTransitionDate = nextTransitionDate
    }
}

/// 零依赖、免定位权限、零网络请求的地区日出日落计算器：
/// - 通过 `TimeZone.identifier` 查内置全球主要城市经纬度表；
/// - 未知时区按当前 GMT 偏移量估算经度（`offsetHours * 15°`）+ 半球默认纬度兜底；
/// - 使用标准 NOAA 太阳高度角公式（天顶角 90.833°，含大气折射与太阳视半径）计算当日日出/日落与下次切换时刻。
public enum SolarAppearanceCalculator {
    /// 太阳中心地平线天顶角（90° + 0.833° 大气折射与太阳视半径）
    private static let officialZenithDegrees = 90.833

    /// 根据当前时间与时区计算地区日出日落、是否黑夜以及下一次切换时刻。
    public static func schedule(
        for date: Date = Date(),
        timeZone: TimeZone = .current
    ) -> SolarSchedule {
        let location = resolveLocation(for: timeZone, at: date)
        let today = solarTimes(forLocalDayContaining: date, location: location, timeZone: timeZone)

        let isDark: Bool
        let nextTransition: Date?

        switch today {
        case .regular(let sunrise, let sunset):
            if date < sunrise {
                isDark = true
                nextTransition = sunrise
            } else if date < sunset {
                isDark = false
                nextTransition = sunset
            } else {
                isDark = true
                nextTransition = nextDaySunrise(after: date, location: location, timeZone: timeZone)
            }
            return SolarSchedule(
                location: location,
                timeZoneIdentifier: timeZone.identifier,
                sunrise: sunrise,
                sunset: sunset,
                isDark: isDark,
                nextTransitionDate: nextTransition
            )

        case .polarDay:
            return SolarSchedule(
                location: location,
                timeZoneIdentifier: timeZone.identifier,
                sunrise: nil,
                sunset: nil,
                isDark: false,
                nextTransitionDate: nextLocalMidnightCheck(after: date, timeZone: timeZone)
            )

        case .polarNight:
            return SolarSchedule(
                location: location,
                timeZoneIdentifier: timeZone.identifier,
                sunrise: nil,
                sunset: nil,
                isDark: true,
                nextTransitionDate: nextLocalMidnightCheck(after: date, timeZone: timeZone)
            )
        }
    }

    /// 便捷方法：根据外观模式计算需要强制指定的颜色模式（`.system` 返回 `nil`）。
    public static func resolvedScheme(
        mode: CompanionAppearanceMode,
        at date: Date = Date(),
        timeZone: TimeZone = .current
    ) -> SolarColorScheme? {
        switch mode {
        case .solarAuto:
            return schedule(for: date, timeZone: timeZone).resolvedScheme
        case .system:
            return nil
        case .light:
            return .light
        case .dark:
            return .dark
        }
    }

    /// 将 IANA 时区解析为参考经纬度；未命中城市表时按 GMT 偏移量估算经度并给出合理默认纬度。
    public static func resolveLocation(for timeZone: TimeZone, at date: Date = Date()) -> SolarLocation {
        let identifier = timeZone.identifier
        if let entry = cityCoordinates[identifier] {
            return SolarLocation(
                latitude: entry.lat,
                longitude: entry.lon,
                regionNameEn: entry.en,
                regionNameZh: entry.zh,
                regionNameJa: entry.ja,
                isEstimatedFallback: false
            )
        }

        let offsetHours = Double(timeZone.secondsFromGMT(for: date)) / 3600.0
        let estimatedLon = max(-180.0, min(180.0, offsetHours * 15.0))
        let isSouthern = identifier.hasPrefix("Australia/")
            || identifier.hasPrefix("Antarctica/")
            || identifier == "Pacific/Auckland"
            || identifier == "Pacific/Fiji"
        let defaultLat = isSouthern ? -30.0 : 35.0

        let fallbackCity = identifier.split(separator: "/").last
            .map { String($0).replacingOccurrences(of: "_", with: " ") }
        return SolarLocation(
            latitude: defaultLat,
            longitude: estimatedLon,
            regionNameEn: fallbackCity,
            regionNameZh: fallbackCity,
            regionNameJa: fallbackCity,
            isEstimatedFallback: true
        )
    }

    // MARK: - NOAA Solar Algorithm

    private enum DaySolarResult {
        case regular(sunrise: Date, sunset: Date)
        case polarDay
        case polarNight
    }

    private static func solarTimes(
        forLocalDayContaining date: Date,
        location: SolarLocation,
        timeZone: TimeZone
    ) -> DaySolarResult {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let comps = calendar.dateComponents([.year, .month, .day], from: date)
        guard let year = comps.year, let month = comps.month, let day = comps.day else {
            return .polarDay
        }

        // 以当地该日历日的 00:00 UTC 基准构造儒略日，再经由当地经度精确定位太阳中天
        var utcCalendar = Calendar(identifier: .gregorian)
        utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
        guard let utcMidnight = utcCalendar.date(
            from: DateComponents(year: year, month: month, day: day, hour: 0, minute: 0, second: 0)
        ) else {
            return .polarDay
        }

        // 用当地近似正午时刻的儒略日（UTC 12:00 - longitude/15h）计算赤纬与均时差，消除跨日漂移
        let approxLocalNoonUTC = utcMidnight.addingTimeInterval((12.0 - location.longitude / 15.0) * 3600.0)
        let jd = julianDay(from: approxLocalNoonUTC)
        let t = (jd - 2451545.0) / 36525.0

        // 太阳几何平黄经 L0（度）与平近点角 M（度）
        let l0 = normalizeDegrees(280.46646 + t * (36000.76983 + 0.0003032 * t))
        let m = 357.52911 + t * (35999.05029 - 0.0001537 * t)
        let e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)

        let mRad = degToRad(m)
        let c = sin(mRad) * (1.914602 - t * (0.004817 + 0.000014 * t))
            + sin(2.0 * mRad) * (0.019993 - 0.000101 * t)
            + sin(3.0 * mRad) * 0.000289

        let trueLong = l0 + c
        let omega = 125.04 - 1934.136 * t
        let apparentLong = trueLong - 0.00569 - 0.00478 * sin(degToRad(omega))

        let meanObliq = 23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0
        let obliqCorr = meanObliq + 0.00256 * cos(degToRad(omega))

        let declRad = asin(sin(degToRad(obliqCorr)) * sin(degToRad(apparentLong)))

        // 均时差（分钟）
        let y = pow(tan(degToRad(obliqCorr / 2.0)), 2.0)
        let l0Rad = degToRad(l0)
        let eqTime = 4.0 * radToDeg(
            y * sin(2.0 * l0Rad)
                - 2.0 * e * sin(mRad)
                + 4.0 * e * y * sin(mRad) * cos(2.0 * l0Rad)
                - 0.5 * y * y * sin(4.0 * l0Rad)
                - 1.25 * e * e * sin(2.0 * mRad)
        )

        // 日出日落时角（cosHA）
        let latRad = degToRad(location.latitude)
        let zenithRad = degToRad(officialZenithDegrees)
        let cosHA = (cos(zenithRad) / (cos(latRad) * cos(declRad))) - tan(latRad) * tan(declRad)

        if cosHA < -1.0 {
            return .polarDay
        }
        if cosHA > 1.0 {
            return .polarNight
        }

        let haDeg = radToDeg(acos(cosHA))
        let solarNoonUTCMinutes = 720.0 - 4.0 * location.longitude - eqTime
        let sunriseUTCMinutes = solarNoonUTCMinutes - 4.0 * haDeg
        let sunsetUTCMinutes = solarNoonUTCMinutes + 4.0 * haDeg

        let sunrise = utcMidnight.addingTimeInterval(sunriseUTCMinutes * 60.0)
        let sunset = utcMidnight.addingTimeInterval(sunsetUTCMinutes * 60.0)
        return .regular(sunrise: sunrise, sunset: sunset)
    }

    private static func nextDaySunrise(
        after date: Date,
        location: SolarLocation,
        timeZone: TimeZone
    ) -> Date? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard let tomorrow = calendar.date(byAdding: .day, value: 1, to: date) else {
            return nil
        }
        switch solarTimes(forLocalDayContaining: tomorrow, location: location, timeZone: timeZone) {
        case .regular(let sunrise, _):
            return sunrise
        case .polarDay, .polarNight:
            return nextLocalMidnightCheck(after: date, timeZone: timeZone)
        }
    }

    private static func nextLocalMidnightCheck(after date: Date, timeZone: TimeZone) -> Date? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard let nextDay = calendar.date(byAdding: .day, value: 1, to: date) else {
            return nil
        }
        let startOfNextDay = calendar.startOfDay(for: nextDay)
        return startOfNextDay.addingTimeInterval(300)
    }

    private static func julianDay(from date: Date) -> Double {
        (date.timeIntervalSince1970 / 86400.0) + 2440587.5
    }

    private static func degToRad(_ deg: Double) -> Double {
        deg * .pi / 180.0
    }

    private static func radToDeg(_ rad: Double) -> Double {
        rad * 180.0 / .pi
    }

    private static func normalizeDegrees(_ deg: Double) -> Double {
        let mod = deg.truncatingRemainder(dividingBy: 360.0)
        return mod < 0 ? mod + 360.0 : mod
    }

    // MARK: - Built-in IANA City Coordinate Table

    private struct CityCoord: Sendable {
        let lat: Double
        let lon: Double
        let en: String
        let zh: String
        let ja: String
    }

    private static let cityCoordinates: [String: CityCoord] = [
        // Greater China
        "Asia/Shanghai": CityCoord(lat: 31.2304, lon: 121.4737, en: "Shanghai", zh: "上海", ja: "上海"),
        "Asia/Chongqing": CityCoord(lat: 29.5630, lon: 106.5516, en: "Chongqing", zh: "重庆", ja: "重慶"),
        "Asia/Chungking": CityCoord(lat: 29.5630, lon: 106.5516, en: "Chongqing", zh: "重庆", ja: "重慶"),
        "Asia/Harbin": CityCoord(lat: 45.8038, lon: 126.5349, en: "Harbin", zh: "哈尔滨", ja: "ハルビン"),
        "Asia/Urumqi": CityCoord(lat: 43.8256, lon: 87.6168, en: "Urumqi", zh: "乌鲁木齐", ja: "ウルムチ"),
        "Asia/Kashgar": CityCoord(lat: 39.4677, lon: 75.9898, en: "Kashgar", zh: "喀什", ja: "カシュガル"),
        "Asia/Hong_Kong": CityCoord(lat: 22.3193, lon: 114.1694, en: "Hong Kong", zh: "香港", ja: "香港"),
        "Asia/Macau": CityCoord(lat: 22.1987, lon: 113.5439, en: "Macau", zh: "澳门", ja: "マカオ"),
        "Asia/Taipei": CityCoord(lat: 25.0330, lon: 121.5654, en: "Taipei", zh: "台北", ja: "台北"),

        // East, Southeast & South Asia + Middle East
        "Asia/Tokyo": CityCoord(lat: 35.6762, lon: 139.6503, en: "Tokyo", zh: "东京", ja: "東京"),
        "Asia/Seoul": CityCoord(lat: 37.5665, lon: 126.9780, en: "Seoul", zh: "首尔", ja: "ソウル"),
        "Asia/Singapore": CityCoord(lat: 1.3521, lon: 103.8198, en: "Singapore", zh: "新加坡", ja: "シンガポール"),
        "Asia/Bangkok": CityCoord(lat: 13.7563, lon: 100.5018, en: "Bangkok", zh: "曼谷", ja: "バンコク"),
        "Asia/Ho_Chi_Minh": CityCoord(lat: 10.8231, lon: 106.6297, en: "Ho Chi Minh", zh: "胡志明市", ja: "ホーチミン"),
        "Asia/Saigon": CityCoord(lat: 10.8231, lon: 106.6297, en: "Ho Chi Minh", zh: "胡志明市", ja: "ホーチミン"),
        "Asia/Jakarta": CityCoord(lat: -6.2088, lon: 106.8456, en: "Jakarta", zh: "雅加达", ja: "ジャカルタ"),
        "Asia/Kuala_Lumpur": CityCoord(lat: 3.1390, lon: 101.6869, en: "Kuala Lumpur", zh: "吉隆坡", ja: "クアラルンプール"),
        "Asia/Manila": CityCoord(lat: 14.5995, lon: 120.9842, en: "Manila", zh: "马尼拉", ja: "マニラ"),
        "Asia/Kolkata": CityCoord(lat: 22.5726, lon: 88.3639, en: "Kolkata", zh: "加尔各答", ja: "コルカタ"),
        "Asia/Calcutta": CityCoord(lat: 22.5726, lon: 88.3639, en: "Kolkata", zh: "加尔各答", ja: "コルカタ"),
        "Asia/Dubai": CityCoord(lat: 25.2048, lon: 55.2708, en: "Dubai", zh: "迪拜", ja: "ドバイ"),
        "Asia/Riyadh": CityCoord(lat: 24.7136, lon: 46.6753, en: "Riyadh", zh: "利雅得", ja: "リヤド"),
        "Asia/Jerusalem": CityCoord(lat: 31.7683, lon: 35.2137, en: "Jerusalem", zh: "耶路撒冷", ja: "エルサレム"),
        "Asia/Tehran": CityCoord(lat: 35.6892, lon: 51.3890, en: "Tehran", zh: "德黑兰", ja: "テヘラン"),
        "Asia/Karachi": CityCoord(lat: 24.8607, lon: 67.0011, en: "Karachi", zh: "卡拉奇", ja: "カラチ"),
        "Asia/Dhaka": CityCoord(lat: 23.8103, lon: 90.4125, en: "Dhaka", zh: "达卡", ja: "ダッカ"),
        "Asia/Almaty": CityCoord(lat: 43.2220, lon: 76.8512, en: "Almaty", zh: "阿拉木图", ja: "アルマトイ"),

        // Europe
        "Europe/London": CityCoord(lat: 51.5074, lon: -0.1278, en: "London", zh: "伦敦", ja: "ロンドン"),
        "Europe/Paris": CityCoord(lat: 48.8566, lon: 2.3522, en: "Paris", zh: "巴黎", ja: "パリ"),
        "Europe/Berlin": CityCoord(lat: 52.5200, lon: 13.4050, en: "Berlin", zh: "柏林", ja: "ベルリン"),
        "Europe/Amsterdam": CityCoord(lat: 52.3676, lon: 4.9041, en: "Amsterdam", zh: "阿姆斯特丹", ja: "アムステルダム"),
        "Europe/Zurich": CityCoord(lat: 47.3769, lon: 8.5417, en: "Zurich", zh: "苏黎世", ja: "チューリッヒ"),
        "Europe/Madrid": CityCoord(lat: 40.4168, lon: -3.7038, en: "Madrid", zh: "马德里", ja: "マドリード"),
        "Europe/Rome": CityCoord(lat: 41.9028, lon: 12.4964, en: "Rome", zh: "罗马", ja: "ローマ"),
        "Europe/Vienna": CityCoord(lat: 48.2082, lon: 16.3738, en: "Vienna", zh: "维也纳", ja: "ウィーン"),
        "Europe/Stockholm": CityCoord(lat: 59.3293, lon: 18.0686, en: "Stockholm", zh: "斯德哥尔摩", ja: "ストックホルム"),
        "Europe/Oslo": CityCoord(lat: 59.9139, lon: 10.7522, en: "Oslo", zh: "奥斯陆", ja: "オスロ"),
        "Europe/Copenhagen": CityCoord(lat: 55.6761, lon: 12.5683, en: "Copenhagen", zh: "哥本哈根", ja: "コペンハーゲン"),
        "Europe/Helsinki": CityCoord(lat: 60.1699, lon: 24.9384, en: "Helsinki", zh: "赫尔辛基", ja: "ヘルシンキ"),
        "Europe/Dublin": CityCoord(lat: 53.3498, lon: -6.2603, en: "Dublin", zh: "都柏林", ja: "ダブリン"),
        "Europe/Lisbon": CityCoord(lat: 38.7223, lon: -9.1393, en: "Lisbon", zh: "里斯本", ja: "リスボン"),
        "Europe/Warsaw": CityCoord(lat: 52.2297, lon: 21.0122, en: "Warsaw", zh: "华沙", ja: "ワルシャワ"),
        "Europe/Prague": CityCoord(lat: 50.0755, lon: 14.4378, en: "Prague", zh: "布拉格", ja: "プラハ"),
        "Europe/Athens": CityCoord(lat: 37.9838, lon: 23.7275, en: "Athens", zh: "雅典", ja: "アテネ"),
        "Europe/Istanbul": CityCoord(lat: 41.0082, lon: 28.9784, en: "Istanbul", zh: "伊斯坦布尔", ja: "イスタンブール"),
        "Europe/Moscow": CityCoord(lat: 55.7558, lon: 37.6173, en: "Moscow", zh: "莫斯科", ja: "モスクワ"),
        "Europe/Kyiv": CityCoord(lat: 50.4501, lon: 30.5234, en: "Kyiv", zh: "基辅", ja: "キーウ"),
        "Europe/Kiev": CityCoord(lat: 50.4501, lon: 30.5234, en: "Kyiv", zh: "基辅", ja: "キーウ"),
        "Atlantic/Reykjavik": CityCoord(lat: 64.1466, lon: -21.9426, en: "Reykjavik", zh: "雷克雅未克", ja: "レイキャビク"),

        // Americas
        "America/New_York": CityCoord(lat: 40.7128, lon: -74.0060, en: "New York", zh: "纽约", ja: "ニューヨーク"),
        "America/Chicago": CityCoord(lat: 41.8781, lon: -87.6298, en: "Chicago", zh: "芝加哥", ja: "シカゴ"),
        "America/Denver": CityCoord(lat: 39.7392, lon: -104.9903, en: "Denver", zh: "丹佛", ja: "デンバー"),
        "America/Phoenix": CityCoord(lat: 33.4484, lon: -112.0740, en: "Phoenix", zh: "菲尼克斯", ja: "フェニックス"),
        "America/Los_Angeles": CityCoord(lat: 34.0522, lon: -118.2437, en: "Los Angeles", zh: "洛杉矶", ja: "ロサンゼルス"),
        "America/Vancouver": CityCoord(lat: 49.2827, lon: -123.1207, en: "Vancouver", zh: "温哥华", ja: "バンクーバー"),
        "America/Toronto": CityCoord(lat: 43.6532, lon: -79.3832, en: "Toronto", zh: "多伦多", ja: "トロント"),
        "America/Montreal": CityCoord(lat: 45.5017, lon: -73.5673, en: "Montreal", zh: "蒙特利尔", ja: "モントリオール"),
        "America/Anchorage": CityCoord(lat: 61.2181, lon: -149.9003, en: "Anchorage", zh: "安克雷奇", ja: "アンカレッジ"),
        "Pacific/Honolulu": CityCoord(lat: 21.3069, lon: -157.8583, en: "Honolulu", zh: "檀香山", ja: "ホノルル"),
        "America/Mexico_City": CityCoord(lat: 19.4326, lon: -99.1332, en: "Mexico City", zh: "墨西哥城", ja: "メキシコシティ"),
        "America/Sao_Paulo": CityCoord(lat: -23.5505, lon: -46.6333, en: "Sao Paulo", zh: "圣保罗", ja: "サンパウロ"),
        "America/Buenos_Aires": CityCoord(lat: -34.6037, lon: -58.3816, en: "Buenos Aires", zh: "布宜诺斯艾利斯", ja: "ブエノスアイレス"),
        "America/Argentina/Buenos_Aires": CityCoord(lat: -34.6037, lon: -58.3816, en: "Buenos Aires", zh: "布宜诺斯艾利斯", ja: "ブエノスアイレス"),
        "America/Santiago": CityCoord(lat: -33.4489, lon: -70.6693, en: "Santiago", zh: "圣地亚哥", ja: "サンティアゴ"),
        "America/Bogota": CityCoord(lat: 4.7110, lon: -74.0721, en: "Bogota", zh: "波哥大", ja: "ボゴタ"),
        "America/Lima": CityCoord(lat: -12.0464, lon: -77.0428, en: "Lima", zh: "利马", ja: "リマ"),

        // Oceania & Africa
        "Australia/Sydney": CityCoord(lat: -33.8688, lon: 151.2093, en: "Sydney", zh: "悉尼", ja: "シドニー"),
        "Australia/Melbourne": CityCoord(lat: -37.8136, lon: 144.9631, en: "Melbourne", zh: "墨尔本", ja: "メルボルン"),
        "Australia/Brisbane": CityCoord(lat: -27.4698, lon: 153.0251, en: "Brisbane", zh: "布里斯班", ja: "ブリスベン"),
        "Australia/Perth": CityCoord(lat: -31.9505, lon: 115.8605, en: "Perth", zh: "珀斯", ja: "パース"),
        "Australia/Adelaide": CityCoord(lat: -34.9285, lon: 138.6007, en: "Adelaide", zh: "阿德莱德", ja: "アデレード"),
        "Pacific/Auckland": CityCoord(lat: -36.8485, lon: 174.7633, en: "Auckland", zh: "奥克兰", ja: "オークランド"),
        "Africa/Cairo": CityCoord(lat: 30.0444, lon: 31.2357, en: "Cairo", zh: "开罗", ja: "カイロ"),
        "Africa/Johannesburg": CityCoord(lat: -26.2041, lon: 28.0473, en: "Johannesburg", zh: "约翰内斯堡", ja: "ヨハネスブルグ"),
        "Africa/Lagos": CityCoord(lat: 6.5244, lon: 3.3792, en: "Lagos", zh: "拉各斯", ja: "ラゴス"),
        "Africa/Nairobi": CityCoord(lat: -1.2921, lon: 36.8219, en: "Nairobi", zh: "内罗毕", ja: "ナイロビ"),
        "Africa/Casablanca": CityCoord(lat: 33.5731, lon: -7.5898, en: "Casablanca", zh: "卡萨布兰卡", ja: "カサブランカ"),
    ]
}
