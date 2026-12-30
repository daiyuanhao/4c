// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { GlobalUsageBar } from "./GlobalUsageBar";
import { resetUsageDisplayPrefsForTests } from "./usageDisplayPrefs";
import { resetGlobalUsageLimitsForTests } from "./useGlobalUsageLimits";

const fetchGlobalUsageLimitsMock = vi.fn();
const fetchUsageAccountMock = vi.fn();

vi.mock("../../services/api/usageLimits", () => ({
  fetchGlobalUsageLimits: (...args: unknown[]) => fetchGlobalUsageLimitsMock(...args),
  fetchUsageAccount: (...args: unknown[]) => fetchUsageAccountMock(...args),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string" ? opts.defaultValue : key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

async function flushMicrotasks() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("GlobalUsageBar", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    resetGlobalUsageLimitsForTests();
    resetUsageDisplayPrefsForTests();
    fetchGlobalUsageLimitsMock.mockReset();
    fetchUsageAccountMock.mockReset().mockResolvedValue({ ok: true, result: null });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    resetGlobalUsageLimitsForTests();
    resetUsageDisplayPrefsForTests();
    host.remove();
  });

  it("渲染 Claude / Antigravity / Codex 最高有效窗口额度并支持手动刷新", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const reportedAt = new Date().toISOString();
    fetchGlobalUsageLimitsMock.mockResolvedValueOnce({
      ok: true,
      result: {
        refreshing: false,
        providers: [
          {
            runtime: "claude",
            display_name: "Claude Code",
            refreshable: false,
            usage: {
              source: "claude_statusline",
              updated_at: reportedAt,
              windows: [
                {
                  id: "five_hour",
                  label_key: "five_hour",
                  used_percent: 2,
                  resets_at: future,
                  reached: false,
                },
                {
                  id: "seven_day",
                  label_key: "seven_day",
                  used_percent: 79,
                  resets_at: future,
                  reached: false,
                },
              ],
            },
            error: null,
          },
          {
            runtime: "antigravity",
            display_name: "Antigravity",
            refreshable: true,
            usage: {
              source: "antigravity_cli",
              updated_at: new Date().toISOString(),
              windows: [
                {
                  id: "gemini_weekly",
                  label_key: "seven_day",
                  display_label: "Gemini · 7d",
                  used_percent: 55.6,
                  resets_at: future,
                  reached: false,
                },
              ],
            },
            error: null,
          },
          {
            runtime: "codex",
            display_name: "Codex",
            refreshable: false,
            usage: {
              source: "codex_app_server",
              updated_at: new Date().toISOString(),
              windows: [
                {
                  id: "seven_day",
                  label_key: "seven_day",
                  used_percent: 0,
                  resets_at: future,
                  reached: false,
                },
              ],
            },
            error: null,
          },
        ],
      },
    });

    await act(async () => {
      root.render(<GlobalUsageBar enabled variant="statusbar" />);
    });
    await flushMicrotasks();

    const bar = host.querySelector('[data-global-usage-bar="statusbar"]');
    expect(bar).not.toBeNull();
    const claudePill = bar?.querySelector('[data-usage-provider="claude"]') as HTMLButtonElement;
    const agyPill = bar?.querySelector('[data-usage-provider="antigravity"]') as HTMLButtonElement;
    expect(claudePill?.textContent).toContain("79%");
    expect(agyPill?.textContent).toContain("56%");
    expect(bar?.querySelector('[data-usage-provider="codex"]')?.textContent).toContain("0%");
    expect(fetchUsageAccountMock).not.toHaveBeenCalled();

    // Claude 为被动读取：弹窗内展示 passive 标识，不渲染刷新按钮。
    const email = "account+long-subscription-label@example.test";
    fetchUsageAccountMock.mockResolvedValueOnce({
      ok: true,
      result: { account_email: email, reported_at: reportedAt },
    });
    await act(async () => {
      claudePill.click();
    });
    const claudeDetails = document.querySelector('[data-usage-provider-details="claude"]');
    expect(fetchUsageAccountMock).toHaveBeenCalledWith("claude", expect.anything());
    expect(claudeDetails?.querySelector("[data-usage-account]")?.textContent).toBe(email);
    expect(bar?.textContent).not.toContain(email);
    expect(claudeDetails?.querySelector("[data-usage-provider-passive]")?.textContent).toBe(
      "usageBar.passive",
    );
    expect(claudeDetails?.querySelector("[data-usage-provider-refresh]")).toBeNull();

    // 状态栏平时不渲染常驻刷新图标，保持克制无感；点开 Antigravity 详情浮层可按需手动刷新。
    expect(bar?.querySelector("[data-global-usage-refresh]")).toBeNull();

    // Antigravity 支持主动刷新：弹窗内保留低调刷新按钮。
    await act(async () => {
      agyPill.click();
    });
    const agyDetails = document.querySelector('[data-usage-provider-details="antigravity"]');
    const providerRefreshBtn = agyDetails?.querySelector(
      "[data-usage-provider-refresh]",
    ) as HTMLButtonElement;
    expect(providerRefreshBtn).not.toBeNull();
    expect(agyDetails?.querySelector("[data-usage-provider-passive]")).toBeNull();

    // 点击详情内刷新触发 refresh=true。
    fetchGlobalUsageLimitsMock.mockResolvedValueOnce({
      ok: true,
      result: {
        refreshing: false,
        providers: [
          {
            runtime: "claude",
            display_name: "Claude Code",
            refreshable: false,
            usage: {
              source: "claude_statusline",
              updated_at: new Date().toISOString(),
              windows: [
                {
                  id: "seven_day",
                  label_key: "seven_day",
                  used_percent: 79,
                  resets_at: future,
                  reached: false,
                },
              ],
            },
            error: null,
          },
        ],
      },
    });
    await act(async () => {
      providerRefreshBtn.click();
    });
    await flushMicrotasks();
    expect(fetchGlobalUsageLimitsMock).toHaveBeenCalledWith(true, expect.any(Object));
    expect(bar?.querySelector("[data-global-usage-refresh]")).toBeNull();
  });

  it("额度已更新时丢弃迟到的账号，保留来源和套餐", async () => {
    const usage = {
      source: "codex_app_server",
      plan: "Plus",
      updated_at: "2026-12-10T09:00:00Z",
      windows: [{ id: "five_hour", label_key: "five_hour", used_percent: 20 }],
    };
    fetchGlobalUsageLimitsMock.mockResolvedValue({
      ok: true,
      result: { providers: [{ runtime: "codex", usage }] },
    });
    fetchUsageAccountMock.mockResolvedValue({
      ok: true,
      result: { account_email: "other@example.test", reported_at: "2026-12-10T08:00:00Z" },
    });
    await act(async () => root.render(<GlobalUsageBar enabled variant="sidebar" />));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-usage-provider="codex"]')!.click(),
    );
    const footer = document.querySelector("[data-usage-freshness]");
    expect(footer?.textContent).toContain("codex_app_server · Plus");
    expect(footer?.textContent).not.toContain("other@example.test");
  });

  it("未授权或关闭时不渲染且不发请求", async () => {
    await act(async () => {
      root.render(<GlobalUsageBar enabled={false} variant="statusbar" />);
    });
    await flushMicrotasks();
    expect(fetchGlobalUsageLimitsMock).not.toHaveBeenCalled();
    expect(host.querySelector("[data-global-usage-bar]")).toBeNull();
  });

  it("多模型池部分耗尽时不误报整栏 100%，并支持已用/剩余与紧凑/详细切换", async () => {
    const resetIn2h = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const resetIn5d = new Date(Date.now() + 5 * 86_400_000).toISOString();
    fetchGlobalUsageLimitsMock.mockResolvedValue({
      ok: true,
      result: {
        refreshing: false,
        providers: [
          {
            runtime: "antigravity",
            display_name: "Antigravity",
            refreshable: true,
            usage: {
              source: "antigravity_cli",
              updated_at: new Date().toISOString(),
              windows: [
                {
                  id: "gemini_5h",
                  label_key: "five_hour",
                  display_label: "Gemini · 5h",
                  window_minutes: 300,
                  used_percent: 18,
                  resets_at: resetIn2h,
                  reached: false,
                },
                {
                  id: "claude_5h",
                  label_key: "five_hour",
                  display_label: "Claude / GPT · 5h",
                  window_minutes: 300,
                  used_percent: 100,
                  resets_at: resetIn2h,
                  reached: true,
                },
              ],
            },
            error: null,
          },
          {
            runtime: "claude",
            display_name: "Claude Code",
            refreshable: false,
            usage: {
              source: "claude_statusline",
              updated_at: new Date().toISOString(),
              windows: [
                {
                  id: "five_hour",
                  label_key: "five_hour",
                  window_minutes: 300,
                  used_percent: 10,
                  resets_at: resetIn2h,
                  reached: false,
                },
                {
                  id: "seven_day",
                  label_key: "seven_day",
                  window_minutes: 10080,
                  used_percent: 75,
                  resets_at: resetIn5d,
                  reached: false,
                },
              ],
            },
            error: null,
          },
        ],
      },
    });

    await act(async () => {
      root.render(<GlobalUsageBar enabled variant="statusbar" />);
    });
    await flushMicrotasks();

    const bar = host.querySelector('[data-global-usage-bar="statusbar"]')!;
    const agyPill = bar.querySelector<HTMLButtonElement>('[data-usage-provider="antigravity"]')!;
    const claudePill = bar.querySelector<HTMLButtonElement>('[data-usage-provider="claude"]')!;

    // 部分池满：整体不为 reached，按池拆分展示 Gemini 18%（正常）与 Claude 100%（耗尽）
    expect(agyPill.getAttribute("data-usage-tone")).toBe("high");
    expect(agyPill.querySelector('[data-usage-pool="gemini"]')?.textContent).toBe("Gemini18%");
    expect(
      agyPill.querySelector('[data-usage-pool="gemini"]')?.getAttribute("data-usage-pool-tone"),
    ).toBe("ok");
    expect(agyPill.querySelector('[data-usage-pool="claude_gpt"]')?.textContent).toBe("Claude100%");
    expect(
      agyPill.querySelector('[data-usage-pool="claude_gpt"]')?.getAttribute("data-usage-pool-tone"),
    ).toBe("reached");
    expect(claudePill.textContent).toContain("75%");

    // 点击底栏前缀标签切换为「剩余」视角
    const metricToggle = bar.querySelector<HTMLButtonElement>("[data-usage-metric-toggle]")!;
    expect(metricToggle.textContent).toBe("usageBar.used");
    await act(async () => {
      metricToggle.click();
    });
    expect(metricToggle.textContent).toBe("usageBar.remaining");
    expect(agyPill.querySelector('[data-usage-pool="gemini"]')?.textContent).toBe("Gemini82%");
    expect(agyPill.querySelector('[data-usage-pool="claude_gpt"]')?.textContent).toBe("Claude0%");
    expect(claudePill.textContent).toContain("25%");

    // 点开浮层：校验浮层内进度条同步剩余视角，并切到「详细」模式
    await act(async () => {
      agyPill.click();
    });
    const details = document.querySelector('[data-usage-provider-details="antigravity"]')!;
    expect(details.querySelector('[data-usage-window="gemini_5h"]')?.textContent).toContain("82%");
    expect(details.querySelector('[data-usage-window="claude_5h"]')?.textContent).toContain("0%");

    const detailedBtn = details.querySelector<HTMLButtonElement>(
      '[data-usage-density-option="detailed"]',
    )!;
    await act(async () => {
      detailedBtn.click();
    });
    // 详细模式下：单池多窗口的 Claude 展开 5h/7d，Antigravity 耗尽池附带恢复倒计时
    expect(claudePill.querySelector('[data-usage-pill-window="five_hour"]')?.textContent).toBe(
      "5h90%",
    );
    expect(claudePill.querySelector('[data-usage-pill-window="seven_day"]')?.textContent).toBe(
      "7d25%",
    );
    expect(agyPill.querySelector('[data-usage-pool="claude_gpt"]')?.textContent).toContain("2h");
  });
});
