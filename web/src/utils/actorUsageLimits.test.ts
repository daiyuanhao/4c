import { describe, expect, it } from "vite-plus/test";
import type { ActorUsageLimits } from "../types";
import { primaryUsageReading, usagePoolReadings } from "./actorUsageLimits";

describe("usagePoolReadings & primaryUsageReading reset times", () => {
  const now = Date.parse("2026-12-30T06:00:00Z");
  const reset5h = "2026-12-30T09:00:00Z";
  const reset7d = "2027-01-04T06:00:00Z";
  const resetOtherPool = "2026-12-30T10:00:00Z";

  it("picks the latest resets_at within a pool when both 5h and 7d windows are reached", () => {
    const usage: ActorUsageLimits = {
      source: "claude_statusline",
      updated_at: "2026-12-30T05:59:00Z",
      windows: [
        {
          id: "five_hour",
          label_key: "five_hour",
          window_minutes: 300,
          used_percent: 100,
          resets_at: reset5h,
          reached: true,
        },
        {
          id: "seven_day",
          label_key: "seven_day",
          window_minutes: 10080,
          used_percent: 100,
          resets_at: reset7d,
          reached: true,
        },
      ],
    };

    const pools = usagePoolReadings(usage, now);
    expect(pools).toHaveLength(1);
    expect(pools[0].reached).toBe(true);
    expect(pools[0].resetsAt).toBe(reset7d);

    const primary = primaryUsageReading(usage, now);
    expect(primary?.reached).toBe(true);
    expect(primary?.resetsAt).toBe(reset7d);
  });

  it("keeps latest reset within each exhausted pool and earliest reset across distinct pools", () => {
    const usage: ActorUsageLimits = {
      source: "antigravity_cli",
      updated_at: "2026-12-30T05:59:00Z",
      windows: [
        {
          id: "gemini_5h",
          label_key: "five_hour",
          display_label: "Gemini · 5h",
          window_minutes: 300,
          used_percent: 100,
          resets_at: reset5h,
          reached: true,
        },
        {
          id: "gemini_7d",
          label_key: "seven_day",
          display_label: "Gemini · 7d",
          window_minutes: 10080,
          used_percent: 100,
          resets_at: reset7d,
          reached: true,
        },
        {
          id: "claude_5h",
          label_key: "five_hour",
          display_label: "Claude / GPT · 5h",
          window_minutes: 300,
          used_percent: 100,
          resets_at: resetOtherPool,
          reached: true,
        },
      ],
    };

    const pools = usagePoolReadings(usage, now);
    const gemini = pools.find((pool) => pool.id === "gemini");
    const claude = pools.find((pool) => pool.id === "claude_gpt");
    expect(gemini?.resetsAt).toBe(reset7d);
    expect(claude?.resetsAt).toBe(resetOtherPool);

    // 两个并行池均耗尽时，跨池取最早可恢复的池（Claude 10:00Z 早于 Gemini 7 天后）
    const primary = primaryUsageReading(usage, now);
    expect(primary?.reached).toBe(true);
    expect(primary?.resetsAt).toBe(resetOtherPool);
  });
});
