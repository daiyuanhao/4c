import type { ActorUsageLimits, ActorUsageWindow } from "../types";

/** The daemon's report, or null when it is absent or not shaped like one. */
export function readActorUsageLimits(value: unknown): ActorUsageLimits | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<ActorUsageLimits>;
  if (!Array.isArray(record.windows) || typeof record.updated_at !== "string") return null;
  const windows = record.windows.filter(
    (window): window is ActorUsageWindow =>
      !!window &&
      typeof window.id === "string" &&
      typeof window.used_percent === "number" &&
      Number.isFinite(window.used_percent),
  );
  return {
    windows: windows.map((window) => ({
      ...window,
      display_label: typeof window.display_label === "string" ? window.display_label : null,
    })),
    plan: typeof record.plan === "string" ? record.plan : null,
    source: typeof record.source === "string" ? record.source : "",
    updated_at: record.updated_at,
  };
}

/** 比较两份额度快照是否完全等价（不仅比时间，也比来源、套餐与各窗口状态）。 */
export function sameActorUsageLimits(
  a: ActorUsageLimits | null | undefined,
  b: ActorUsageLimits | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (
    a.updated_at !== b.updated_at ||
    a.source !== b.source ||
    (a.plan ?? null) !== (b.plan ?? null) ||
    a.windows.length !== b.windows.length
  ) {
    return false;
  }
  return a.windows.every((left, index) => {
    const right = b.windows[index];
    return (
      left.id === right.id &&
      left.label_key === right.label_key &&
      (left.display_label ?? null) === (right.display_label ?? null) &&
      (left.window_minutes ?? null) === (right.window_minutes ?? null) &&
      left.used_percent === right.used_percent &&
      (left.resets_at ?? null) === (right.resets_at ?? null) &&
      left.reached === right.reached &&
      left.stale === right.stale
    );
  });
}

export type UsageDisplayMetric = "used" | "remaining";
export type UsageBarDensity = "compact" | "detailed";

export type UsagePoolReading = {
  id: string;
  label: string;
  shortLabel: string;
  usedPercent: number;
  remainingPercent: number;
  reached: boolean;
  tone: "ok" | "high" | "reached";
  resetsAt: string | null;
};

export type PrimaryUsageReading = {
  percent: number;
  remainingPercent: number;
  reached: boolean;
  partiallyReached: boolean;
  tone: "ok" | "high" | "reached";
  pools: UsagePoolReading[];
  resetsAt: string | null;
};

/** Bar width: the used share, kept within the bar even past the limit. */
export function usageBarPercent(
  window: ActorUsageWindow,
  metric: UsageDisplayMetric = "used",
): number {
  const used = Math.min(100, Math.max(0, window.used_percent));
  return metric === "remaining" ? Math.max(0, 100 - used) : used;
}

/** Rounded integer percentage in either used or remaining perspective. */
export function usageDisplayPercent(
  usedPercent: number,
  metric: UsageDisplayMetric = "used",
): number {
  const clamped = Math.min(100, Math.max(0, usedPercent));
  const used = Math.round(clamped);
  return metric === "remaining" ? Math.max(0, 100 - used) : used;
}

/** True when the daemon marked this window stale, or its reset time has already passed. */
export function isUsageWindowStale(window: ActorUsageWindow, now: number): boolean {
  if (window.stale) return true;
  if (!window.resets_at) return false;
  const resetAt = Date.parse(window.resets_at);
  return Number.isFinite(resetAt) && resetAt <= now;
}

/** "2h 05m", "3d 4h", "12m"; null once the moment has passed or is unknown. */
export function formatDurationUntil(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(rest).padStart(2, "0")}m`;
  return `${rest}m`;
}

/** Whole minutes since a moment, never negative; null when unknown. */
export function minutesSince(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((now - at) / 60_000));
}

function parseWindowPoolLabel(window: ActorUsageWindow): string {
  const raw = window.display_label?.trim() || "";
  if (!raw) return "";
  const sep = raw.indexOf("·");
  return (sep >= 0 ? raw.slice(0, sep) : raw).trim();
}

function shortenPoolLabel(label: string): string {
  if (!label) return "";
  if (/^claude\s*\//i.test(label)) return "Claude";
  return label;
}

function poolIdFromLabel(label: string): string {
  if (!label) return "default";
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "default"
  );
}

/** Concise window token for compact/detailed statusbar display (e.g. "5h", "7d"). */
export function shortWindowToken(window: ActorUsageWindow): string {
  if (window.label_key === "five_hour") return "5h";
  if (window.label_key === "seven_day") return "7d";
  if (window.label_key === "thirty_day") return "30d";
  const minutes = Number(window.window_minutes || 0);
  if (minutes > 0 && minutes % 1_440 === 0) return `${minutes / 1_440}d`;
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 0) return `${minutes}m`;
  return window.id;
}

/**
 * 按模型池分组汇总所有未过期窗口。
 * 同一模型池内的多个时间窗（如 5h + 7d）为串联约束，取最高使用率；
 * 不同模型池（如 Antigravity 的 Gemini 与 Claude / GPT）为并行池，各自保留独立状态。
 */
export function usagePoolReadings(
  usage: ActorUsageLimits | null | undefined,
  now: number,
): UsagePoolReading[] {
  if (!usage || usage.windows.length === 0) return [];
  const active = usage.windows.filter((window) => !isUsageWindowStale(window, now));
  if (active.length === 0) return [];

  const grouped = new Map<string, { label: string; windows: ActorUsageWindow[] }>();
  for (const window of active) {
    const label = parseWindowPoolLabel(window);
    const id = poolIdFromLabel(label);
    const bucket = grouped.get(id);
    if (bucket) {
      bucket.windows.push(window);
    } else {
      grouped.set(id, { label, windows: [window] });
    }
  }

  const readings: UsagePoolReading[] = [];
  for (const [id, { label, windows }] of grouped.entries()) {
    const top = windows.reduce((best, current) =>
      current.used_percent > best.used_percent ? current : best,
    );
    const usedPercent = usageDisplayPercent(top.used_percent, "used");
    const remainingPercent = Math.max(0, 100 - usedPercent);
    const reached = windows.some((window) => window.reached) || usedPercent >= 100;
    const tone = reached ? "reached" : usedPercent >= 80 ? "high" : "ok";
    const reachedResets = windows
      .filter(
        (window) =>
          (window.reached || usageDisplayPercent(window.used_percent, "used") >= 100) &&
          typeof window.resets_at === "string" &&
          Number.isFinite(Date.parse(window.resets_at)),
      )
      .map((window) => window.resets_at as string)
      .sort((a, b) => Date.parse(b) - Date.parse(a));
    // 同池内多个时间窗为串联约束，必须等已用完窗口全部重置才可恢复，因此取最晚的重置时间。
    const resetsAt = reachedResets[0] ?? top.resets_at ?? null;
    readings.push({
      id,
      label,
      shortLabel: shortenPoolLabel(label),
      usedPercent,
      remainingPercent,
      reached,
      tone,
      resetsAt,
    });
  }
  return readings;
}

/**
 * 汇总某个 Runtime 的主显示百分比：
 * - 单池（如 Claude / Codex）：取未过期窗口中最高使用率（任一窗口达上限即 reached）。
 * - 多模型池（如 Antigravity 的 Gemini + Claude / GPT）：仅当所有池均耗尽时标记为 reached，
 *   部分池耗尽但仍有其他池可用时标记为 partiallyReached（琥珀警告态，不误报整栏 100%）。
 */
export function primaryUsageReading(
  usage: ActorUsageLimits | null | undefined,
  now: number,
): PrimaryUsageReading | null {
  const pools = usagePoolReadings(usage, now);
  if (pools.length === 0) return null;

  if (pools.length === 1) {
    const only = pools[0];
    return {
      percent: only.usedPercent,
      remainingPercent: only.remainingPercent,
      reached: only.reached,
      partiallyReached: false,
      tone: only.tone,
      pools,
      resetsAt: only.resetsAt,
    };
  }

  const allReached = pools.every((pool) => pool.reached);
  const someReached = pools.some((pool) => pool.reached);
  if (allReached) {
    const earliestReset =
      pools
        .map((pool) => pool.resetsAt)
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
    return {
      percent: 100,
      remainingPercent: 0,
      reached: true,
      partiallyReached: false,
      tone: "reached",
      pools,
      resetsAt: earliestReset,
    };
  }

  if (someReached) {
    const available = pools.filter((pool) => !pool.reached);
    const bestAvailable = available.reduce((best, current) =>
      current.usedPercent < best.usedPercent ? current : best,
    );
    return {
      percent: bestAvailable.usedPercent,
      remainingPercent: bestAvailable.remainingPercent,
      reached: false,
      partiallyReached: true,
      tone: "high",
      pools,
      resetsAt: bestAvailable.resetsAt,
    };
  }

  const top = pools.reduce((best, current) =>
    current.usedPercent > best.usedPercent ? current : best,
  );
  return {
    percent: top.usedPercent,
    remainingPercent: top.remainingPercent,
    reached: false,
    partiallyReached: false,
    tone: top.tone,
    pools,
    resetsAt: top.resetsAt,
  };
}

/** The label key and values for a window: a known one by its id, any other by its length. */
export function usageWindowLabel(window: ActorUsageWindow): {
  key: string;
  values?: Record<string, number>;
} {
  if (["five_hour", "seven_day", "thirty_day"].includes(window.label_key)) {
    return { key: `usageWindow.${window.label_key}` };
  }
  const minutes = Number(window.window_minutes || 0);
  if (minutes > 0 && minutes % 1_440 === 0) {
    return { key: "usageWindow.days", values: { count: minutes / 1_440 } };
  }
  if (minutes > 0 && minutes % 60 === 0) {
    return { key: "usageWindow.hours", values: { count: minutes / 60 } };
  }
  if (minutes > 0) return { key: "usageWindow.minutes", values: { count: minutes } };
  return { key: "usageWindow.other" };
}
