import type { Theme } from "../types";
import { getSolarTheme } from "./solarTheme";

export type ResolvedTheme = "light" | "dark";

const DARK_SCHEME = "(prefers-color-scheme: dark)";
const MOBILE_COARSE_MEDIA = "(pointer: coarse)";
const MOBILE_NARROW_MEDIA = "(max-width: 767px)";
export const HOST_THEME_CHANGE_EVENT = "cccc:host-theme-change";

declare global {
  interface Window {
    /** iOS App WKWebView 注入的宿主外观覆盖（"dark" | "light" | null）。 */
    __ccccHostColorScheme?: ResolvedTheme | null;
  }
}

/** 读取 iOS WKWebView 等宿主壳注入的外观覆盖，未注入或为 null 时返回 null。 */
export function getHostColorScheme(): ResolvedTheme | null {
  if (typeof window === "undefined") return null;
  const scheme = window.__ccccHostColorScheme;
  return scheme === "dark" || scheme === "light" ? scheme : null;
}

/** 订阅宿主壳发出的外观切换事件（如 iOS App 切换日夜模式）。 */
export function subscribeToHostColorScheme(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ scheme?: unknown } | undefined>).detail;
    if (detail && Object.prototype.hasOwnProperty.call(detail, "scheme")) {
      window.__ccccHostColorScheme =
        detail.scheme === "dark" || detail.scheme === "light" ? detail.scheme : null;
    }
    callback();
  };
  window.addEventListener(HOST_THEME_CHANGE_EVENT, listener);
  return () => window.removeEventListener(HOST_THEME_CHANGE_EVENT, listener);
}

/** Resolve the automatic theme from the system's appearance setting. */
export function getAutomaticTheme(): ResolvedTheme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia?.(DARK_SCHEME).matches ? "dark" : "light";
}

/** Keep automatic mode aligned with the system's appearance setting. */
export function subscribeToAutomaticTheme(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const scheme = window.matchMedia?.(DARK_SCHEME);
  scheme?.addEventListener("change", callback);
  return () => scheme?.removeEventListener("change", callback);
}

/** 移动端无显式主题偏好时默认走按地区昼夜自动切换；桌面端保持跟随系统。 */
export function getDefaultTheme(): Theme {
  if (typeof window === "undefined") return "system";
  const isMobile = Boolean(
    window.matchMedia?.(MOBILE_COARSE_MEDIA).matches ||
    window.matchMedia?.(MOBILE_NARROW_MEDIA).matches,
  );
  return isMobile ? "solar" : "system";
}

/** 统一解析最终生效主题：宿主覆盖 > 显式浅/深色 > 跟随系统 / 按地区昼夜。 */
export function resolveEffectiveTheme(
  theme: Theme,
  options?: {
    hostScheme?: ResolvedTheme | null;
    systemScheme?: ResolvedTheme;
    solarScheme?: ResolvedTheme;
  },
): ResolvedTheme {
  const host = options && "hostScheme" in options ? options.hostScheme : getHostColorScheme();
  if (host === "dark" || host === "light") return host;
  if (theme === "light" || theme === "dark") return theme;
  if (theme === "solar") return options?.solarScheme ?? getSolarTheme();
  return options?.systemScheme ?? getAutomaticTheme();
}

/** Mobile browsers tint their bars with theme-color; keep it on the current page ground. */
export function syncThemeColorMeta() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const surface = document.body?.hasAttribute("data-lcd-scope")
    ? document.body
    : document.documentElement;
  meta.setAttribute(
    "content",
    getComputedStyle(surface).getPropertyValue("--color-body-bg").trim(),
  );
}
