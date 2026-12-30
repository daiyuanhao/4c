import { useSyncExternalStore } from "react";
import type { UsageBarDensity, UsageDisplayMetric } from "../../utils/actorUsageLimits";

export type UsageDisplayPrefs = { metric: UsageDisplayMetric; density: UsageBarDensity };

const STORAGE_KEY = "cccc.usageBar.displayPrefs.v1";
const DEFAULT_PREFS: UsageDisplayPrefs = { metric: "used", density: "compact" };

function readStoredPrefs(): UsageDisplayPrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UsageDisplayPrefs> | null;
    const metric: UsageDisplayMetric = parsed?.metric === "remaining" ? "remaining" : "used";
    const density: UsageBarDensity = parsed?.density === "detailed" ? "detailed" : "compact";
    return { metric, density };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeStoredPrefs(prefs: UsageDisplayPrefs) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

let currentPrefs: UsageDisplayPrefs = readStoredPrefs();
const listeners = new Set<() => void>();

function updatePrefs(next: UsageDisplayPrefs) {
  if (next.metric === currentPrefs.metric && next.density === currentPrefs.density) return;
  currentPrefs = next;
  writeStoredPrefs(next);
  for (const listener of listeners) listener();
}

export function setUsageDisplayMetric(metric: UsageDisplayMetric) {
  updatePrefs({ ...currentPrefs, metric });
}

export function toggleUsageDisplayMetric() {
  updatePrefs({ ...currentPrefs, metric: currentPrefs.metric === "used" ? "remaining" : "used" });
}

export function setUsageBarDensity(density: UsageBarDensity) {
  updatePrefs({ ...currentPrefs, density });
}

export function useUsageDisplayPrefs(): UsageDisplayPrefs {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => currentPrefs,
    () => DEFAULT_PREFS,
  );
}

/** 仅用于单测隔离，恢复默认偏好并清理本地存储。 */
export function resetUsageDisplayPrefsForTests() {
  currentPrefs = DEFAULT_PREFS;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures in test environments.
    }
  }
  for (const listener of listeners) listener();
}
