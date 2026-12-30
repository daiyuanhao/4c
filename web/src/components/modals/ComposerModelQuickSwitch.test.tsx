// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ComposerModelQuickSwitch } from "./ComposerModelQuickSwitch";
import { resetComposerModelListingCache } from "./useRuntimeModelListing";

const { fetchRuntimeModels } = vi.hoisted(() => ({ fetchRuntimeModels: vi.fn() }));
vi.mock("../../services/api/system", () => ({ fetchRuntimeModels }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string; model?: string; runtime?: string }) =>
      options?.model ? `${key}:${options.model}` : options?.name ? `${key}:${options.name}` : key,
  }),
}));

const codexModels = [
  {
    id: "gpt-5.4",
    label: "GPT-5.4",
    is_default: true,
    default_effort: "medium",
    efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
  },
  {
    id: "gpt-5.4-mini",
    label: "GPT-5.4 Mini",
    is_default: false,
    default_effort: "low",
    efforts: [{ value: "low" }, { value: "medium" }],
  },
];

const claudeModels = [
  {
    id: "opus",
    label: "Opus 5.5",
    resolved_model: "claude-opus-5-5",
    is_default: true,
    efforts: [
      { value: "low" },
      { value: "medium" },
      { value: "high" },
      { value: "xhigh" },
      { value: "max" },
    ],
  },
  {
    id: "sonnet",
    label: "Sonnet 5.5",
    resolved_model: "claude-sonnet-5-5",
    is_default: false,
    efforts: [
      { value: "low" },
      { value: "medium" },
      { value: "high" },
      { value: "xhigh" },
      { value: "max" },
    ],
  },
  {
    id: "claude-opus-4-6",
    label: "Opus 4.6",
    resolved_model: "claude-opus-4-6",
    is_default: false,
    efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "max" }],
  },
  {
    id: "haiku",
    label: "Haiku 4.5",
    resolved_model: "claude-haiku-4-5-20251001",
    is_default: false,
    efforts: [],
  },
];

describe("ComposerModelQuickSwitch", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    resetComposerModelListingCache();
    fetchRuntimeModels.mockReset();
    fetchRuntimeModels.mockImplementation(async (runtime: string) => ({
      ok: true,
      result: {
        models: runtime === "claude" ? claudeModels : codexModels,
        complete: true,
        fetched_at: "2026-12-29T00:00:00Z",
      },
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("loads Codex models on open, caches defaults across mounts, and switches effort/model", async () => {
    const onSaveCommand = vi.fn(async () => ({ ok: true as const }));
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="codex"
          command=""
          canSwitch
          running
          pillAttribute="data-composer-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!;
    // 首次挂载不主动拉起 CLI，胶囊显示 Codex + 默认
    expect(fetchRuntimeModels).not.toHaveBeenCalled();
    expect(trigger.textContent).toBe("CodexruntimeEffortDefault");

    // 打开浮层才按需拉取模型列表，拿到真实默认模型与思考强度后胶囊同步升级
    await act(async () => trigger.click());
    expect(fetchRuntimeModels).toHaveBeenCalledWith("codex", { refresh: false });
    expect(trigger.textContent).toBe("GPT-5.4Medium");
    expect(document.querySelector('[data-composer-model-view="effort"]')).not.toBeNull();

    // 底部操作栏常驻占位防拖拽跳动，未改动时保存按钮禁用；刻度点不为 button，避免触屏 44px 规则撑爆轨道
    const initialApplyBtn = document.querySelector<HTMLButtonElement>(
      "[data-composer-model-apply]",
    )!;
    expect(initialApplyBtn).not.toBeNull();
    expect(initialApplyBtn.disabled).toBe(true);
    const stops = Array.from(document.querySelectorAll("[data-composer-effort-stop]"));
    expect(stops.length).toBeGreaterThan(1);
    expect(stops.every((el) => el.tagName !== "BUTTON")).toBe(true);

    // 点击 xhigh 档位圆点
    const xhighStop = document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!;
    await act(async () => xhighStop.click());
    expect(document.querySelector("[data-composer-effort-peak]")).not.toBeNull();
    expect(initialApplyBtn.disabled).toBe(false);

    // 切进模型列表并选择 gpt-5.4-mini（该模型不含 xhigh，应自动回退为默认思考强度）
    const openListBtn = document.querySelector<HTMLButtonElement>(
      "[data-composer-model-open-list]",
    )!;
    await act(async () => openListBtn.click());
    expect(document.querySelector('[data-composer-model-view="models"]')).not.toBeNull();

    const miniOption = document.querySelector<HTMLButtonElement>(
      '[data-composer-model-option="gpt-5.4-mini"]',
    )!;
    await act(async () => miniOption.click());
    expect(document.querySelector('[data-composer-model-view="effort"]')).not.toBeNull();
    expect(document.querySelector("[data-composer-effort-peak]")).toBeNull();

    // 在新模型上选 low
    const lowStop = document.querySelector<HTMLButtonElement>('[data-composer-effort-stop="low"]')!;
    await act(async () => lowStop.click());
    const slider = document.querySelector<HTMLElement>('[role="slider"]')!;
    const press = (key: string) =>
      act(async () => {
        slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    // The second model tops out at Medium. The animation follows the last
    // position, without implicitly applying the selection.
    await press("End");
    expect(slider.getAttribute("aria-valuetext")).toBe("Medium");
    expect(slider.closest("[data-composer-effort-peak]")).not.toBeNull();
    expect(onSaveCommand).not.toHaveBeenCalled();
    await press("ArrowLeft");
    expect(slider.closest("[data-composer-effort-peak]")).toBeNull();

    const applyBtn = document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!;
    await act(async () => applyBtn.click());

    expect(onSaveCommand).toHaveBeenCalledWith(
      expect.stringMatching(/-m gpt-5\.4-mini -c model_reasoning_effort=low$/),
      { allowDiscardBusy: false },
    );
  });

  it("displays Antigravity family + effort on pill and supports effort slider across family variants", async () => {
    fetchRuntimeModels.mockResolvedValueOnce({
      ok: true,
      result: {
        models: [
          { id: "gemini-4-neon-low", label: "Gemini Neon (Low)", is_default: false, efforts: [] },
          { id: "gemini-4-neon-high", label: "Gemini Neon (High)", is_default: false, efforts: [] },
          {
            id: "gemini-4-neon-xhigh",
            label: "Gemini Neon (XHigh)",
            is_default: false,
            efforts: [],
          },
          {
            id: "claude-opus-5-5-high",
            label: "Claude Opus 5.5 (High)",
            is_default: false,
            efforts: [],
          },
        ],
        complete: true,
        fetched_at: "2026-12-29T00:00:00Z",
      },
    });
    const onSaveCommand = vi.fn(async () => ({ ok: true as const }));
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="antigravity"
          command="agy --dangerously-skip-permissions --model gemini-4-neon-high"
          canSwitch
          pillAttribute="data-chet-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-chet-runtime-pill]")!;
    // 未拉列表前已能从 slug 拆出模型与思考强度
    expect(trigger.textContent).toBe("gemini-4-neonHigh");

    await act(async () => trigger.click());
    // 拉取列表后胶囊自动升级为可读模型系列名 + 思考强度，且自动展示分档滑块
    expect(trigger.textContent).toBe("Gemini NeonHigh");
    expect(document.querySelector('[data-composer-model-view="effort"]')).not.toBeNull();
    expect(document.querySelector("[data-composer-effort-slider]")).not.toBeNull();
    expect(document.querySelector("[data-composer-effort-peak]")).toBeNull();

    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-composer-effort-stop="xhigh"]')!.click(),
    );
    expect(document.querySelector("[data-composer-effort-peak]")).not.toBeNull();
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
    );

    expect(onSaveCommand).toHaveBeenCalledWith(
      "agy --dangerously-skip-permissions --model gemini-4-neon-xhigh",
      { allowDiscardBusy: false },
    );
  });

  it("uses the thumb travel for both end stops on a six-position slider", async () => {
    const save = vi.fn();
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="claude"
          command="claude --model opus --effort high"
          pillAttribute="data-composer-runtime-pill"
          canSwitch
          onSaveCommand={save}
        />,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
    );
    const slider = document.querySelector<HTMLElement>('[role="slider"]')!;
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(72, 224, 246, 32));
    const point = (type: string, clientX: number) =>
      act(async () => {
        slider.dispatchEvent(new PointerEvent(type, { clientX, pointerId: 1, bubbles: true }));
      });
    await point("pointerdown", 292);
    expect(slider.getAttribute("aria-valuetext")).toBe("Max");
    expect(slider.closest("[data-composer-effort-peak]")).not.toBeNull();
    await point("pointermove", 98);
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    expect(slider.closest("[data-composer-effort-peak]")).toBeNull();
    await point("pointerup", 98);
    expect(save).not.toHaveBeenCalled();
  });

  it("shows in-popover busy confirmation without window.confirm when save requests it", async () => {
    const onSaveCommand = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, needsBusyConfirm: true })
      .mockResolvedValueOnce({ ok: true as const });
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="claude"
          command="claude --model sonnet --effort low"
          canSwitch
          running
          pillAttribute="data-chet-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    await act(async () =>
      host.querySelector<HTMLButtonElement>("button[data-chet-runtime-pill]")!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-composer-effort-stop="max"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
    );

    const confirmBox = document.querySelector("[data-composer-model-busy-confirm]");
    expect(confirmBox).not.toBeNull();
    expect(confirmBox?.textContent).toContain("modals:codexVoiceAnalystSettingsDiscardConfirm");

    const confirmButtons = confirmBox!.querySelectorAll<HTMLButtonElement>("button");
    await act(async () => confirmButtons[1]!.click());

    expect(onSaveCommand).toHaveBeenLastCalledWith("claude --model sonnet --effort max", {
      allowDiscardBusy: true,
    });
  });

  it("keeps confirmation actionable if a legacy busy response refreshes the saved command", async () => {
    const save = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, needsBusyConfirm: true })
      .mockResolvedValueOnce({ ok: true });
    const render = (effort: string) =>
      act(async () =>
        root.render(
          <ComposerModelQuickSwitch
            runtime="claude"
            subjectLabel="Alpha"
            command={`claude --model sonnet --effort ${effort}`}
            canSwitch
            running
            pillAttribute="data-composer-runtime-pill"
            onSaveCommand={save}
          />,
        ),
      );
    await render("low");
    await act(async () =>
      host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLElement>('[data-composer-effort-stop="max"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
    );
    await render("max");
    const prompt = document.querySelector("[data-composer-model-busy-confirm]")!;
    expect(prompt.textContent).toContain("runtimeModelBusy:Alpha");
    expect(prompt.textContent).not.toContain("codexVoiceAnalystSettingsDiscardConfirm");
    await act(async () => prompt.querySelectorAll("button")[1].click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("claude --model sonnet --effort max", {
      allowDiscardBusy: true,
    });
    expect(document.querySelector("[data-composer-model-popover]")).toBeNull();
  });

  it("renders a non-interactive static pill when switching is disabled or runtime is unsupported", async () => {
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="codex"
          command="codex -m gpt-5.4 -c model_reasoning_effort=high"
          canSwitch={false}
          pillAttribute="data-composer-runtime-pill"
        />,
      ),
    );
    expect(host.querySelector("button[data-composer-runtime-pill]")).toBeNull();
    const span = host.querySelector("span[data-composer-runtime-pill]");
    expect(span).not.toBeNull();
    expect(span?.textContent).toBe("gpt-5.4High");
  });

  it("aligns Antigravity slider to split effectiveModel + effectiveEffort when command omits --model and uses save label for live swap", async () => {
    fetchRuntimeModels.mockResolvedValueOnce({
      ok: true,
      result: {
        models: [
          { id: "gemini-4-neon-low", label: "Gemini Neon (Low)", is_default: false, efforts: [] },
          { id: "gemini-4-neon-high", label: "Gemini Neon (High)", is_default: false, efforts: [] },
          {
            id: "gemini-4-neon-xhigh",
            label: "Gemini Neon (XHigh)",
            is_default: false,
            efforts: [],
          },
        ],
        complete: true,
        fetched_at: "2026-12-29T00:00:00Z",
      },
    });
    const onSaveCommand = vi.fn(async () => ({ ok: true as const }));
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="antigravity"
          command="agy --dangerously-skip-permissions"
          effectiveModel="gemini-4-neon"
          effectiveEffort="high"
          canSwitch
          running
          pillAttribute="data-composer-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!;
    // 没拉模型列表前已能基于后端上报显示真实模型和思考强度
    expect(trigger.textContent).toBe("gemini-4-neonHigh");

    await act(async () => trigger.click());
    expect(trigger.textContent).toBe("Gemini NeonHigh");
    // 自动对齐到 Gemini Neon 的 High 档位（索引 1）
    const slider = document.querySelector("[data-composer-effort-slider]")!;
    expect(slider.getAttribute("aria-valuenow")).toBe("1");

    await act(async () =>
      document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!.click(),
    );
    const applyBtn = document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!;
    // 运行中 Antigravity 切换明确模型走在线热切，按钮显示保存而非保存并重启
    expect(applyBtn.textContent).toBe("runtimeModelSave");
    await act(async () => applyBtn.click());
    expect(onSaveCommand).toHaveBeenCalledWith(
      "agy --dangerously-skip-permissions --model gemini-4-neon-xhigh",
      { allowDiscardBusy: false },
    );
  });

  it("loads Claude models dynamically, maps live resolvedModel to displayName, and drops unsupported efforts on switch", async () => {
    const onSaveCommand = vi.fn(async () => ({ ok: true as const }));
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="claude"
          command="claude --dangerously-skip-permissions --effort xhigh"
          effectiveModel="claude-opus-5-5"
          effectiveEffort="xhigh"
          canSwitch
          running
          pillAttribute="data-chet-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-chet-runtime-pill]")!;
    expect(fetchRuntimeModels).not.toHaveBeenCalled();

    await act(async () => trigger.click());
    expect(fetchRuntimeModels).toHaveBeenCalledWith("claude", { refresh: false });
    // 后端回报的完整模型 ID `claude-opus-5-5` 自动映射为展示名 `Opus 5.5`
    expect(trigger.textContent).toBe("Opus 5.5XHigh");
    expect(document.querySelector('[data-composer-effort-stop="xhigh"]')).not.toBeNull();

    // 切进模型列表并选择不支持 xhigh 的 Opus 4.6，应自动清除 xhigh 回到默认思考强度
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-composer-model-open-list]")!.click(),
    );
    expect(document.querySelector("[data-composer-model-refresh]")).not.toBeNull();
    const opus46 = document.querySelector<HTMLButtonElement>(
      '[data-composer-model-option="claude-opus-4-6"]',
    )!;
    expect(opus46.textContent).toContain("Opus 4.6");
    await act(async () => opus46.click());
    expect(document.querySelector('[data-composer-effort-stop="xhigh"]')).toBeNull();

    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
    );
    expect(onSaveCommand).toHaveBeenCalledWith(
      "claude --dangerously-skip-permissions --model claude-opus-4-6",
      { allowDiscardBusy: false },
    );
  });
});
