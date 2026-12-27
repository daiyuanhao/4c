import { useState, useEffect, useCallback, useMemo, useSyncExternalStore } from "react";
import { Theme } from "../types";
import { syncDocumentBrandingTheme } from "../utils/branding";
import { getSolarTheme, subscribeToSolarTheme } from "../utils/solarTheme";
import {
  getAutomaticTheme,
  getDefaultTheme,
  getHostColorScheme,
  resolveEffectiveTheme,
  subscribeToAutomaticTheme,
  subscribeToHostColorScheme,
  syncThemeColorMeta,
  type ResolvedTheme,
} from "../utils/theme";

const THEME_STORAGE_KEY = "cccc-theme";

function isStoredTheme(value: string | null): value is Theme {
  return value === "light" || value === "dark" || value === "system" || value === "solar";
}

function getInitialTheme(): Theme {
  if (typeof window === "undefined") return "system";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (isStoredTheme(stored)) return stored;
  } catch {
    // 隐私模式或受限环境可能禁用 storage，直接走默认策略。
  }
  return getDefaultTheme();
}

function persistTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage write errors in restricted browser contexts.
  }
}

function applyResolvedTheme(effectiveTheme: ResolvedTheme) {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(effectiveTheme);
  syncThemeColorMeta();
  syncDocumentBrandingTheme();
}

const NOOP_SUBSCRIBE = () => () => {};

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(getInitialTheme);

  const hostScheme = useSyncExternalStore(
    subscribeToHostColorScheme,
    getHostColorScheme,
    () => null,
  );

  const automaticTheme = useSyncExternalStore(
    subscribeToAutomaticTheme,
    getAutomaticTheme,
    () => "dark" as const,
  );

  const subscribeSolar = useCallback(
    (onStoreChange: () => void) =>
      theme === "solar" && hostScheme === null
        ? subscribeToSolarTheme(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [hostScheme, theme],
  );
  const solarTheme = useSyncExternalStore(subscribeSolar, getSolarTheme, () => "dark" as const);

  // Compute resolvedTheme with useMemo to avoid extra state writes in effects.
  const resolvedTheme = useMemo<ResolvedTheme>(
    () =>
      resolveEffectiveTheme(theme, {
        hostScheme,
        systemScheme: automaticTheme,
        solarScheme: solarTheme,
      }),
    [theme, hostScheme, automaticTheme, solarTheme],
  );

  // 仅同步 DOM 样式；不在此处把未选择的默认主题写回 localStorage，避免覆盖“首次默认”判定。
  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = useCallback(
    (newTheme: Theme) => {
      persistTheme(newTheme);
      applyResolvedTheme(
        resolveEffectiveTheme(newTheme, {
          hostScheme,
          systemScheme: automaticTheme,
          solarScheme: newTheme === "solar" ? getSolarTheme() : solarTheme,
        }),
      );
      setThemeState(newTheme);
    },
    [automaticTheme, hostScheme, solarTheme],
  );

  const toggleTheme = useCallback(() => {
    setThemeState((current) => {
      const nextTheme: Theme =
        current === "light"
          ? "dark"
          : current === "dark"
            ? "system"
            : current === "system"
              ? "solar"
              : "light";
      persistTheme(nextTheme);
      applyResolvedTheme(
        resolveEffectiveTheme(nextTheme, {
          hostScheme,
          systemScheme: automaticTheme,
          solarScheme: nextTheme === "solar" ? getSolarTheme() : solarTheme,
        }),
      );
      return nextTheme;
    });
  }, [automaticTheme, hostScheme, solarTheme]);

  return { theme, resolvedTheme, setTheme, toggleTheme, isDark: resolvedTheme === "dark" };
}
