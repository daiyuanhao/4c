// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useTheme } from "../hooks/useTheme";
import {
  formatSolarTime,
  getNextSolarTransitionMs,
  getSolarTheme,
  getTodaySolarTimes,
  resolveSolarCoordinates,
} from "./solarTheme";
import { HOST_THEME_CHANGE_EVENT, resolveEffectiveTheme } from "./theme";

describe("solarTheme astronomical calculations", () => {
  it("computes accurate winter and summer sunrise/sunset for Asia/Shanghai", () => {
    // 2026-12-21 12:00 CST (UTC 04:00) — 冬至：上海日出约 06:48，日落约 16:56
    const winterNoon = new Date("2026-12-21T04:00:00Z");
    const winter = getTodaySolarTimes(winterNoon, { timeZone: "Asia/Shanghai" });
    expect(winter.dayType).toBe("normal");
    expect(winter.sunriseMs).not.toBeNull();
    expect(winter.sunsetMs).not.toBeNull();
    expect(formatSolarTime(winter.sunriseMs!, "Asia/Shanghai")).toMatch(/^06:[45]\d$/);
    expect(formatSolarTime(winter.sunsetMs!, "Asia/Shanghai")).toMatch(/^16:5\d|17:0\d$/);
    expect(getSolarTheme(winterNoon, { timeZone: "Asia/Shanghai" })).toBe("light");
    // 当晚 20:00 CST (UTC 12:00) 必为 dark
    expect(getSolarTheme(new Date("2026-12-21T12:00:00Z"), { timeZone: "Asia/Shanghai" })).toBe(
      "dark",
    );

    // 2026-06-21 12:00 CST (UTC 04:00) — 夏至：上海日出约 04:50，日落约 19:01
    const summerNoon = new Date("2026-06-21T04:00:00Z");
    const summer = getTodaySolarTimes(summerNoon, { timeZone: "Asia/Shanghai" });
    expect(formatSolarTime(summer.sunriseMs!, "Asia/Shanghai")).toMatch(/^04:[45]\d$/);
    expect(formatSolarTime(summer.sunsetMs!, "Asia/Shanghai")).toMatch(/^19:0\d|18:5\d$/);
    // 夏至 18:00 CST (UTC 10:00) 仍为白天
    expect(getSolarTheme(new Date("2026-06-21T10:00:00Z"), { timeZone: "Asia/Shanghai" })).toBe(
      "light",
    );
  });

  it("handles western hemisphere (New York) and GMT/BST (London) across UTC day boundaries", () => {
    // 2026-06-21 22:00 EDT = 2026-06-22T02:00:00Z（已跨 UTC 零点，但纽约刚入夜）
    expect(getSolarTheme(new Date("2026-06-22T02:00:00Z"), { timeZone: "America/New_York" })).toBe(
      "dark",
    );
    // 2026-06-21 15:00 EDT = 2026-06-21T19:00:00Z（纽约下午大白天）
    expect(getSolarTheme(new Date("2026-06-21T19:00:00Z"), { timeZone: "America/New_York" })).toBe(
      "light",
    );
    // 2026-12-21 12:00 UTC 伦敦正午为白天，18:00 UTC 伦敦冬夜为深色
    expect(getSolarTheme(new Date("2026-12-21T12:00:00Z"), { timeZone: "Europe/London" })).toBe(
      "light",
    );
    expect(getSolarTheme(new Date("2026-12-21T18:00:00Z"), { timeZone: "Europe/London" })).toBe(
      "dark",
    );
  });

  it("falls back to timezone offset longitude estimation for unknown timezones", () => {
    // UTC+9 => offsetMinutes = -540 => 估算经度 +135°E
    const coords = resolveSolarCoordinates(
      "Mars/Olympus_Mons",
      new Date("2026-03-21T03:00:00Z"),
      -540,
    );
    expect(coords).toEqual({ lat: 35, lon: 135 });
    // 当地正午（UTC 03:00）应为 light，子夜（UTC 15:00）应为 dark
    expect(
      getSolarTheme(new Date("2026-03-21T03:00:00Z"), {
        timeZone: "Mars/Olympus_Mons",
        timezoneOffsetMinutes: -540,
      }),
    ).toBe("light");
    expect(
      getSolarTheme(new Date("2026-03-21T15:00:00Z"), {
        timeZone: "Mars/Olympus_Mons",
        timezoneOffsetMinutes: -540,
      }),
    ).toBe("dark");
  });

  it("switches exactly across sunrise and sunset boundaries and schedules the next transition", () => {
    const noon = new Date("2026-09-23T04:00:00Z");
    const times = getTodaySolarTimes(noon, { timeZone: "Asia/Shanghai" });
    const sunrise = times.sunriseMs!;
    const sunset = times.sunsetMs!;

    const beforeSunrise = new Date(sunrise - 60_000);
    const afterSunrise = new Date(sunrise + 60_000);
    const beforeSunset = new Date(sunset - 60_000);
    const afterSunset = new Date(sunset + 60_000);

    expect(getSolarTheme(beforeSunrise, { timeZone: "Asia/Shanghai" })).toBe("dark");
    expect(getSolarTheme(afterSunrise, { timeZone: "Asia/Shanghai" })).toBe("light");
    expect(getSolarTheme(beforeSunset, { timeZone: "Asia/Shanghai" })).toBe("light");
    expect(getSolarTheme(afterSunset, { timeZone: "Asia/Shanghai" })).toBe("dark");

    expect(getNextSolarTransitionMs(beforeSunrise, { timeZone: "Asia/Shanghai" })).toBe(sunrise);
    expect(getNextSolarTransitionMs(afterSunrise, { timeZone: "Asia/Shanghai" })).toBe(sunset);
    const nextAfterSunset = getNextSolarTransitionMs(afterSunset, { timeZone: "Asia/Shanghai" });
    expect(nextAfterSunset).not.toBeNull();
    expect(nextAfterSunset!).toBeGreaterThan(sunset);
  });
});

describe("host WKWebView override & mobile solar default", () => {
  let host: HTMLDivElement;
  let root: Root;
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.removeItem("cccc-theme");
    delete window.__ccccHostColorScheme;
    delete window.__ccccHostThemeMode;
    delete window.webkit;
    document.documentElement.classList.remove("light", "dark");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.matchMedia = originalMatchMedia;
    localStorage.removeItem("cccc-theme");
    delete window.__ccccHostColorScheme;
    delete window.__ccccHostThemeMode;
    delete window.webkit;
    document.documentElement.classList.remove("light", "dark");
    vi.restoreAllMocks();
  });

  function stubMatchMedia(matcher: (query: string) => boolean) {
    window.matchMedia = vi.fn((query: string) => ({
      matches: matcher(query),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
  }

  let latestSetTheme: ((next: "light" | "dark" | "system" | "solar") => void) | null = null;

  function Probe() {
    const { theme, resolvedTheme, setTheme } = useTheme();
    latestSetTheme = setTheme;
    return createElement("div", {
      "data-theme-probe": "",
      "data-mode": theme,
      "data-resolved": resolvedTheme,
    });
  }

  it("defaults to solar on mobile viewports without stored preference, and system on desktop", () => {
    stubMatchMedia((q) => q.includes("pointer: coarse"));
    act(() => root.render(createElement(Probe)));
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("solar");
    // 不应擅自写死 localStorage，保留“无显式选择”语义
    expect(localStorage.getItem("cccc-theme")).toBeNull();

    act(() => root.unmount());
    root = createRoot(host);
    stubMatchMedia(() => false);
    act(() => root.render(createElement(Probe)));
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("system");
  });

  it("supports legacy host events with scheme only and releases override when scheme is null", () => {
    stubMatchMedia(() => false);
    localStorage.setItem("cccc-theme", "light");
    window.__ccccHostColorScheme = "dark";

    expect(resolveEffectiveTheme("light")).toBe("dark");
    act(() => root.render(createElement(Probe)));
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    // 宿主切回浅色（仅传 scheme，无 mode，兼容旧版事件）
    act(() => {
      window.dispatchEvent(
        new CustomEvent(HOST_THEME_CHANGE_EVENT, { detail: { scheme: "light" } }),
      );
    });
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);

    // 宿主释放覆盖（null）后恢复按用户主题解析
    act(() => {
      window.dispatchEvent(new CustomEvent(HOST_THEME_CHANGE_EVENT, { detail: { scheme: null } }));
    });
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("light");
  });

  it("lets the user manually override dark/light inside iOS WKWebView and posts mode back to native", () => {
    stubMatchMedia(() => false);
    const postMessage = vi.fn();
    window.webkit = { messageHandlers: { ccccTheme: { postMessage } } };
    window.__ccccHostColorScheme = "dark";
    window.__ccccHostThemeMode = "solar";

    act(() => root.render(createElement(Probe)));
    // 初始化以宿主模式为准，避免菜单选中态与 iOS 持久化状态脱节
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("solar");
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("dark");

    // 用户手动点「浅色」：立即生效，同步更新宿主全局变量并通知原生侧，不被 dark 覆盖锁死
    act(() => latestSetTheme?.("light"));
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("light");
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(window.__ccccHostColorScheme).toBe("light");
    expect(window.__ccccHostThemeMode).toBe("light");
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ mode: "light" });

    // 用户切回「跟随系统」：释放 __ccccHostColorScheme 覆盖，避免旧版 iOS 锁死
    act(() => latestSetTheme?.("system"));
    expect(window.__ccccHostColorScheme).toBeNull();
    expect(window.__ccccHostThemeMode).toBe("system");
    expect(postMessage).toHaveBeenLastCalledWith({ mode: "system" });
  });

  it("syncs React theme mode from host cccc:host-theme-change without echoing postMessage back", () => {
    stubMatchMedia(() => false);
    const postMessage = vi.fn();
    window.webkit = { messageHandlers: { ccccTheme: { postMessage } } };
    localStorage.setItem("cccc-theme", "light");

    act(() => root.render(createElement(Probe)));
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("light");

    act(() => {
      window.dispatchEvent(
        new CustomEvent(HOST_THEME_CHANGE_EVENT, { detail: { scheme: "dark", mode: "dark" } }),
      );
    });
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-mode")).toBe("dark");
    expect(host.querySelector("[data-theme-probe]")?.getAttribute("data-resolved")).toBe("dark");
    expect(localStorage.getItem("cccc-theme")).toBe("dark");
    // 宿主驱动的同步绝不反向回发 postMessage
    expect(postMessage).not.toHaveBeenCalled();
  });
});
