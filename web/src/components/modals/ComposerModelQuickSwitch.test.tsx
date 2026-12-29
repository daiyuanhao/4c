// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ComposerModelQuickSwitch } from "./ComposerModelQuickSwitch";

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

describe("ComposerModelQuickSwitch", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    fetchRuntimeModels.mockReset();
    fetchRuntimeModels.mockResolvedValue({
      ok: true,
      result: { models: codexModels, complete: true, fetched_at: "2026-12-29T00:00:00Z" },
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("switches Codex reasoning effort via slider and model via list without changing runtime", async () => {
    const onSaveCommand = vi.fn(async () => ({ ok: true as const }));
    await act(async () =>
      root.render(
        <ComposerModelQuickSwitch
          runtime="codex"
          command="codex -m gpt-5.4 -c model_reasoning_effort=medium"
          canSwitch
          running
          pillAttribute="data-composer-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!;
    expect(trigger.textContent).toBe("gpt-5.4Medium");

    // 打开浮层，默认停在思考强度滑块视图
    await act(async () => trigger.click());
    expect(document.querySelector('[data-composer-model-view="effort"]')).not.toBeNull();
    expect(fetchRuntimeModels).toHaveBeenCalledWith("codex", { refresh: false });

    // 点击 xhigh 档位圆点
    const xhighStop = document.querySelector<HTMLButtonElement>(
      '[data-composer-effort-stop="xhigh"]',
    )!;
    await act(async () => xhighStop.click());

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
    // 选完支持独立思考强度的模型后自动回到滑块视图
    expect(document.querySelector('[data-composer-model-view="effort"]')).not.toBeNull();

    // 在新模型上选 low
    const lowStop = document.querySelector<HTMLButtonElement>('[data-composer-effort-stop="low"]')!;
    await act(async () => lowStop.click());

    const applyBtn = document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!;
    await act(async () => applyBtn.click());

    expect(onSaveCommand).toHaveBeenCalledWith(
      "codex -m gpt-5.4-mini -c model_reasoning_effort=low",
      { allowDiscardBusy: false },
    );
  });

  it("opens directly to model list for Antigravity which has no separate effort", async () => {
    fetchRuntimeModels.mockResolvedValueOnce({
      ok: true,
      result: {
        models: [
          {
            id: "claude-opus-4-6-thinking",
            label: "Claude Opus 4.6 (Thinking)",
            is_default: false,
            efforts: [],
          },
          { id: "gemini-3-pro-high", label: "Gemini 3 Pro (High)", is_default: true, efforts: [] },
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
          command="agy --dangerously-skip-permissions --model gemini-3-pro-high"
          canSwitch
          pillAttribute="data-chet-runtime-pill"
          onSaveCommand={onSaveCommand}
        />,
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>("button[data-chet-runtime-pill]")!;
    await act(async () => trigger.click());
    expect(document.querySelector('[data-composer-model-view="models"]')).not.toBeNull();
    expect(document.querySelector("[data-composer-effort-slider]")).toBeNull();

    const opusOption = document.querySelector<HTMLButtonElement>(
      '[data-composer-model-option="claude-opus-4-6-thinking"]',
    )!;
    await act(async () => opusOption.click());
    const applyBtn = document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!;
    await act(async () => applyBtn.click());

    expect(onSaveCommand).toHaveBeenCalledWith(
      "agy --dangerously-skip-permissions --model claude-opus-4-6-thinking",
      { allowDiscardBusy: false },
    );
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

    const confirmButtons = confirmBox!.querySelectorAll<HTMLButtonElement>("button");
    await act(async () => confirmButtons[1]!.click());

    expect(onSaveCommand).toHaveBeenLastCalledWith("claude --model sonnet --effort max", {
      allowDiscardBusy: true,
    });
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
});
