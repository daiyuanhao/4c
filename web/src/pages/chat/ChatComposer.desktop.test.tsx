// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { composerRecipientText } from "../../hooks/chat/chatComposerState";
import { useComposerStore } from "../../stores/useComposerStore";
import { useGroupStore, useModalStore } from "../../stores";
import type { Actor } from "../../types";
import type { DirectMemberWake } from "../../hooks/chat/useDirectMemberWake";
import type { ComposerMentionSuggestion } from "./chatMentionSuggestions";
import { ChatComposer } from "./ChatComposer";
import * as actorsApi from "../../services/api/actors";
import * as systemApi from "../../services/api/system";
import { resetComposerModelListingCache } from "../../components/modals/useRuntimeModelListing";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./LazyVoiceSecretaryComposerControl", () => ({
  LazyVoiceSecretaryComposerControl: () => <button type="button">voice</button>,
}));

function DesktopHarness({
  initialTokens = [],
  unavailableRecipients = [],
  directRecipientId = null,
  directRecipientName,
  directMemberWake,
  onSend,
  onToggleRecipient,
  destGroupId = "g1",
  sharedChat = false,
  mentionSuggestions = [],
  actors = [
    {
      id: "claude-1",
      title: "claude-1",
      runtime: "claude",
      role: "foreman",
      command: ["claude", "--model", "opus", "--effort", "high"],
    },
    {
      id: "design",
      title: "design",
      runtime: "antigravity",
      role: "peer",
      command: ["agy", "--model", "claude-opus-4-6-thinking"],
    },
  ],
}: {
  initialTokens?: string[];
  unavailableRecipients?: string[];
  directRecipientId?: string | null;
  directRecipientName?: string;
  directMemberWake?: DirectMemberWake;
  onSend?: () => void;
  onToggleRecipient?: (token: string) => void;
  destGroupId?: string;
  sharedChat?: boolean;
  mentionSuggestions?: ComposerMentionSuggestion[];
  actors?: Actor[];
}) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tokens, setTokens] = useState<string[]>(initialTokens);
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  const noop = () => {};
  return (
    <ChatComposer
      isDark
      isSmallScreen={false}
      selectedGroupId="g1"
      actors={actors}
      destGroupId={destGroupId}
      sharedChat={sharedChat}
      setDestGroupId={noop}
      composerGroupSettled
      busy=""
      sendInFlight={false}
      replyTarget={null}
      onCancelReply={noop}
      quotedPresentationRef={null}
      onClearQuotedPresentationRef={noop}
      quotedVoiceDocumentRef={null}
      onQuoteVoiceDocumentRef={noop}
      onClearQuotedVoiceDocumentRef={noop}
      directRecipientId={directRecipientId}
      directRecipientName={directRecipientName}
      directMemberWake={directMemberWake}
      toTokens={tokens}
      unavailableRecipients={unavailableRecipients}
      onToggleRecipient={(token) => {
        onToggleRecipient?.(token);
        setTokens((current) =>
          current.includes(token) ? current.filter((item) => item !== token) : [...current, token],
        );
      }}
      onClearRecipients={() => setTokens([])}
      composerFiles={[]}
      onRemoveComposerFile={noop}
      appendComposerFiles={noop}
      fileInputRef={fileInputRef}
      composerRef={composerRef}
      setComposerText={useComposerStore.getState().setComposerText}
      prefixOnlyDraft={false}
      onSendMessage={onSend ?? noop}
      showMentionMenu={showMentionMenu}
      setShowMentionMenu={setShowMentionMenu}
      mentionSuggestions={mentionSuggestions}
      setMentionFilter={noop}
      setMentionKind={noop}
      setMentionActorScope={noop}
      setMentionTargetGroupId={noop}
      composerGroupMentionTokens={[]}
      setComposerGroupMentionTokens={useComposerStore.getState().setComposerGroupMentionTokens}
      composerAgentMentionTokens={[]}
      setComposerAgentMentionTokens={useComposerStore.getState().setComposerAgentMentionTokens}
      slashCommands={[]}
    />
  );
}

describe("ChatComposer desktop slim layout", () => {
  let host: HTMLDivElement;
  let root: Root;
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    resetComposerModelListingCache();
    vi.spyOn(systemApi, "fetchRuntimeModels").mockResolvedValue({
      ok: true,
      result: { models: [], complete: true, fetched_at: "2026-12-30T00:00:00Z" },
    });
    useGroupStore.setState({ refreshSettings: async () => {} });
    useComposerStore.setState({ composerText: "" });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
  });

  it("桌面端默认展示顶部收件人栏，且底部不渲染收件人展开切换按钮", async () => {
    await act(async () => root.render(<DesktopHarness />));
    expect(host.querySelector("[data-composer-recipient-row]")).not.toBeNull();
    expect(host.querySelector("[data-composer-recipients-toggle]")).toBeNull();
  });

  it("桌面输入栏将语音和附件紧邻放在左侧，发送键独立靠右", async () => {
    await act(async () => root.render(<DesktopHarness />));
    const tools = host.querySelector("[data-composer-action-group]")!;
    const voice = tools.querySelector("[data-composer-attach] + [data-composer-voice]")!;
    expect(voice.className).not.toContain("ml-auto");
    const send = host.querySelector("[data-composer-send-primary]");
    expect(send?.closest("[data-composer-action-group]")).toBeNull();
  });

  it("存在不可用收件人时在收件人栏中正常展示", async () => {
    await act(async () => root.render(<DesktopHarness unavailableRecipients={["gone-agent"]} />));
    expect(host.querySelector("[data-composer-recipient-row]")).not.toBeNull();
    expect(host.querySelector("[data-unavailable-recipient]")).not.toBeNull();
  });

  it("成员对话模式下隐藏底部 @ 收件人栏，并展示成员对话占位文案", async () => {
    await act(async () =>
      root.render(<DesktopHarness directRecipientId="design" directRecipientName="design" />),
    );
    expect(host.querySelector("[data-composer-recipient-row]")).toBeNull();
    expect(host.querySelector("textarea")?.getAttribute("placeholder")).toBe(
      "workView.directMemberPlaceholder",
    );

    // 切回「消息」Tab 时收件人栏恢复显示。
    await act(async () => root.render(<DesktopHarness directRecipientId={null} />));
    expect(host.querySelector("[data-composer-recipient-row]")).not.toBeNull();
  });
  it("shows automatic wake before sending and keeps the same click and Enter actions", async () => {
    const send = vi.fn();
    const view = (state: DirectMemberWake) =>
      act(async () =>
        root.render(
          <DesktopHarness directRecipientId="design" directMemberWake={state} onSend={send} />,
        ),
      );
    await view("stopped");
    const box = host.querySelector("textarea")!;
    const button = host.querySelector<HTMLButtonElement>("[data-composer-send-primary]")!;
    expect(box.placeholder).toBe("workView.memberWakeOnSend");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-label")).toBe("workView.wakeAndSend");
    expect(button.title).toBe("workView.wakeAndSendShortcut");
    await act(async () => useComposerStore.getState().setComposerText("continue"));
    expect(send).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => useComposerStore.getState().setComposerText(""));
    await view("waking");
    expect(box.placeholder).toBe("workView.memberWaking");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("workView.memberWaking");
    await view(null);
    expect(box.placeholder).toBe("workView.directMemberPlaceholder");
    expect(button.getAttribute("aria-label")).toBe("sendMessage");
    await view("manual");
    expect(box.placeholder).toBe("workView.memberManualStart");
    expect(button.getAttribute("aria-label")).toBe("sendMessage");
  });

  it("切换尚未生效时不拿已保存的另一套命令生成模型快切", async () => {
    const pending: Actor = {
      id: "worker",
      role: "foreman",
      runtime: "codex",
      effective_runtime: "claude",
      command: ["codex", "--model", "other-model"],
      model_label: "other-model",
      running: true,
    };
    await act(async () => root.render(<DesktopHarness actors={[pending]} />));
    const pill = host.querySelector("[data-composer-runtime-pill]")!;
    expect(pill.textContent).toBe("Claude Code");
    expect(pill.tagName).toBe("SPAN");
  });

  it("切换到另一位成员时关闭上一位成员的模型草稿", async () => {
    await act(async () => root.render(<DesktopHarness directRecipientId="claude-1" />));
    const pill = host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!;
    await act(async () => pill.click());
    expect(document.querySelector("[data-composer-model-popover]")).not.toBeNull();
    await act(async () => root.render(<DesktopHarness directRecipientId="design" />));
    expect(document.querySelector("[data-composer-model-popover]")).toBeNull();
  });

  it("工作组聊天输入框按唯一目标展示模型与思考强度，点击弹出快切浮层而非编辑 Runtime 弹窗，多目标时隐藏", async () => {
    const openActorEditor = vi.fn();
    const originalOpenActorEditor = useModalStore.getState().openActorEditor;
    useModalStore.setState({ openActorEditor });
    try {
      await act(async () => root.render(<DesktopHarness key="default" />));
      const defaultPill = host.querySelector<HTMLButtonElement>("[data-composer-runtime-pill]")!;
      expect(defaultPill).not.toBeNull();
      expect(defaultPill.textContent).toBe("OpusHigh");
      expect(defaultPill.getAttribute("title")).toContain("Claude Code · Opus · high");
      expect(defaultPill.textContent).not.toContain("ACP");
      expect(defaultPill.textContent).not.toContain("CLI");
      // 点击只打开模型/思考强度快切 Popover，绝不触发切换 Runtime 的成员编辑弹窗
      await act(async () => defaultPill.click());
      expect(openActorEditor).not.toHaveBeenCalled();
      expect(document.querySelector("[data-composer-model-popover]")).not.toBeNull();
      expect(document.querySelector("[data-composer-effort-slider]")).not.toBeNull();

      await act(async () =>
        root.render(<DesktopHarness key="design" initialTokens={["design"]} />),
      );
      const designPill = host.querySelector<HTMLButtonElement>("[data-composer-runtime-pill]")!;
      expect(designPill.textContent).toBe("claude-opus-4-6-thinking");

      await act(async () =>
        root.render(
          <DesktopHarness
            key="codex-direct"
            directRecipientId="codex-1"
            directRecipientName="codex-1"
            actors={[
              {
                id: "codex-1",
                title: "codex-1",
                runtime: "codex",
                role: "foreman",
                command: ["codex", "-m", "gpt-5.4", "-c", "model_reasoning_effort=xhigh"],
              },
            ]}
          />,
        ),
      );
      expect(host.querySelector("[data-composer-runtime-pill]")?.textContent).toBe("gpt-5.4XHigh");

      await act(async () =>
        root.render(<DesktopHarness key="multi" initialTokens={["claude-1", "design"]} />),
      );
      expect(host.querySelector("[data-composer-runtime-pill]")).toBeNull();

      await act(async () => root.render(<DesktopHarness key="all" initialTokens={["@all"]} />));
      expect(host.querySelector("[data-composer-runtime-pill]")).toBeNull();
    } finally {
      useModalStore.setState({ openActorEditor: originalOpenActorEditor });
    }
  });

  it("共享工作组的成员直聊 Tab 下点击或回车 @ 成员直接插入正文，不吞掉 @ 也不改隐藏收件人", async () => {
    const toggleRecipient = vi.fn();
    const suggestions: ComposerMentionSuggestion[] = [
      { kind: "agent", value: "claude-1", label: "dev", description: "claude-1" },
      { kind: "agent", value: "design", label: "design" },
    ];
    const typeText = async (textarea: HTMLTextAreaElement, value: string) => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      await act(async () => {
        textarea.focus();
        const change = { inputType: "insertText", data: value, bubbles: true };
        textarea.dispatchEvent(new InputEvent("beforeinput", { ...change, cancelable: true }));
        setValue.call(textarea, value);
        textarea.setSelectionRange(value.length, value.length);
        textarea.dispatchEvent(new InputEvent("input", change));
      });
    };

    await act(async () =>
      root.render(
        <DesktopHarness
          key="shared-direct"
          sharedChat
          directRecipientId="claude-1"
          directRecipientName="dev"
          mentionSuggestions={suggestions}
          onToggleRecipient={toggleRecipient}
        />,
      ),
    );
    const textarea = host.querySelector("textarea")!;
    await typeText(textarea, "@");
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const designOption = options.find((el) => el.textContent?.includes("design"));
    expect(designOption).toBeTruthy();

    await act(async () => {
      designOption!.click();
    });
    expect(useComposerStore.getState().composerText).toBe("@design ");
    expect(toggleRecipient).not.toHaveBeenCalled();

    expect(composerRecipientText(useComposerStore.getState(), true)).toBe("");

    // 同一成员 Tab 下通过键盘选择 @ 同样插入正文
    await act(async () => {
      useComposerStore.setState({ composerText: "", composerAgentMentionTokens: [] });
    });
    await typeText(textarea, "@");
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(useComposerStore.getState().composerText).toBe("@design ");
    expect(toggleRecipient).not.toHaveBeenCalled();

    // 切回共享工作组「全部消息」Tab 后，点击 @ 成员在正文保留提及并同步勾选真实 ID 到收件人栏
    const remoteSuggestions: ComposerMentionSuggestion[] = [
      ...suggestions,
      { kind: "agent", value: "demo-codex-1", label: "codex-1", description: "demo" },
    ];
    await act(async () => {
      useComposerStore.setState({ composerText: "", composerAgentMentionTokens: [] });
      root.render(
        <DesktopHarness
          key="shared-group"
          sharedChat
          directRecipientId={null}
          mentionSuggestions={remoteSuggestions}
          onToggleRecipient={toggleRecipient}
        />,
      );
    });
    const groupTextarea = host.querySelector("textarea")!;
    await typeText(groupTextarea, "@");
    const remoteCodexOption = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].find((el) => el.textContent?.includes("codex-1"));
    expect(remoteCodexOption).toBeTruthy();
    await act(async () => {
      remoteCodexOption!.click();
    });
    expect(useComposerStore.getState().composerText).toBe("@codex-1 ");
    const audience = () => composerRecipientText(useComposerStore.getState(), true);
    expect(audience()).toBe("demo-codex-1");

    // 同一草稿里再次 @ 已选中的同一成员不会把它反向取消
    await typeText(groupTextarea, "@codex-1 @");
    const remoteCodexOptionAgain = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ].find((el) => el.textContent?.includes("codex-1"));
    await act(async () => {
      remoteCodexOptionAgain!.click();
    });
    expect(useComposerStore.getState().composerText).toBe("@codex-1 @codex-1 ");
    expect(audience()).toBe("demo-codex-1");
    await typeText(groupTextarea, "@codex-1 ");
    expect(audience()).toBe("demo-codex-1");
    await typeText(groupTextarea, "another message");
    expect(audience()).toBe("");
    await typeText(groupTextarea, "@codex-1 ");
    expect(audience()).toBe("");
    expect(toggleRecipient).not.toHaveBeenCalled();
  });

  it("运行中 Antigravity 在线热切返回 applied_live=true 时跳过 restartActor，未热切则回退重启，model_rejected 不重启", async () => {
    resetComposerModelListingCache();
    const fetchModelsSpy = vi.spyOn(systemApi, "fetchRuntimeModels").mockResolvedValue({
      ok: true,
      result: {
        models: [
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
    const updateSpy = vi.spyOn(actorsApi, "updateActor");
    const restartSpy = vi.spyOn(actorsApi, "restartActor");
    const refreshSpy = vi
      .spyOn(useGroupStore.getState(), "refreshActors")
      .mockResolvedValue(undefined);
    const agyActor: Actor = {
      id: "design",
      title: "design",
      runtime: "antigravity",
      role: "peer",
      running: true,
      command: ["agy", "--dangerously-skip-permissions"],
      effective_model: "gemini-4-neon",
      effective_effort: "high",
    };

    try {
      // 1) applied_live: true -> 不调用 restartActor
      updateSpy.mockResolvedValueOnce({ ok: true, result: { applied_live: true } });
      await act(async () =>
        root.render(
          <DesktopHarness
            key="live-swap"
            directRecipientId="design"
            directRecipientName="design"
            actors={[agyActor]}
          />,
        ),
      );
      await act(async () =>
        host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
      );
      expect(updateSpy).toHaveBeenCalledWith(
        "g1",
        "design",
        undefined,
        "agy --dangerously-skip-permissions --model gemini-4-neon-xhigh",
        undefined,
        { applyLive: true },
      );
      expect(restartSpy).not.toHaveBeenCalled();
      expect(refreshSpy).toHaveBeenCalledWith("g1");

      // 2) applied_live: false + live_reason="busy" -> 先弹应用内确认不打断，确认后才 restartActor
      updateSpy.mockResolvedValueOnce({
        ok: true,
        result: { applied_live: false, live_reason: "busy" },
      });
      await act(async () =>
        host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
      );
      expect(restartSpy).not.toHaveBeenCalled();
      const busyConfirm = document.querySelector("[data-composer-model-busy-confirm]");
      expect(busyConfirm).not.toBeNull();
      updateSpy.mockResolvedValueOnce({ ok: true, result: {} });
      restartSpy.mockResolvedValueOnce({ ok: true, result: {} });
      await act(async () => busyConfirm!.querySelectorAll<HTMLButtonElement>("button")[1]!.click());
      expect(restartSpy).toHaveBeenCalledTimes(1);

      // 3) applied_live: false + live_reason="needs_restart" -> 直接回落调用 restartActor
      restartSpy.mockClear();
      updateSpy.mockResolvedValueOnce({
        ok: true,
        result: { applied_live: false, live_reason: "needs_restart" },
      });
      restartSpy.mockResolvedValueOnce({ ok: true, result: {} });
      await act(async () =>
        host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
      );
      expect(restartSpy).toHaveBeenCalledTimes(1);

      // 3) model_rejected -> 报错且绝不调用 restartActor
      restartSpy.mockClear();
      updateSpy.mockResolvedValueOnce({
        ok: false,
        error: { code: "model_rejected", message: "Model rejected by agy" },
      });
      await act(async () =>
        host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLElement>('[data-composer-effort-stop="xhigh"]')!.click(),
      );
      await act(async () =>
        document.querySelector<HTMLButtonElement>("[data-composer-model-apply]")!.click(),
      );
      expect(restartSpy).not.toHaveBeenCalled();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Model rejected by agy",
      );
    } finally {
      fetchModelsSpy.mockRestore();
      updateSpy.mockRestore();
      restartSpy.mockRestore();
      refreshSpy.mockRestore();
      resetComposerModelListingCache();
    }
  });
});
