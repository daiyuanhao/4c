import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ChetWorkspace } from "./ChetWorkspace";
import {
  chetConversationStub,
  chetPanelSettingsProps,
  chetSettingsFormStub,
} from "./chetTestSupport";
import { voiceController } from "../codexVoice/voiceControllerTestSupport";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../codexVoice/VoiceAnalystTerminal", () => ({
  VoiceAnalystTerminal: ({ isVisible }: { isVisible: boolean }) => (
    <div data-visible={String(isVisible)}>embedded-analyst-terminal</div>
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const controller = voiceController;

const readyAnalyst = {
  generation: "analyst-1",
  tui_ready: true,
  phase: "ready" as const,
  last_result: "",
  warning: "",
};

describe("ChetWorkspace", () => {
  it("shows Chet's head in the title, moving while Chet works as in the sidebar", () => {
    const markup = (working: boolean, analystWorking: boolean) =>
      renderToStaticMarkup(
        <ChetWorkspace
          {...chetPanelSettingsProps()}
          chet={chetConversationStub({ working })}
          isActive
          isDark={false}
          isSmallScreen={false}
          controller={controller({ analystWorking })}
          onOpenSidebar={vi.fn()}
          onLeave={vi.fn()}
        />,
      );
    expect(markup(false, false)).toContain('data-chet-head="idle"');
    expect(markup(true, false)).toContain('data-chet-head="working"');
    expect(markup(false, true)).toContain('data-chet-head="working"');
  });

  it("names a missing Antigravity CLI with the shared missing-runtime text", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller({
          readiness: {
            supported_modes: ["assistant", "persona"],
            analyst_runtime: "antigravity",
            analyst_runtime_available: false,
            realtime_credentials_available: true,
          },
        })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(html).toContain("codexVoiceAnalystRuntimeMissing");
  });

  it("shows Chet's own failed action once, even when it repeats the runtime problem", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen
        controller={controller({
          analystError: "codexVoiceAnalystRuntimeMissing",
          readiness: {
            supported_modes: ["assistant", "persona"],
            analyst_runtime: "antigravity",
            analyst_runtime_available: false,
            realtime_credentials_available: true,
          },
        })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(html.match(/codexVoiceAnalystRuntimeMissing/g)).toHaveLength(1);
    expect(html).toContain('role="alert"');
  });

  it("leaves a call's own failure to the call panel", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller({ phase: "failed", error: "CONTROL_STREAM_LOST" })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(html).not.toContain("CONTROL_STREAM_LOST");
    expect(html).not.toContain('role="alert"');
  });

  it("does not connect the hidden terminal below the lg breakpoint", () => {
    vi.stubGlobal("window", {
      matchMedia: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller({ analyst: readyAnalyst })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );

    expect(html).toContain("embedded-analyst-terminal");
    expect(html).toContain('data-visible="false"');
  });

  it("presents one global console without a Focus Group surface", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller()}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );

    expect(html).toContain("chet.conversation");
    expect(html).toContain("chet.activity");
    expect(html).toContain('aria-label="modals:chet.edit.menu"');
    expect(html).not.toContain('aria-label="actors:actorControls"');
    expect(html).not.toContain('aria-label="codexVoiceSettings"');
    // Calls start from the realtime voice's own entry, not from Chet's console.
    expect(html).not.toContain("chat:voiceTarget.start");
    expect(html).not.toContain("codexVoiceStop");
    expect(html).not.toContain("Alpha");
    expect(html).not.toContain("codexVoiceScope");
    expect(html).not.toContain("codexVoiceOpenTerminal");
  });

  it("names only Chet's runtime when it is not ready; the call's login stays with the call", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller({
          readiness: {
            supported_modes: ["assistant", "persona"],
            analyst_runtime: "claude",
            analyst_runtime_available: false,
            realtime_credentials_available: false,
          },
        })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(html).toContain("data-codex-voice-readiness");
    expect(html).toContain("codexVoiceAnalystRuntimeMissing");
    expect(html).not.toContain("codexVoiceCodexLoginRequired");
    expect(html).not.toContain("codexVoiceReadinessCall");
    expect(html.match(/codexVoiceOpenSettings/g)).toHaveLength(1);
  });

  it("keeps the embedded Analyst terminal collapsed and disconnected by default", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub({ lifecycle: "running" })}
        isActive
        isDark
        isSmallScreen={false}
        controller={controller({
          phase: "listening",
          owned: true,
          isEngaged: true,
          analyst: readyAnalyst,
        })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );

    // A running call keeps its controls in the call panel.
    expect(html).not.toContain('aria-label="codexVoiceMute"');
    expect(html).not.toContain("codexVoiceStop");
    expect(html).toContain("embedded-analyst-terminal");
    expect(html).toContain('data-visible="false"');
    // 与工作组 AppHeader 对齐：正常运行态顶部不再展示编辑铅笔、运行状态下拉和活动摘要文字。
    expect(html).not.toContain("data-chet-header-edit");
    expect(html).not.toContain("data-codex-voice-analyst-bar");
    expect(html).not.toContain("data-chet-state-pill");
    expect(html).not.toContain("codexVoiceHideAnalyst");
    expect(html).not.toContain("External terminal diagnostics");
    expect(html).not.toContain("Alpha");
  });

  it("shows a compact state pill in the header only when Chet is stopped or transitioning", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub({ lifecycle: "stopped" })}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller()}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(html).toContain('data-chet-state-pill="stop"');
    expect(html).not.toContain("data-chet-header-edit");
  });

  it("shows a call's lines saved to Chet's history, and nothing a member call keeps on the page", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller({
          conversation: [
            {
              id: "user",
              role: "user",
              text: "今天天气怎么样",
              final: true,
              callId: "c",
              save: "saved",
            },
            {
              id: "assistant",
              role: "assistant",
              text: "我来帮你查一下。",
              final: true,
              callId: "c",
              save: "saved",
            },
            {
              id: "member",
              role: "user",
              text: "让审查看一下",
              final: true,
              callId: "c",
              save: "not_saved",
            },
          ],
        })}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );

    expect(html).toContain("今天天气怎么样");
    expect(html).toContain("我来帮你查一下。");
    expect(html).not.toContain("让审查看一下");
  });

  it("shows the live Chet runtime read-only when saved settings name a different runtime", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        settingsForm={chetSettingsFormStub({
          settings: {
            ...chetSettingsFormStub().settings,
            runtime: "codex",
            command: "codex -m other-model",
          },
        })}
        chet={chetConversationStub({
          status: {
            generation: "gen-1",
            preparing: [],
            queued: [],
            working: [],
            history_write_failed: false,
            start_problem: null,
            owner_busy: false,
            runtime: "antigravity",
            restart_required: false,
            manually_stopped: false,
            im_channels: [],
          },
        })}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller()}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    const pill = html.match(/<span[^>]*data-chet-runtime-pill[^>]*>[\s\S]*?<\/span>/)?.[0] ?? "";
    expect(pill).toContain("Antigravity");
    expect(pill).not.toContain("other-model");
    expect(pill).not.toContain("ACP");
    expect(pill).not.toContain("CLI");
  });

  it("includes the configured model and reasoning effort in the Chet composer runtime pill", () => {
    const customHtml = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        settingsForm={chetSettingsFormStub({
          mode: "custom",
          settings: {
            runtime: "codex",
            command: "codex -m gpt-5.4 -c model_reasoning_effort=high",
            profile_id: "",
            profile_scope: "global",
            profile_owner: "",
          },
        })}
        chet={chetConversationStub({
          status: {
            generation: "gen-1",
            preparing: [],
            queued: [],
            working: [],
            history_write_failed: false,
            start_problem: null,
            owner_busy: false,
            runtime: "codex",
            restart_required: false,
            manually_stopped: false,
            im_channels: [],
          },
        })}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller()}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    const customPill =
      customHtml.match(/data-chet-runtime-pill[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(customPill).toContain("gpt-5.4");
    expect(customPill).toContain("High");
    expect(customPill).toContain("Codex · gpt-5.4 · high");
    expect(customPill).not.toContain("ACP");
    expect(customPill).not.toContain("CLI");

    const profileHtml = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        settingsForm={chetSettingsFormStub({
          mode: "profile",
          selectedProfile: {
            id: "prof-claude",
            name: "Claude Opus",
            runtime: "claude",
            runner: "headless",
            command: ["claude", "--model", "opus", "--effort", "max"],
            submit: "enter",
            env: {},
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            revision: 1,
          },
        })}
        chet={chetConversationStub({
          status: {
            generation: "gen-2",
            preparing: [],
            queued: [],
            working: [],
            history_write_failed: false,
            start_problem: null,
            owner_busy: false,
            runtime: "claude",
            restart_required: false,
            manually_stopped: false,
            im_channels: [],
          },
        })}
        isActive
        isDark={false}
        isSmallScreen={false}
        controller={controller()}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    // Profile 模式下为只读静态胶囊，不弹出切换 Runtime 的编辑窗口。
    const profilePill =
      profileHtml.match(/<span[^>]*data-chet-runtime-pill[^>]*>[\s\S]*?<\/span><\/span>/)?.[0] ??
      "";
    expect(profilePill).toContain("Opus");
    expect(profilePill).toContain("Max");
    expect(profilePill).toContain("Claude Code · Opus · max");
  });

  it("renders the unified app settings menu at the right edge of the Chet header", () => {
    const html = renderToStaticMarkup(
      <ChetWorkspace
        {...chetPanelSettingsProps()}
        chet={chetConversationStub()}
        isActive
        isDark
        isSmallScreen={false}
        controller={controller()}
        settingsMenu={<button type="button" data-app-settings-trigger />}
        onOpenSidebar={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    const header = html.match(/<header[^>]*data-chet-header=""[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(header).toContain("data-app-settings-trigger");
    expect(header.indexOf("data-chet-personal-toggle")).toBeLessThan(
      header.indexOf("data-app-settings-trigger"),
    );
  });
});
