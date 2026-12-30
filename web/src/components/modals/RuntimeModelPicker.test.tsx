// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { resetComposerModelListingCache } from "./useRuntimeModelListing";
import { ComposerModelQuickSwitch } from "./ComposerModelQuickSwitch";
import { useGroupStore } from "../../stores";
import { useUIStore } from "../../stores/useUIStore";
import { clearAuthToken } from "../../services/api/base";
import { RuntimeModelPicker } from "./RuntimeModelPicker";
import type { ModelRuntime } from "./runtimeModelCommand";
import { StructuredRuntimeSettingsFields } from "./StructuredRuntimeSettingsFields";
import { chetSettingsFormStub } from "../../features/chet/chetTestSupport";

const { fetchRuntimeModels } = vi.hoisted(() => ({ fetchRuntimeModels: vi.fn() }));
vi.mock("../../services/api/system", async (original) => ({
  ...(await original<typeof import("../../services/api/system")>()),
  fetchRuntimeModels,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));

const codexModels = [
  {
    id: "gpt-6.3-astra",
    label: "GPT-6.3-Astra",
    is_default: true,
    default_effort: "medium",
    efforts: [{ value: "low" }, { value: "medium" }, { value: "persistent" }],
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6-Luna",
    is_default: false,
    default_effort: "medium",
    efforts: [{ value: "low" }, { value: "medium" }],
  },
];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetComposerModelListingCache();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fetchRuntimeModels
    .mockReset()
    .mockResolvedValue({
      ok: true,
      result: { complete: true, fetched_at: "", models: codexModels },
    });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  resetComposerModelListingCache();
  host.remove();
});

async function render(runtime: ModelRuntime, command: string, onCommandChange = vi.fn()) {
  await act(async () =>
    root.render(
      <RuntimeModelPicker runtime={runtime} command={command} onCommandChange={onCommandChange} />,
    ),
  );
  return onCommandChange;
}

async function openModels() {
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="runtimeModel"]')!
      .click(),
  );
}

async function choose(label: string) {
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes(label),
  );
  await act(async () => option!.click());
}

it("shares one Antigravity read with the composer and keeps choices during refresh and temporary errors", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000000);
  const result = {
    models: [{ id: "neon", label: "Neon", efforts: [], is_default: true }],
    complete: true,
  };
  fetchRuntimeModels.mockResolvedValue({ ok: true, result });
  await render("antigravity", "agy");
  await openModels();
  await act(async () =>
    root.render(
      <ComposerModelQuickSwitch
        runtime="antigravity"
        canSwitch
        pillAttribute="data-composer-runtime-pill"
        onSaveCommand={vi.fn()}
      />,
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>("[data-composer-runtime-pill]")!;
  await act(async () => trigger.click());
  expect(document.body.textContent).toContain("Neon");
  expect(fetchRuntimeModels).toHaveBeenCalledTimes(1);
  await act(async () => trigger.click());
  clock.mockReturnValue(2000000);
  let finish!: (response: unknown) => void;
  fetchRuntimeModels.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => trigger.click());
  expect(fetchRuntimeModels).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Neon");
  expect(document.body.textContent).not.toContain("runtimeModelsLoading");
  await act(async () => finish({ ok: false, error: { code: "NETWORK_ERROR" } }));
  expect(document.body.textContent).toContain("Neon");
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-composer-model-refresh]")!.click(),
  );
  expect(fetchRuntimeModels).toHaveBeenLastCalledWith("antigravity", { refresh: true });
  expect(fetchRuntimeModels).toHaveBeenCalledTimes(3);
});

it("restores a complete listing only for its owner and ignores an outstanding read after sign-out", async () => {
  const before = useUIStore.getState();
  const key = "cccc.runtime-models.v1.codex";
  try {
    useUIStore.setState({ isWebAdmin: true, webIdentityKey: "fixture-a" });
    sessionStorage.setItem(
      key,
      JSON.stringify({ identity: "fixture-a", models: codexModels, refreshAt: Date.now() + 5000 }),
    );
    await render("codex", "codex");
    await openModels();
    expect(host.textContent).toContain("GPT-6.3-Astra");
    expect(fetchRuntimeModels).not.toHaveBeenCalled();
    await act(async () => useUIStore.setState({ webIdentityKey: "fixture-b" }));
    expect(host.textContent).not.toContain("GPT-6.3-Astra");
    let finish!: (response: unknown) => void;
    fetchRuntimeModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => root.render(null));
    await render("codex", "codex");
    await openModels();
    expect(fetchRuntimeModels).toHaveBeenCalledTimes(1);
    await act(async () => clearAuthToken());
    await act(async () => finish({ ok: true, result: { models: codexModels, complete: true } }));
    expect(host.textContent).not.toContain("GPT-6.3-Astra");
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally {
    await act(async () => useUIStore.setState(before, true));
  }
});

it("lists Codex models only when a menu opens, then names the defaults", async () => {
  await render("codex", "codex --search");
  expect(fetchRuntimeModels).not.toHaveBeenCalled();
  await openModels();
  expect(fetchRuntimeModels).toHaveBeenCalledWith("codex", { refresh: false });
  const text = host.textContent || "";
  expect(text).toContain("runtimeModelDefaultNamed:GPT-6.3-Astra");
  expect(text).toContain("runtimeEffortDefaultNamed:medium");
  expect(text).toContain("runtimeModelsRefresh");
  expect(text).not.toContain("runtimeModelsHint");
});

it("shows the model already in the command, even one the CLI does not list", async () => {
  await render("codex", "codex --search -m gpt-6-luna -c model_reasoning_effort=low");
  await openModels();
  expect(host.textContent).toContain("GPT-6-Luna");
  await render("codex", "codex --search -m my-private-model");
  expect(host.textContent).toContain("my-private-model");
});

it("refreshes past the cache and explains a missing CLI", async () => {
  fetchRuntimeModels.mockResolvedValueOnce({
    ok: false,
    error: { code: "runtime_not_installed", message: "" },
  });
  await render("codex", "codex --search");
  await openModels();
  expect(host.textContent).toContain("runtimeModelsNotInstalled");
  const refresh = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "runtimeModelsRefresh",
  );
  await act(async () => refresh!.click());
  expect(fetchRuntimeModels).toHaveBeenLastCalledWith("codex", { refresh: true });
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it("lists Claude models from the installed CLI and falls back to presets when unavailable", async () => {
  fetchRuntimeModels.mockResolvedValueOnce({
    ok: true,
    result: {
      complete: true,
      fetched_at: "",
      models: [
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
      ],
    },
  });
  const onChange = await render("claude", "");
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('[aria-label="runtimeEffort"]')).not.toBeNull();
  expect(fetchRuntimeModels).not.toHaveBeenCalled();
  await openModels();
  expect(fetchRuntimeModels).toHaveBeenCalledWith("claude", { refresh: false });
  expect(host.textContent).toContain("runtimeModelDefaultNamed:Opus 5.5");
  expect(document.body.textContent).toContain("Opus 4.6");
  await choose("Opus 4.6");
  // An empty command is the default Claude command, so the choice is added to it.
  expect(onChange).toHaveBeenCalledWith(
    "claude --dangerously-skip-permissions --model claude-opus-4-6",
  );

  // Unavailable CLI falls back to built-in aliases instead of wiping the menu.
  await act(async () => resetComposerModelListingCache());
  fetchRuntimeModels.mockResolvedValueOnce({
    ok: false,
    error: { code: "runtime_models_unavailable", message: "" },
  });
  await render("claude", "");
  await openModels();
  expect(document.body.textContent).toContain("Opus");
  expect(host.textContent).toContain("runtimeModelsFailed");
});

it("lists Antigravity models and writes only --model", async () => {
  fetchRuntimeModels.mockResolvedValue({
    ok: true,
    result: {
      complete: true,
      fetched_at: "",
      models: [
        { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", is_default: false, efforts: [] },
      ],
    },
  });
  const onChange = await render("antigravity", "agy --dangerously-skip-permissions");
  expect(host.querySelector('[aria-label="runtimeEffort"]')).toBeNull();
  await openModels();
  expect(fetchRuntimeModels).toHaveBeenCalledWith("antigravity", { refresh: false });
  await choose("Gemini 4 Neon (High)");
  expect(onChange).toHaveBeenCalledWith(
    "agy --dangerously-skip-permissions --model gemini-4-neon-high",
  );
});

it("chooses a model while editing Chet and returns to its default command", async () => {
  fetchRuntimeModels.mockResolvedValue({
    ok: true,
    result: {
      complete: true,
      models: [{ id: "neon", label: "Neon", efforts: [], is_default: false }],
    },
  });
  useGroupStore.setState({ runtimeDetectionStatus: "ready" });
  const form = chetSettingsFormStub({ defaultCommand: "agy" });
  const settings = { ...form.settings, runtime: "antigravity" };
  const show = (command: string) =>
    act(async () =>
      root.render(
        <StructuredRuntimeSettingsFields
          form={{ ...form, settings: { ...settings, command } }}
          role="chet"
        />,
      ),
    );
  await show("");
  await openModels();
  await choose("Neon");
  expect(form.setCommand).toHaveBeenCalledWith("agy --model neon");
  await show("agy --model neon");
  await openModels();
  await choose("runtimeModelDefault");
  expect(form.setUseDefaultCommand).toHaveBeenCalledWith(true);
});
