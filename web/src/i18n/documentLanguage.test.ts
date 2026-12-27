// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

let originalLanguages: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.resetModules();
  // i18next is externalized by Vitest; give each import a real, fresh instance
  // rather than accumulating listeners on the shared package singleton.
  vi.doMock("i18next", async (importOriginal) => {
    const actual = await importOriginal<typeof import("i18next")>();
    return { ...actual, default: actual.default.createInstance() };
  });
  window.history.replaceState({}, "", "/ui/");
  window.localStorage.clear();
  document.documentElement.lang = "en";
  originalLanguages = Object.getOwnPropertyDescriptor(window.navigator, "languages");
});

afterEach(() => {
  vi.doUnmock("i18next");
  window.history.replaceState({}, "", "/ui/");
  window.localStorage.clear();
  document.documentElement.lang = "en";
  if (originalLanguages) {
    Object.defineProperty(window.navigator, "languages", originalLanguages);
  } else {
    delete (window.navigator as { languages?: readonly string[] }).languages;
  }
});

async function start() {
  const { default: i18n, i18nReady } = await import("./index");
  await i18nReady;
  return i18n;
}

it("uses query language over storage and normalizes a region code", async () => {
  window.localStorage.setItem("cccc-language", "en");
  window.history.replaceState({}, "", "/ui/?lang=zh-CN");
  const i18n = await start();
  expect(i18n.resolvedLanguage).toBe("zh");
  expect(document.documentElement.lang).toBe("zh");
  // 首屏不预加载 settings，且中文不重复下载英文 fallback。
  expect(i18n.hasResourceBundle("zh", "common")).toBe(true);
  expect(i18n.hasResourceBundle("zh", "layout")).toBe(true);
  expect(i18n.hasResourceBundle("zh", "chat")).toBe(true);
  expect(i18n.hasResourceBundle("zh", "actors")).toBe(true);
  expect(i18n.hasResourceBundle("zh", "modals")).toBe(true);
  expect(i18n.hasResourceBundle("zh", "settings")).toBe(false);
  expect(i18n.hasResourceBundle("en", "chat")).toBe(false);
});

it("falls back to English for unsupported languages and loads deferred settings namespace on demand", async () => {
  window.history.replaceState({}, "", "/ui/?lang=fr-FR");
  const i18n = await start();
  expect(i18n.resolvedLanguage).toBe("en");
  expect(document.documentElement.lang).toBe("en");
  expect(i18n.hasResourceBundle("en", "settings")).toBe(false);

  await i18n.loadNamespaces(["settings"]);
  expect(i18n.hasResourceBundle("en", "settings")).toBe(true);
  expect(i18n.t("settings:update.releaseNotes")).not.toBe("update.releaseNotes");

  await i18n.changeLanguage("ja");
  expect(i18n.resolvedLanguage).toBe("ja");
  expect(document.documentElement.lang).toBe("ja");
  expect(i18n.t("settings:update.releaseNotes")).not.toBe("update.releaseNotes");
});
