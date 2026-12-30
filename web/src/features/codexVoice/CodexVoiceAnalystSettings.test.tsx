// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useCodexVoiceAnalystSettings } from "./useCodexVoiceAnalystSettings";
import {
  CodexVoiceAnalystSettings,
  CodexVoiceAnalystSettingsFields,
} from "./CodexVoiceAnalystSettings";
import type { CodexVoiceSessionController } from "./useCodexVoiceSessionController";
import { chetSettingsFormStub } from "../chet/chetTestSupport";

const api = vi.hoisted(() => ({
  fetchSettings: vi.fn(),
  listProfiles: vi.fn(),
  updateSettings: vi.fn(),
  dismissConfirmation: vi.fn(),
  upsertProfile: vi.fn(),
  copyVoiceSecrets: vi.fn(),
  updateProfileEnv: vi.fn(),
}));

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("../voice/NativeSessionTerminal", () => ({
  NativeSessionTerminal: ({ generation }: { generation: string }) => (
    <div data-connected-terminal={generation} />
  ),
}));
vi.mock("../../services/api", () => ({
  fetchCodexVoiceAnalystSettings: api.fetchSettings,
  listActorProfiles: api.listProfiles,
  updateCodexVoiceAnalystSettings: api.updateSettings,
  dismissChetSettingsConfirmation: api.dismissConfirmation,
  upsertActorProfile: api.upsertProfile,
  copyVoiceAnalystPrivateEnvToProfile: api.copyVoiceSecrets,
  updateProfilePrivateEnv: api.updateProfileEnv,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const customSettings = {
  runtime: "codex",
  command: [],
  profile_id: "",
  profile_scope: "global" as const,
  profile_owner: "",
};

const teardownCase = () => {
  api.fetchSettings.mockReset();
  api.dismissConfirmation.mockReset();
  api.listProfiles.mockReset();
  api.updateSettings.mockReset();
  api.upsertProfile.mockReset();
  api.copyVoiceSecrets.mockReset();
  api.updateProfileEnv.mockReset();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "confirm");
  Reflect.deleteProperty(window, "prompt");
  document.body.innerHTML = "";
};
afterEach(teardownCase);

function controller(
  overrides: Partial<CodexVoiceSessionController> = {},
): CodexVoiceSessionController {
  return {
    isEngaged: false,
    analyst: null,
    readiness: {
      analyst_runtime: "codex",
      analyst_runtime_available: true,
      supported_modes: ["assistant", "persona"],
      realtime_credentials_available: true,
    },
    refresh: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as CodexVoiceSessionController;
}

function buttonWithText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`);
  return button;
}

async function renderSettings(sessionController = controller()) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(<CodexVoiceAnalystSettings active controller={sessionController} />),
  );
  await act(async () => undefined);
  return { host, root };
}

describe("CodexVoiceAnalystSettings", () => {
  it.each(["custom", "profile"] as const)(
    "keeps the %s Claude review in Advanced, disconnected until opened",
    async (mode) => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      const base = chetSettingsFormStub();
      const profile = {
        id: "assistant",
        scope: "global" as const,
        owner_id: "",
        name: "Assistant",
        runtime: "claude",
        runner: "pty" as const,
        submit: "enter" as const,
        env: {},
        revision: 1,
        created_at: "",
        updated_at: "",
        command: [],
        runtime_mode: "default" as const,
      };
      const form = chetSettingsFormStub({
        mode,
        ...(mode === "profile"
          ? { selectedProfile: profile, compatibleProfiles: [profile] }
          : { settings: { ...base.settings, runtime: "claude", runtime_mode: "structured" } }),
        hasChanges: true,
        error: "Review folder trust in Advanced",
        settingsConfirmation: "chet-confirm-sample",
      });
      try {
        await act(async () =>
          root.render(<CodexVoiceAnalystSettingsFields form={form} controller={controller()} />),
        );
        const advanced = host.querySelector<HTMLDetailsElement>("details[data-runtime-advanced]")!;
        const summary = advanced.querySelector("summary")!;
        expect(advanced.open).toBe(false);
        expect(summary.querySelector('[role="alert"]')?.textContent).toBe(form.error);
        expect(host.querySelector("[data-connected-terminal]")).toBeNull();
        await act(async () => summary.click());
        expect(advanced.textContent).toContain("actors:structuredMode.option");
        expect(
          advanced.querySelector('[data-connected-terminal="chet-confirm-sample"]'),
        ).not.toBeNull();
        if (mode === "profile")
          expect(advanced.textContent).not.toContain("secretManager.addVariable");
        await act(async () => summary.click());
        expect(host.querySelector("[data-connected-terminal]")).toBeNull();
        expect(form.save).not.toHaveBeenCalled();
        expect(form.discard).not.toHaveBeenCalled();
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    },
  );

  it("keeps a shorter Antigravity override and saves the exact default as an empty command", async () => {
    let firstIter = true;
    for (const command of [[], ["agy"], ["agy", "--dangerously-skip-permissions"]]) {
      if (!firstIter) {
        await teardownCase();
      }
      firstIter = false;
      const settings = { ...customSettings, runtime: "antigravity", runtime_mode: "acp", command };
      api.fetchSettings.mockResolvedValue({ ok: true, result: { settings, environment_keys: [] } });
      api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
      api.updateSettings.mockResolvedValue({
        ok: true,
        result: { analyst: null, restarted: false, started_new_session: false },
      });
      const { host, root } = await renderSettings();
      const advanced = host.querySelector("details")!;
      expect(advanced.open).toBe(false);
      await act(async () => advanced.querySelector("summary")!.click());
      const toggle = advanced.querySelector('input[type="checkbox"]');
      if (!(toggle instanceof HTMLInputElement)) throw new Error("default command toggle missing");
      const custom = command.length === 1;
      expect(toggle.checked).toBe(!custom);
      const input = advanced.querySelector(
        'input[placeholder="agy --dangerously-skip-permissions"]',
      );
      if (custom) {
        expect(input).toBeInstanceOf(HTMLInputElement);
        expect((input as HTMLInputElement).value).toBe("agy");
      } else {
        expect(host.textContent).toContain("agy --dangerously-skip-permissions");
        expect(input).toBeNull();
      }
      expect(api.updateSettings).not.toHaveBeenCalled();

      await act(async () => toggle.click());
      await act(async () => buttonWithText(host, "codexVoiceAnalystSettingsSave").click());
      expect(api.updateSettings).toHaveBeenCalledWith({
        settings: { ...settings, command: "" },
        environmentSet: {},
        environmentUnset: [],
        environmentClear: false,
        discardCurrentWork: false,
      });
      await act(async () => root.unmount());
    }
  });

  it("keeps the required command outside Advanced when the runtime has no default", async () => {
    api.fetchSettings.mockResolvedValue({
      ok: true,
      result: { settings: { ...customSettings, runtime: "custom" }, environment_keys: [] },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    const { host, root } = await renderSettings();
    const input = host.querySelector('input[placeholder="/path/to/custom-agent --option"]')!;
    expect(input.closest("details")).toBeNull();
    expect(host.textContent).not.toContain("useRuntimeDefaultCommand");
    await act(async () => root.unmount());
  });

  it("preserves unsaved drafts across tab changes (profiles loaded: ) until discarded", async () => {
    let firstIter = true;
    for (const profilesOk of [true, false]) {
      if (!firstIter) {
        await teardownCase();
      }
      firstIter = false;
      api.fetchSettings.mockResolvedValue({
        ok: true,
        result: { settings: customSettings, environment_keys: [] },
      });
      api.listProfiles.mockResolvedValue(
        profilesOk
          ? { ok: true, result: { profiles: [] } }
          : { ok: false, error: { message: "unavailable" } },
      );
      const sessionController = controller();
      const { host, root } = await renderSettings(sessionController);
      const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      await act(async () => toggle.click());
      expect(toggle.checked).toBe(false);
      await act(async () =>
        root.render(<CodexVoiceAnalystSettings active={false} controller={sessionController} />),
      );
      await act(async () =>
        root.render(<CodexVoiceAnalystSettings active controller={sessionController} />),
      );
      expect(api.fetchSettings).toHaveBeenCalledOnce();
      expect(toggle.checked).toBe(false);
      expect(host.textContent).toContain("codexVoiceUnsavedChanges");
      expect(api.updateSettings).not.toHaveBeenCalled();
      await act(async () => buttonWithText(host, "codexVoiceDiscardChanges").click());
      expect(toggle.checked).toBe(true);
      expect(host.textContent).not.toContain("codexVoiceUnsavedChanges");
      await act(async () => root.unmount());
    }
  });
  it("allows an explicit runtime switch while Analyst work is still active", async () => {
    api.fetchSettings.mockResolvedValue({
      ok: true,
      result: { settings: customSettings, environment_keys: [] },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    api.updateSettings.mockResolvedValue({
      ok: true,
      result: { analyst: null, restarted: true, started_new_session: true, discarded_work: true },
    });
    const confirm = vi.fn(() => false);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    const { host, root } = await renderSettings(
      controller({
        analyst: {
          generation: "analyst-1",
          tui_ready: true,
          phase: "working",
          last_result: "",
          warning: "",
        },
      }),
    );

    const toggle = host.querySelector('input[type="checkbox"]');
    if (!(toggle instanceof HTMLInputElement)) throw new Error("default command toggle missing");
    await act(async () => toggle.click());
    const input = host.querySelector<HTMLInputElement>('input[placeholder="codex"]')!;
    const command = "'/opt/test tools/codex' --model fixture --profile demo";
    for (const value of ["", command]) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(input.isConnected).toBe(true);
    }

    expect(host.textContent).toContain("codexVoiceAnalystSettingsWorkActive");
    const save = buttonWithText(host, "codexVoiceAnalystSettingsApplyRestart");
    expect(save.disabled).toBe(false);
    await act(async () => save.click());

    // 即使桌面 WebView 抑制 window.confirm（直接返回 false），也通过应用内弹窗完成确认。
    expect(confirm).not.toHaveBeenCalled();
    const dialog = document.body.querySelector<HTMLElement>("[data-chet-save-confirm]");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("codexVoiceAnalystSettingsDiscardConfirm");
    expect(api.updateSettings).not.toHaveBeenCalled();
    await act(async () => buttonWithText(dialog!, "codexVoiceAnalystSettingsApplyRestart").click());

    expect(document.body.querySelector("[data-chet-save-confirm]")).toBeNull();
    expect(api.updateSettings).toHaveBeenCalledWith({
      settings: { ...customSettings, runtime_mode: "structured", command },
      environmentSet: {},
      environmentUnset: [],
      environmentClear: false,
      discardCurrentWork: true,
    });
    await act(async () => root.unmount());
  });

  it("confirms runtime identity switch in-app even when window.confirm is suppressed", async () => {
    api.fetchSettings.mockResolvedValue({
      ok: true,
      result: { settings: { ...customSettings, runtime: "claude" }, environment_keys: [] },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    api.updateSettings.mockResolvedValue({
      ok: true,
      result: { analyst: null, restarted: true, started_new_session: true, discarded_work: false },
    });
    const confirm = vi.fn(() => false);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    const { host, root } = await renderSettings(
      controller({
        analyst: {
          generation: "analyst-1",
          tui_ready: false,
          structured: true,
          phase: "ready",
          last_result: "",
          warning: "",
        },
      }),
    );

    const combobox = host.querySelector<HTMLButtonElement>('[role="combobox"]');
    if (!combobox) throw new Error("runtime combobox missing");
    await act(async () => combobox.click());
    const antigravityOption = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent?.includes("Antigravity"));
    if (!antigravityOption) throw new Error("Antigravity option missing");
    await act(async () => antigravityOption.click());

    await act(async () => buttonWithText(host, "codexVoiceAnalystSettingsApplyRestart").click());
    expect(confirm).not.toHaveBeenCalled();
    const firstDialog = document.body.querySelector<HTMLElement>("[data-chet-save-confirm]");
    expect(firstDialog?.textContent).toContain("codexVoiceAnalystIdentityChangeConfirm");

    // 取消确认不发起保存请求
    await act(async () => buttonWithText(firstDialog!, "common:cancel").click());
    expect(document.body.querySelector("[data-chet-save-confirm]")).toBeNull();
    expect(api.updateSettings).not.toHaveBeenCalled();

    // 再次点击并确认后完成保存并重启
    await act(async () => buttonWithText(host, "codexVoiceAnalystSettingsApplyRestart").click());
    const secondDialog = document.body.querySelector<HTMLElement>("[data-chet-save-confirm]");
    await act(async () =>
      buttonWithText(secondDialog!, "codexVoiceAnalystSettingsApplyRestart").click(),
    );

    expect(api.updateSettings).toHaveBeenCalledWith({
      settings: { ...customSettings, runtime: "antigravity", runtime_mode: "acp", command: "" },
      environmentSet: {},
      environmentUnset: [],
      environmentClear: false,
      discardCurrentWork: false,
    });
    await act(async () => root.unmount());
  });

  it("uses the same runtime mode and private environment controls as Actor editing", async () => {
    api.fetchSettings.mockResolvedValue({
      ok: true,
      result: { settings: customSettings, environment_keys: ["OPENAI_API_KEY"] },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });

    const { host, root } = await renderSettings();

    expect(host.textContent).toContain("creationMode");
    expect(host.textContent).toContain("customAgent");
    expect(host.textContent).toContain("fromActorProfile");
    expect(host.textContent).toContain("useRuntimeDefaultCommand");
    expect(host.textContent).toContain("secretManager.addVariable");
    expect(host.textContent).toContain("secretManager.batchPaste");
    expect(host.querySelector("details")?.open).toBe(false);
    await act(async () => buttonWithText(host, "fromActorProfile").click());
    expect(host.textContent).toContain("codexVoiceAnalystCompatibleProfilesEmpty");
    expect(host.textContent).not.toContain("secretManager.addVariable");
    await act(async () => root.unmount());
  });

  it("shows the temporary OpenCode model synchronization guidance only for OpenCode", async () => {
    api.fetchSettings.mockResolvedValue({
      ok: true,
      result: { settings: { ...customSettings, runtime: "opencode" }, environment_keys: [] },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });

    const { host, root } = await renderSettings();

    expect(host.textContent).toContain("opencodeManagedModelHint");
    await act(async () => root.unmount());
  });

  it("saves Analyst draft and retries a failure against the same Profile", async () => {
    let firstIter = true;
    for (const failure of ["none", "copy", "environment"]) {
      if (!firstIter) {
        await teardownCase();
      }
      firstIter = false;
      api.fetchSettings.mockResolvedValue({
        ok: true,
        result: { settings: customSettings, environment_keys: ["ZAI_API_KEY"] },
      });
      api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
      const profile = {
        id: "voice-zai",
        name: "Voice ZAI",
        scope: "global",
        owner_id: "",
        runtime: "codex",
        runner: "pty",
        command: [],
        submit: "enter",
        env: {},
        created_at: "2026-09-02T00:00:00Z",
        updated_at: "2026-09-02T00:00:00Z",
        revision: 1,
      };
      api.upsertProfile.mockResolvedValue({ ok: true, result: { profile } });
      api.copyVoiceSecrets.mockResolvedValue({
        ok: true,
        result: { profile_id: profile.id, keys: ["ZAI_API_KEY"] },
      });
      api.updateProfileEnv.mockResolvedValue({
        ok: true,
        result: { profile_id: profile.id, keys: [] },
      });
      api.updateSettings.mockResolvedValue({
        ok: true,
        result: { analyst: null, restarted: false, started_new_session: false },
      });
      if (failure === "copy")
        api.copyVoiceSecrets.mockResolvedValueOnce({
          ok: false,
          error: { message: "copy failed" },
        });
      if (failure === "environment")
        api.updateProfileEnv.mockResolvedValueOnce({
          ok: false,
          error: { message: "environment failed" },
        });
      Object.defineProperty(window, "prompt", {
        configurable: true,
        value: vi.fn().mockReturnValue("Voice ZAI"),
      });
      const { host, root } = await renderSettings();

      await act(async () => buttonWithText(host, "secretManager.clearAllAction").click());
      await act(async () => buttonWithText(host, "addToActorProfiles").click());
      if (failure !== "none") {
        expect(host.textContent).toContain("codexVoiceAnalystProfileSaveFailed");
        await act(async () => buttonWithText(host, "addToActorProfiles").click());
        expect(api.upsertProfile.mock.calls[1][0].id).toBe("voice-zai");
        expect(api.upsertProfile.mock.calls[1][1]).toBe(1);
        expect(window.prompt).toHaveBeenCalledTimes(1);
        expect(api.copyVoiceSecrets).toHaveBeenCalledTimes(failure === "copy" ? 2 : 1);
      }

      expect(api.upsertProfile).toHaveBeenCalledWith(
        {
          id: undefined,
          name: "Voice ZAI",
          runtime: "codex",
          runtime_mode: "structured",
          command: "",
          submit: "enter",
          env: {},
        },
        undefined,
      );
      expect(api.copyVoiceSecrets).toHaveBeenCalledWith("voice-zai", undefined);
      expect(api.updateProfileEnv).toHaveBeenCalledWith("voice-zai", {}, [], true, {
        scope: "global",
        ownerId: "",
      });
      expect(host.textContent).toContain("codexVoiceAnalystProfileCreated");

      await act(async () => buttonWithText(host, "codexVoiceAnalystSettingsSave").click());
      expect(api.updateSettings).toHaveBeenCalledWith({
        settings: {
          ...customSettings,
          runtime_mode: "structured",
          command: "",
          profile_id: "voice-zai",
        },
        environmentSet: {},
        environmentUnset: [],
        environmentClear: false,
        discardCurrentWork: false,
      });
      await act(async () => root.unmount());
    }
  });

  it("refreshes a partially created Profile's environment after saving the Analyst draft", async () => {
    let analystEnvironment: Record<string, string> = { ZAI_API_KEY: "fixture-value" };
    let profileEnvironment: Record<string, string> = {};
    api.fetchSettings.mockImplementation(async () => ({
      ok: true,
      result: { settings: customSettings, environment_keys: Object.keys(analystEnvironment) },
    }));
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    const profile = {
      id: "voice-zai",
      name: "Voice ZAI",
      scope: "global",
      owner_id: "",
      runtime: "codex",
      runner: "pty",
      command: [],
      submit: "enter",
      env: {},
      revision: 1,
    };
    api.upsertProfile.mockResolvedValue({ ok: true, result: { profile } });
    api.copyVoiceSecrets.mockImplementation(async () => {
      profileEnvironment = { ...analystEnvironment };
      return {
        ok: true,
        result: { profile_id: profile.id, keys: Object.keys(profileEnvironment) },
      };
    });
    api.updateProfileEnv.mockResolvedValueOnce({
      ok: false,
      error: { message: "environment failed" },
    });
    api.updateSettings.mockImplementation(async (request) => {
      if (request.environmentClear) analystEnvironment = {};
      return { ok: true, result: { analyst: null, restarted: false, started_new_session: false } };
    });
    Object.defineProperty(window, "prompt", {
      configurable: true,
      value: vi.fn().mockReturnValue("Voice ZAI"),
    });
    const { host, root } = await renderSettings();

    await act(async () => buttonWithText(host, "secretManager.clearAllAction").click());
    await act(async () => buttonWithText(host, "addToActorProfiles").click());
    expect(host.textContent).toContain("codexVoiceAnalystProfileSaveFailed");
    expect(Object.keys(profileEnvironment)).toEqual(["ZAI_API_KEY"]);

    await act(async () => buttonWithText(host, "codexVoiceAnalystSettingsSave").click());
    expect(analystEnvironment).toEqual({});
    expect(host.textContent).not.toContain("codexVoiceUnsavedChanges");
    await act(async () => buttonWithText(host, "addToActorProfiles").click());

    expect(host.textContent).toContain("codexVoiceAnalystProfileCreated");
    expect(profileEnvironment).toEqual({});
    expect(api.copyVoiceSecrets).toHaveBeenCalledTimes(2);
    expect(api.updateProfileEnv).toHaveBeenCalledTimes(1);
    expect(api.upsertProfile.mock.calls[1][0].id).toBe(profile.id);
    expect(api.upsertProfile.mock.calls[1][1]).toBe(profile.revision);
    expect(window.prompt).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("recovers the full settings form when a failed initial load is refreshed", async () => {
    api.fetchSettings
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "codex_voice_settings_unavailable", message: "load failed" },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: { settings: customSettings, environment_keys: ["OPENAI_API_KEY"] },
      });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    const { host, root } = await renderSettings();

    expect(host.textContent).toContain("codexVoiceAnalystSettingsUnavailable");
    const refresh = host.querySelector('button[aria-label="refreshConfiguredKeys"]');
    if (!(refresh instanceof HTMLButtonElement)) throw new Error("refresh button not found");
    await act(async () => refresh.click());

    expect(host.textContent).not.toContain("codexVoiceAnalystSettingsUnavailable");
    expect(host.textContent).toContain("OPENAI_API_KEY");
    await act(async () => root.unmount());
  });
});

it("keeps the saved retired Profile visible and picks only active ones by default", async () => {
  api.fetchSettings.mockResolvedValue({
    ok: true,
    result: {
      settings: { ...customSettings, runtime: "cursor", profile_id: "saved-cursor" },
      environment_keys: [],
    },
  });
  api.listProfiles.mockResolvedValue({
    ok: true,
    result: {
      profiles: [
        { id: "saved-cursor", runtime: "cursor", runtime_mode: "acp" },
        { id: "other-cursor", runtime: "cursor", runtime_mode: "acp" },
        { id: "kimi-acp", runtime: "kimi", runtime_mode: "acp" },
      ],
    },
  });
  let form!: ReturnType<typeof useCodexVoiceAnalystSettings>;
  const sessionController = controller();
  function Harness() {
    form = useCodexVoiceAnalystSettings(true, sessionController);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    expect(form.compatibleProfiles.map((profile) => profile.id)).toEqual([
      "saved-cursor",
      "kimi-acp",
    ]);
    expect(form.selectedProfile?.id).toBe("saved-cursor");
    expect(form.hasChanges).toBe(false);
    await act(async () => form.changeMode("custom"));
    await act(async () => form.changeMode("profile"));
    expect(form.settings.profile_id).toBe("kimi-acp");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("reads a retired runtime back unchanged and drops its command on a switch", async () => {
  api.fetchSettings.mockResolvedValue({
    ok: true,
    result: {
      settings: { ...customSettings, runtime: "cursor", command: ["cursor-agent", "--yolo"] },
      environment_keys: [],
    },
  });
  api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
  let form!: ReturnType<typeof useCodexVoiceAnalystSettings>;
  const sessionController = controller();
  function Harness() {
    form = useCodexVoiceAnalystSettings(true, sessionController);
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    expect(form.settings.runtime_mode).toBe("acp");
    expect(form.hasChanges).toBe(false);
    await act(async () => form.setRuntime("grok"));
    expect(form.settings).toMatchObject({ runtime: "grok", command: "" });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("recovers environment metadata without discarding a draft", async () => {
  let firstIter = true;
  for (const when of ["clean", "before refresh", "during refresh"]) {
    if (!firstIter) {
      await teardownCase();
    }
    firstIter = false;
    api.fetchSettings.mockResolvedValueOnce({
      ok: false,
      error: { code: "fixture", message: "Initial settings read failed" },
    });
    api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
    let release!: (value: unknown) => void;
    api.fetchSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const sessionController = controller();
    let form!: ReturnType<typeof useCodexVoiceAnalystSettings>;
    function Harness() {
      form = useCodexVoiceAnalystSettings(true, sessionController);
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const edit = () =>
      act(async () => {
        form.setCommand("keep-this-draft");
        form.setEnvironmentChanges({
          setVars: { FIXTURE_SETTING: "synthetic" },
          unsetKeys: [],
          clearAll: false,
        });
      });
    try {
      await act(async () => root.render(<Harness />));
      expect(form.settingsLoadFailed).toBe(true);
      if (when === "before refresh") await edit();
      let pending!: Promise<void>;
      await act(async () => {
        pending = form.refreshEnvironment();
      });
      if (when === "during refresh") await edit();
      await act(async () => {
        release({
          ok: true,
          result: {
            settings: { ...customSettings, command: ["saved-command"] },
            environment_keys: ["EXISTING_FIXTURE_SETTING"],
          },
        });
        await pending;
      });
      expect(form.environmentRefreshing).toBe(false);
      expect(form.settingsLoadFailed).toBe(false);
      expect(form.environmentKeys).toEqual(["EXISTING_FIXTURE_SETTING"]);
      if (when === "clean") {
        expect(form.settings.command).toBe("saved-command");
        expect(form.hasChanges).toBe(false);
      } else {
        expect(form.settings.command).toBe("keep-this-draft");
        expect(form.environmentChanges.setVars).toEqual({ FIXTURE_SETTING: "synthetic" });
        expect(form.saveDisabled).toBe(false);
        // Discard must restore the newly read baseline, rather than the failed initial read.
        await act(async () => form.discard());
        expect(form.settings.command).toBe("saved-command");
        expect(form.environmentChanges.setVars).toEqual({});
        expect(form.hasChanges).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  }
});

it("invokes onSaved only after a successful save/restart so the edit dialog closes automatically", async () => {
  api.fetchSettings.mockResolvedValue({
    ok: true,
    result: { settings: customSettings, environment_keys: [] },
  });
  api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
  api.updateSettings.mockResolvedValueOnce({
    ok: true,
    result: { restarted: true, started_new_session: true, discarded_work: false },
  });

  const sessionController = controller({
    analyst: {
      generation: "gen-1",
      runtime: "codex",
      structured: true,
      tui_ready: false,
      phase: "ready",
      last_result: "",
      warning: "",
    },
  });
  const onSaved = vi.fn();
  let form!: ReturnType<typeof useCodexVoiceAnalystSettings>;
  function Harness() {
    form = useCodexVoiceAnalystSettings(true, sessionController);
    return (
      <CodexVoiceAnalystSettingsFields
        form={form}
        controller={sessionController}
        onSaved={onSaved}
      />
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => form.setCommand("codex --model gpt-5.4"));
    const saveBtn = host.querySelector<HTMLButtonElement>("button[type='button']:not([disabled])");
    // 直接触发底部保存栏主按钮
    const primarySaveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("codexVoiceAnalystSettingsApplyRestart"),
    );
    expect(saveBtn).not.toBeNull();
    expect(primarySaveBtn).not.toBeNull();
    await act(async () => primarySaveBtn!.click());
    expect(onSaved).toHaveBeenCalledTimes(1);

    // 保存失败时不应关闭弹窗
    api.updateSettings.mockResolvedValueOnce({
      ok: false,
      error: { code: "save_failed", message: "boom" },
    });
    await act(async () => form.setCommand("codex --model gpt-5.4-mini"));
    await act(async () => primarySaveBtn!.click());
    expect(onSaved).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps command drafts per runtime and scopes the Claude review to the selected Chet", async () => {
  api.fetchSettings.mockResolvedValue({
    ok: true,
    result: {
      settings: { ...customSettings, command: ["codex", "-m", "previous"] },
      environment_keys: [],
    },
  });
  api.listProfiles.mockResolvedValue({ ok: true, result: { profiles: [] } });
  api.updateSettings.mockResolvedValueOnce({
    ok: false,
    error: {
      code: "claude_workspace_untrusted",
      message: "",
      details: {
        previous_runtime_status: "restored",
        confirmation_generation: "chet-confirm-sample",
      },
    },
  });
  const voice = controller();
  const refresh = vi.fn();
  let form!: ReturnType<typeof useCodexVoiceAnalystSettings>;
  function Harness() {
    form = useCodexVoiceAnalystSettings(true, voice, { id: "ops", name: "Ops" }, refresh);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => form.setRuntime("claude"));
    expect(form.settings.command).toBe("");
    await act(async () => form.setCommand("claude --model sonnet"));
    await act(async () => form.setRuntime("codex"));
    expect(form.settings.command).toBe("codex -m previous");
    await act(async () => form.setRuntime("claude"));
    expect(form.settings.command).toBe("claude --model sonnet");
    await act(async () => {
      expect(await form.save()).toBe(false);
    });
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        chet: "ops",
        settings: expect.objectContaining({
          runtime: "claude",
          runtime_mode: "structured",
          command: "claude --model sonnet",
        }),
      }),
    );
    expect(form.settingsConfirmation).toBe("chet-confirm-sample");
    expect(form.error).toBe("chet.reviewClaudeTrust");
    expect(refresh).not.toHaveBeenCalled();
    expect(form.hasChanges).toBe(true);
    await act(async () => form.discard());
    expect(api.dismissConfirmation).toHaveBeenCalledWith("chet-confirm-sample", "ops");
    expect(form.settingsConfirmation).toBe("");
    expect(form.settings.command).toBe("codex -m previous");
    await act(async () => form.setRuntime("claude"));
    expect(form.settings.command).toBe("");
    await act(async () => form.discard());
    api.updateSettings.mockResolvedValueOnce({ ok: true, result: { restarted: true } });
    await act(async () => {
      expect(await form.saveQuickCommand("codex -m next")).toEqual({ ok: true });
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(api.updateSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        chet: "ops",
        settings: expect.objectContaining({ runtime: "codex", command: "codex -m next" }),
      }),
    );
  } finally {
    await act(async () => root.unmount());
  }
});
