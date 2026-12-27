import type { ResolvedTheme } from "./theme";

export interface SolarCoordinates {
  lat: number;
  lon: number;
}

export interface SolarTimes {
  sunriseMs: number | null;
  sunsetMs: number | null;
  /** 极昼/极夜标记；常规昼夜为 "normal"。 */
  dayType: "normal" | "polar_day" | "polar_night";
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DAY_MS = 86_400_000;
/** 官方日出日落天顶角（含大气折射 0.5667° 与太阳视半径 0.2667°）。 */
const SOLAR_ZENITH_DEG = 90.833;
/** 未知 IANA 时区回退纬度（北半球中纬度兜底）。 */
const FALLBACK_LATITUDE = 35;
/** setTimeout 最大安全延迟（防止 32 位有符号整数溢出）。 */
const MAX_TIMEOUT_MS = 2_147_000_000;

/** 主流 IANA 时区代表城市经纬度（[lat, lon]，东经/北纬为正）。 */
const TIMEZONE_COORDS: Record<string, readonly [number, number]> = {
  // 东亚 / 中国
  "Asia/Shanghai": [31.23, 121.47],
  "Asia/Chongqing": [29.56, 106.55],
  "Asia/Chungking": [29.56, 106.55],
  "Asia/Harbin": [45.8, 126.53],
  "Asia/Urumqi": [43.83, 87.62],
  "Asia/Hong_Kong": [22.32, 114.17],
  "Asia/Macau": [22.2, 113.54],
  "Asia/Taipei": [25.03, 121.57],
  "Asia/Tokyo": [35.68, 139.69],
  "Asia/Seoul": [37.57, 126.98],
  // 东南亚 / 南亚 / 中东 / 中亚
  "Asia/Singapore": [1.35, 103.82],
  "Asia/Kuala_Lumpur": [3.14, 101.69],
  "Asia/Bangkok": [13.76, 100.5],
  "Asia/Ho_Chi_Minh": [10.82, 106.63],
  "Asia/Saigon": [10.82, 106.63],
  "Asia/Jakarta": [-6.21, 106.85],
  "Asia/Manila": [14.6, 120.98],
  "Asia/Kolkata": [22.57, 88.36],
  "Asia/Calcutta": [22.57, 88.36],
  "Asia/Karachi": [24.86, 67.01],
  "Asia/Dhaka": [23.81, 90.41],
  "Asia/Dubai": [25.2, 55.27],
  "Asia/Riyadh": [24.71, 46.68],
  "Asia/Tehran": [35.69, 51.39],
  "Asia/Jerusalem": [31.77, 35.21],
  "Asia/Almaty": [43.24, 76.89],
  "Asia/Novosibirsk": [55.01, 82.93],
  "Asia/Vladivostok": [43.12, 131.89],
  // 欧洲
  "Europe/London": [51.51, -0.13],
  "Europe/Dublin": [53.35, -6.26],
  "Europe/Lisbon": [38.72, -9.14],
  "Europe/Paris": [48.86, 2.35],
  "Europe/Berlin": [52.52, 13.41],
  "Europe/Amsterdam": [52.37, 4.9],
  "Europe/Brussels": [50.85, 4.35],
  "Europe/Zurich": [47.37, 8.54],
  "Europe/Vienna": [48.21, 16.37],
  "Europe/Madrid": [40.42, -3.7],
  "Europe/Rome": [41.9, 12.5],
  "Europe/Prague": [50.08, 14.44],
  "Europe/Warsaw": [52.23, 21.01],
  "Europe/Stockholm": [59.33, 18.07],
  "Europe/Oslo": [59.91, 10.75],
  "Europe/Copenhagen": [55.68, 12.57],
  "Europe/Helsinki": [60.17, 24.94],
  "Europe/Athens": [37.98, 23.73],
  "Europe/Istanbul": [41.01, 28.98],
  "Europe/Moscow": [55.76, 37.62],
  "Europe/Kyiv": [50.45, 30.52],
  "Europe/Kiev": [50.45, 30.52],
  // 非洲
  "Africa/Cairo": [30.04, 31.24],
  "Africa/Johannesburg": [-26.2, 28.05],
  "Africa/Lagos": [6.52, 3.38],
  "Africa/Nairobi": [-1.29, 36.82],
  // 美洲
  "America/New_York": [40.71, -74.01],
  "America/Toronto": [43.65, -79.38],
  "America/Montreal": [45.5, -73.57],
  "America/Detroit": [42.33, -83.05],
  "America/Halifax": [44.65, -63.57],
  "America/Chicago": [41.88, -87.63],
  "America/Mexico_City": [19.43, -99.13],
  "America/Denver": [39.74, -104.99],
  "America/Phoenix": [33.45, -112.07],
  "America/Los_Angeles": [34.05, -118.24],
  "America/Vancouver": [49.28, -123.12],
  "America/Anchorage": [61.22, -149.9],
  "America/Bogota": [4.71, -74.07],
  "America/Lima": [-12.05, -77.04],
  "America/Santiago": [-33.45, -70.67],
  "America/Sao_Paulo": [-23.55, -46.63],
  "America/Argentina/Buenos_Aires": [-34.6, -58.38],
  "America/Buenos_Aires": [-34.6, -58.38],
  // 大洋洲 / 太平洋
  "Pacific/Honolulu": [21.31, -157.86],
  "Australia/Sydney": [-33.87, 151.21],
  "Australia/Melbourne": [-37.81, 144.96],
  "Australia/Brisbane": [-27.47, 153.03],
  "Australia/Adelaide": [-34.93, 138.6],
  "Australia/Perth": [-31.95, 115.86],
  "Pacific/Auckland": [-36.85, 174.76],
};

/** 读取当前运行环境的 IANA 时区名称，不可用时返回空串。 */
export function getSystemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/**
 * 免定位权限推断所在地区经纬度：
 * 优先匹配内置 IANA 城市表；表外按时区偏移估算经度并回退默认中纬度。
 */
export function resolveSolarCoordinates(
  timeZone?: string,
  now: Date = new Date(),
  timezoneOffsetMinutes?: number,
): SolarCoordinates {
  const tz = (timeZone ?? getSystemTimeZone()).trim();
  const known = tz ? TIMEZONE_COORDS[tz] : undefined;
  if (known) {
    return { lat: known[0], lon: known[1] };
  }
  const offsetMin =
    typeof timezoneOffsetMinutes === "number" && Number.isFinite(timezoneOffsetMinutes)
      ? timezoneOffsetMinutes
      : now.getTimezoneOffset();
  const rawLon = (-offsetMin / 60) * 15;
  const lon = Math.max(-180, Math.min(180, rawLon));
  return { lat: FALLBACK_LATITUDE, lon };
}

/**
 * 基于标准 NOAA 太阳高度角公式计算单个 UTC 太阳日的日出、正午与日落时间戳（ms）。
 */
function computeSolarDayUtc(
  utcDayStartMs: number,
  coords: SolarCoordinates,
): SolarTimes & { solarNoonMs: number } {
  const utcNoonMs = utcDayStartMs + DAY_MS / 2;
  const jd = utcNoonMs / DAY_MS + 2440587.5;
  const jc = (jd - 2451545.0) / 36525.0;

  const geomMeanLongDeg = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
  const l0 = geomMeanLongDeg < 0 ? geomMeanLongDeg + 360 : geomMeanLongDeg;
  const geomMeanAnomDeg = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const mRad = geomMeanAnomDeg * DEG2RAD;
  const eccent = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);

  const sunEqOfCtr =
    Math.sin(mRad) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) +
    Math.sin(2 * mRad) * (0.019993 - 0.000101 * jc) +
    Math.sin(3 * mRad) * 0.000289;
  const sunTrueLongDeg = l0 + sunEqOfCtr;
  const omegaDeg = 125.04 - 1934.136 * jc;
  const sunAppLongRad =
    (sunTrueLongDeg - 0.00569 - 0.00478 * Math.sin(omegaDeg * DEG2RAD)) * DEG2RAD;

  const meanObliqDeg =
    23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60;
  const obliqCorrRad = (meanObliqDeg + 0.00256 * Math.cos(omegaDeg * DEG2RAD)) * DEG2RAD;

  const declRad = Math.asin(Math.sin(obliqCorrRad) * Math.sin(sunAppLongRad));
  const varY = Math.tan(obliqCorrRad / 2) ** 2;
  const l0Rad = l0 * DEG2RAD;
  const eqOfTimeMin =
    4 *
    RAD2DEG *
    (varY * Math.sin(2 * l0Rad) -
      2 * eccent * Math.sin(mRad) +
      4 * eccent * varY * Math.sin(mRad) * Math.cos(2 * l0Rad) -
      0.5 * varY * varY * Math.sin(4 * l0Rad) -
      1.25 * eccent * eccent * Math.sin(2 * mRad));

  const solarNoonUtcMin = 720 - 4 * coords.lon - eqOfTimeMin;
  const solarNoonMs = utcDayStartMs + solarNoonUtcMin * 60_000;

  const latRad = coords.lat * DEG2RAD;
  const cosHa =
    Math.cos(SOLAR_ZENITH_DEG * DEG2RAD) / (Math.cos(latRad) * Math.cos(declRad)) -
    Math.tan(latRad) * Math.tan(declRad);

  if (cosHa > 1) {
    return { sunriseMs: null, sunsetMs: null, dayType: "polar_night", solarNoonMs };
  }
  if (cosHa < -1) {
    return { sunriseMs: null, sunsetMs: null, dayType: "polar_day", solarNoonMs };
  }

  const haDeg = Math.acos(cosHa) * RAD2DEG;
  const sunriseMs = solarNoonMs - haDeg * 4 * 60_000;
  const sunsetMs = solarNoonMs + haDeg * 4 * 60_000;
  return { sunriseMs, sunsetMs, dayType: "normal", solarNoonMs };
}

/** 计算涵盖昨日/今日/明日 3 个太阳日的窗口，彻底避免东西半球跨 UTC 日边界错位。 */
function getThreeDaySolarWindow(now: Date, coords: SolarCoordinates) {
  const utcDayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return [
    computeSolarDayUtc(utcDayStart - DAY_MS, coords),
    computeSolarDayUtc(utcDayStart, coords),
    computeSolarDayUtc(utcDayStart + DAY_MS, coords),
  ];
}

export interface SolarQueryOptions {
  timeZone?: string;
  timezoneOffsetMinutes?: number;
  coords?: SolarCoordinates;
}

function getCoords(now: Date, options?: SolarQueryOptions): SolarCoordinates {
  if (options?.coords) return options.coords;
  return resolveSolarCoordinates(options?.timeZone, now, options?.timezoneOffsetMinutes);
}

/** 返回与当前时刻最近的当地太阳日的日出与日落时间戳。 */
export function getTodaySolarTimes(
  now: Date = new Date(),
  options?: SolarQueryOptions,
): SolarTimes {
  const coords = getCoords(now, options);
  const windowDays = getThreeDaySolarWindow(now, coords);
  const nowMs = now.getTime();
  let closest = windowDays[1];
  let bestDistance = Math.abs(windowDays[1].solarNoonMs - nowMs);
  for (const day of windowDays) {
    const distance = Math.abs(day.solarNoonMs - nowMs);
    if (distance < bestDistance) {
      bestDistance = distance;
      closest = day;
    }
  }
  return { sunriseMs: closest.sunriseMs, sunsetMs: closest.sunsetMs, dayType: closest.dayType };
}

/** 根据当地太阳高度角计算当前时刻应使用的主题（日出至日落间为 light，其余为 dark）。 */
export function getSolarTheme(now: Date = new Date(), options?: SolarQueryOptions): ResolvedTheme {
  const coords = getCoords(now, options);
  const windowDays = getThreeDaySolarWindow(now, coords);
  const nowMs = now.getTime();

  for (const day of windowDays) {
    if (day.dayType === "normal" && day.sunriseMs !== null && day.sunsetMs !== null) {
      if (nowMs >= day.sunriseMs && nowMs < day.sunsetMs) {
        return "light";
      }
    }
  }

  // 极昼/极夜回退：按最近太阳日的极区类型判定。
  const nearest = getTodaySolarTimes(now, { coords });
  if (nearest.dayType === "polar_day") return "light";
  return "dark";
}

/**
 * 返回严格晚于 `now` 的下一次日出或日落切换时间戳（ms）；
 * 极昼/极夜期间无切换点则返回 null。
 */
export function getNextSolarTransitionMs(
  now: Date = new Date(),
  options?: SolarQueryOptions,
): number | null {
  const coords = getCoords(now, options);
  const windowDays = getThreeDaySolarWindow(now, coords);
  const nowMs = now.getTime();
  const candidates: number[] = [];
  for (const day of windowDays) {
    if (day.sunriseMs !== null && day.sunriseMs > nowMs) candidates.push(day.sunriseMs);
    if (day.sunsetMs !== null && day.sunsetMs > nowMs) candidates.push(day.sunsetMs);
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a - b);
  return candidates[0];
}

/** 将时间戳格式化为 24 小时制 `HH:MM`（用于外观设置下方的日出/日落小字）。 */
export function formatSolarTime(ms: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(ms));
  } catch {
    const date = new Date(ms);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }
}

/**
 * 精准订阅太阳昼夜切换：
 * 仅在下一个日出/日落时刻调度单次 `setTimeout`，并在页面从后台唤醒时校准，零轮询。
 */
export function subscribeToSolarTheme(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  let timer: number | undefined;

  const schedule = () => {
    window.clearTimeout(timer);
    const now = new Date();
    const nextMs = getNextSolarTransitionMs(now);
    if (nextMs === null) {
      // 极昼/极夜：6 小时后复查一次是否离开极区周期。
      timer = window.setTimeout(() => {
        callback();
        schedule();
      }, 6 * 3_600_000);
      return;
    }
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(1_000, nextMs - now.getTime() + 1_000));
    timer = window.setTimeout(() => {
      callback();
      schedule();
    }, delay);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      callback();
      schedule();
    }
  };

  schedule();
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
