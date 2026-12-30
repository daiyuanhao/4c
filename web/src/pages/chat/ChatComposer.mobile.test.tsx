// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as systemApi from "../../services/api/system";
import { resetComposerModelListingCache } from "../../components/modals/useRuntimeModelListing";
import { useComposerStore } from "../../stores/useComposerStore";
import { useGroupStore, useModalStore } from "../../stores";
import { useUIStore } from "../../stores/useUIStore";
import type { Actor, ReplyTarget } from "../../types";
import { ChatComposer } from "./ChatComposer";

const voice = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./LazyVoiceSecretaryComposerControl", () => ({
  LazyVoiceSecretaryComposerControl: () => <button onClick={voice}>voice</button>,
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetComposerModelListingCache();
  vi.spyOn(systemApi, "fetchRuntimeModels").mockResolvedValue({
    ok: true,
    result: { models: [], complete: true, fetched_at: "2026-12-30T00:00:00Z" },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tapSettled = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
const press = (type: "pointerdown" | "pointerup") =>
  act(async () => document.body.dispatchEvent(new Event(type, { bubbles: true })));
async function tapOutside() {
  await press("pointerdown");
  await press("pointerup");
  await tapSettled();
}

function Harness({
  initialTokens = [],
  replyTarget = null,
  unavailableRecipients = [],
  sendInFlight = false,
  actors = [],
  sharedChat = false,
  sharedPeople = [],
  sharedAgents = [],
  sharedDefaultRecipient,
}: {
  actors?: Actor[];
  initialTokens?: string[];
  replyTarget?: ReplyTarget;
  unavailableRecipients?: string[];
  sendInFlight?: boolean;
  sharedChat?: boolean;
  sharedPeople?: { handle: string; name: string; removed: boolean; owner?: boolean }[];
  sharedAgents?: { id: string; handle: string; title: string; enabled: boolean }[];
  sharedDefaultRecipient?: string;
}) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tokens, setTokens] = useState<string[]>(initialTokens);
  const noop = () => {};
  return (
    <ChatComposer
      isDark={false}
      isSmallScreen
      selectedGroupId="g"
      actors={actors}
      sharedChat={sharedChat}
      sharedPeople={sharedPeople}
      sharedAgents={sharedAgents}
      sharedDefaultRecipient={sharedDefaultRecipient}
      destGroupId="g"
      setDestGroupId={noop}
      composerGroupSettled
      busy=""
      sendInFlight={sendInFlight}
      replyTarget={replyTarget}
      onCancelReply={noop}
      quotedPresentationRef={null}
      onClearQuotedPresentationRef={noop}
      quotedVoiceDocumentRef={null}
      onQuoteVoiceDocumentRef={noop}
      onClearQuotedVoiceDocumentRef={noop}
      toTokens={tokens}
      unavailableRecipients={unavailableRecipients}
      onToggleRecipient={(token) =>
        setTokens((current) => (current.includes(token) ? [] : [token]))
      }
      onClearRecipients={() => setTokens([])}
      composerFiles={[]}
      onRemoveComposerFile={noop}
      appendComposerFiles={noop}
      fileInputRef={fileInputRef}
      composerRef={composerRef}
      setComposerText={useComposerStore.getState().setComposerText}
      prefixOnlyDraft={false}
      onSendMessage={noop}
      showMentionMenu={false}
      setShowMentionMenu={noop}
      mentionSuggestions={[]}
      setMentionFilter={noop}
      setMentionKind={noop}
      setMentionActorScope={noop}
      setMentionTargetGroupId={noop}
      composerGroupMentionTokens={[]}
      setComposerGroupMentionTokens={noop}
      composerAgentMentionTokens={[]}
      setComposerAgentMentionTokens={noop}
      slashCommands={[]}
    />
  );
}

it("shows only the remote destination while replying and restores local choices on cancel", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Harness
          initialTokens={["@foreman"]}
          replyTarget={{
            eventId: "parent",
            by: "Harbor · Pilot",
            text: "question",
            connectInstanceId: "remote",
          }}
        />,
      ),
    );
    expect(host.textContent).toContain("Harbor · Pilot");
    expect(host.textContent).not.toContain("@foreman");
    expect(host.querySelector("[data-composer-recipient-row]")).toBeNull();
    await act(async () => root.render(<Harness initialTokens={["@foreman"]} />));
    expect(host.textContent).toContain("@foreman");
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("keeps an unavailable recipient visible when the mobile composer is compact", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness unavailableRecipients={["departed"]} />));
    const compactChip = host.querySelector<HTMLButtonElement>(".compact-composer-recipients")!;
    expect(compactChip.textContent).toContain("unavailableRecipient");
    await act(async () => compactChip.click());
    expect(host.querySelector("[data-unavailable-recipient]")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("keeps a compact control in place until its first click and preserves recipient selection", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  voice.mockClear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    const footer = host.querySelector("footer")!;
    const compact = () => footer.getAttribute("data-composer-compact") === "true";
    const mic = host.querySelector<HTMLButtonElement>("[data-composer-voice] button")!;
    expect(compact()).toBe(true);
    await act(async () => mic.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(compact()).toBe(true);
    await act(async () => mic.click());
    expect(voice).toHaveBeenCalledOnce();
    expect(compact()).toBe(false);
    await tapOutside();
    expect(compact()).toBe(true);

    const textarea = host.querySelector("textarea")!;
    await act(async () => textarea.focus());
    const recipient = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "@foreman",
    )!;
    await act(async () => {
      recipient.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      textarea.blur();
      recipient.click();
    });
    expect(recipient.getAttribute("aria-pressed")).toBe("true");
    await tapSettled();
    expect(compact()).toBe(false);
    await tapOutside();
    expect(compact()).toBe(true);
    expect(host.querySelector(".compact-composer-recipients")?.textContent).toContain("@foreman");
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("stays put until a tap outside it has landed", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    const footer = host.querySelector("footer")!;
    const compact = () => footer.getAttribute("data-composer-compact") === "true";
    const textarea = host.querySelector("textarea")!;
    await act(async () => textarea.focus());
    expect(compact()).toBe(false);
    // The order a touch produces: pointerdown, then focus leaves, then the click.
    await act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      document.body.dispatchEvent(new Event("pointerup", { bubbles: true }));
      textarea.blur();
    });
    expect(compact()).toBe(false);
    await tapSettled();
    expect(compact()).toBe(true);
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("waits for a slow tap to lift before collapsing", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    const footer = host.querySelector("footer")!;
    const compact = () => footer.getAttribute("data-composer-compact") === "true";
    const mic = host.querySelector<HTMLButtonElement>("[data-composer-voice] button")!;
    await act(async () => mic.click());
    expect(compact()).toBe(false);

    await press("pointerdown");
    await tapSettled();
    expect(compact()).toBe(false);
    await press("pointerup");
    await tapSettled();
    expect(compact()).toBe(true);
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("stays open when focus returns before the tap settles", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    const footer = host.querySelector("footer")!;
    const textarea = host.querySelector("textarea")!;
    await act(async () => textarea.focus());
    await act(async () => {
      textarea.blur();
      textarea.focus();
    });
    await tapSettled();
    expect(footer.getAttribute("data-composer-compact")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("names a retired recipient under the recipients and opens its settings", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  const originalOpenEditor = useModalStore.getState().openActorEditor;
  const openActorEditor = vi.fn();
  useGroupStore.setState({ refreshSettings: async () => {} });
  useModalStore.setState({ openActorEditor });
  const foreman = {
    id: "lead",
    title: "Lead",
    role: "foreman",
    runtime: "cursor",
    runtime_retired: true,
  } as Actor;
  const peer = { id: "peer", title: "Peer", role: "peer", runtime: "codex" } as Actor;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    // No recipient reaches the Foreman, which is retired.
    await act(async () => root.render(<Harness actors={[foreman, peer]} />));
    const notice = host.querySelector("[data-composer-retired-recipients]");
    expect(notice?.textContent).toContain("retiredRecipients");
    await act(async () => notice!.querySelector("button")!.click());
    expect(openActorEditor).toHaveBeenCalledWith(foreman);
    await act(async () =>
      root.render(<Harness key="peer" actors={[foreman, peer]} initialTokens={["peer"]} />),
    );
    expect(host.querySelector("[data-composer-retired-recipients]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    useModalStore.setState({ openActorEditor: originalOpenEditor });
    host.remove();
  }
});

it("uses consistent shared-group names in recipient chips and reply headers without changing recipient IDs", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalGroup = useGroupStore.getState();
  useGroupStore.setState({
    refreshSettings: async () => {},
    groupDoc: {
      group_id: "g",
      shared_group: {
        handle: "bob",
        read_only: false,
        people: [
          { handle: "alice", name: "alice", removed: false },
          { handle: "carol", name: "carol", removed: false },
          { handle: "former", name: "老成员", removed: true },
        ],
        agents: [{ id: "reviewer", handle: "alice", title: "代码审阅", enabled: true }],
      },
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const previousAdmin = useUIStore.getState().isWebAdmin;
  useUIStore.setState({ isWebAdmin: true });
  try {
    const row = "[data-composer-recipient-row][data-shared-chat]";
    const placeholder = () => host.querySelector("textarea")?.getAttribute("placeholder");
    const selected = () =>
      [...host.querySelectorAll(row + ' button[aria-pressed="true"]')].map((b) => b.textContent);
    const localActors: Actor[] = [
      { id: "dev", title: "开发", runtime: "codex" },
      { id: "off", enabled: false, runtime: "custom" },
      { id: "qa", title: "测试", runtime: "custom" },
    ];
    await act(async () => root.render(<Harness key="empty" sharedChat actors={localActors} />));
    expect(placeholder()).toBe("sharedChat.placeholder");
    await act(async () =>
      root.render(
        <Harness key="empty" sharedChat actors={localActors} sharedDefaultRecipient="dev" />,
      ),
    );
    expect(placeholder()).toBe("sharedChat.placeholderDefault");
    expect(host.querySelector('[data-composer-compact="true"] ' + row)).not.toBeNull();
    const buttons = () => [
      ...host.querySelectorAll<HTMLButtonElement>(row + " button[aria-pressed]"),
    ];
    const order = ["@all", "@foreman", "@peers", "@开发", "@测试"];
    expect(buttons().map((button) => button.textContent)).toEqual(order);
    const local = buttons().find((button) => button.textContent === "@开发")!;
    expect(selected()).toEqual([]);
    await act(async () => local.click());
    expect(selected()).toEqual(["@开发"]);
    expect(placeholder()).toBe("messagePlaceholder");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    await act(async () => local.click());
    expect(selected()).toEqual([]);
    expect(placeholder()).toBe("sharedChat.placeholderDefault");
    expect(buttons().map((button) => button.textContent)).toEqual(order);

    // 无同名时点名「代码审阅」显示简洁的 @代码审阅，不再混出内部 ID。
    await act(async () =>
      root.render(
        <Harness
          sharedChat
          initialTokens={["reviewer"]}
          sharedPeople={[
            { handle: "alice", name: "alice", removed: false },
            { handle: "carol", name: "carol", removed: false },
          ]}
          sharedAgents={[{ id: "reviewer", handle: "alice", title: "代码审阅", enabled: true }]}
        />,
      ),
    );
    expect(selected()).toEqual(["@代码审阅"]);

    // 回复 user:carol 且未显式选人时，默认仍指向本机 foreman，占位符同步提示默认收件人；回复头显示 carol 而非 user:carol。
    await act(async () =>
      root.render(
        <Harness
          key="reply-carol"
          sharedChat
          sharedDefaultRecipient="dev"
          replyTarget={{ eventId: "e-carol", by: "user:carol", text: "好的" }}
        />,
      ),
    );
    expect(placeholder()).toBe("sharedChat.placeholderDefault");
    expect(selected()).toEqual([]);
    expect(host.querySelector("[data-composer-send-primary]")?.getAttribute("aria-label")).toBe(
      "sendMessage",
    );
    expect(host.textContent).toContain("carol");
    expect(host.textContent).not.toContain("user:carol");

    await act(async () =>
      root.render(
        <Harness
          key="reply-former"
          sharedChat
          replyTarget={{ eventId: "e-former", by: "user:former", text: "之前说的" }}
        />,
      ),
    );
    expect(host.textContent).toContain("老成员");
    expect(host.textContent).not.toContain("user:former");

    // 同名 Agent（不同人和同一人）在点名芯片上只展示名称，不携带内部 ID。
    useGroupStore.setState({
      groupDoc: {
        group_id: "g",
        shared_group: {
          handle: "bob",
          read_only: false,
          people: [
            { handle: "alice", name: "alice", removed: false },
            { handle: "carol", name: "carol", removed: false },
          ],
          agents: [
            { id: "alice-r1", handle: "alice", title: "代码审阅", enabled: true },
            { id: "alice-r2", handle: "alice", title: "代码审阅", enabled: true },
            { id: "carol-r1", handle: "carol", title: "代码审阅", enabled: true },
          ],
        },
      },
    });
    await act(async () =>
      root.render(<Harness key="dup-agents" sharedChat initialTokens={["carol-r1", "alice-r1"]} />),
    );
    expect(selected()).toEqual(["@代码审阅", "@代码审阅"]);
  } finally {
    await act(async () => root.unmount());
    useUIStore.setState({ isWebAdmin: previousAdmin });
    useGroupStore.setState(originalGroup, true);
    host.remove();
  }
});

it("uses a native sr-only file input label so compact mobile attach never drops iOS file selection and enables file-only sends", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSend = vi.fn();

  function FileHarness() {
    const composerRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [files, setFiles] = useState<File[]>([]);
    const noop = () => {};
    return (
      <ChatComposer
        isDark={false}
        isSmallScreen
        selectedGroupId="g"
        actors={[]}
        destGroupId="g"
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
        toTokens={[]}
        onToggleRecipient={noop}
        onClearRecipients={noop}
        composerFiles={files}
        onRemoveComposerFile={(idx) => setFiles((cur) => cur.filter((_, i) => i !== idx))}
        appendComposerFiles={(incoming) => setFiles((cur) => [...cur, ...incoming])}
        fileInputRef={fileInputRef}
        composerRef={composerRef}
        setComposerText={useComposerStore.getState().setComposerText}
        prefixOnlyDraft={false}
        onSendMessage={onSend}
        showMentionMenu={false}
        setShowMentionMenu={noop}
        mentionSuggestions={[]}
        setMentionFilter={noop}
        setMentionKind={noop}
        setMentionActorScope={noop}
        setMentionTargetGroupId={noop}
        composerGroupMentionTokens={[]}
        setComposerGroupMentionTokens={noop}
        composerAgentMentionTokens={[]}
        setComposerAgentMentionTokens={noop}
        slashCommands={[]}
      />
    );
  }

  try {
    await act(async () => root.render(<FileHarness />));
    const footer = host.querySelector("footer")!;
    const label = host.querySelector<HTMLLabelElement>("label[data-composer-attach]")!;
    const input = host.querySelector<HTMLInputElement>('footer input[type="file"]')!;
    expect(label).not.toBeNull();
    expect(input).not.toBeNull();
    expect(label.htmlFor).toBe(input.id);
    expect(input.className).toContain("sr-only");
    expect(input.className).not.toContain("hidden");
    expect(footer.getAttribute("data-composer-compact")).toBe("true");

    // 紧凑态点击原生 label 不应同步触发展开重排吞掉系统文件选择器手势。
    await act(async () => label.click());
    expect(footer.getAttribute("data-composer-compact")).toBe("true");

    // 选完文件回来后自动展开，且不填文字也能直接发送。
    const file = new File(["hello"], "report.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(footer.getAttribute("data-composer-compact")).toBeNull();
    const sendBtn = host.querySelector<HTMLButtonElement>("[data-composer-send-primary]")!;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => sendBtn.click());
    expect(onSend).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});

it("keeps the mobile action bar on a single row and opens the model popover without expanding the compact composer", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useComposerStore.setState({ composerText: "" });
  const originalRefreshSettings = useGroupStore.getState().refreshSettings;
  useGroupStore.setState({ refreshSettings: async () => {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const foreman: Actor = {
    id: "dev",
    title: "dev",
    role: "foreman",
    runtime: "claude",
    command: ["claude", "--model", "opus", "--effort", "high"],
  };
  try {
    await act(async () =>
      root.render(<Harness sharedChat sharedDefaultRecipient="dev" actors={[foreman]} />),
    );
    const footer = host.querySelector("footer")!;
    const actionBar = host.querySelector<HTMLElement>("[data-composer-action-bar]")!;
    const trailing = host.querySelector<HTMLElement>("[data-composer-trailing]")!;
    const pill = host.querySelector<HTMLButtonElement>("button[data-composer-runtime-pill]")!;

    expect(footer.getAttribute("data-composer-compact")).toBe("true");
    expect(actionBar.className).toContain("flex-nowrap");
    expect(actionBar.className).not.toContain("flex-wrap");
    expect(trailing.contains(pill)).toBe(true);
    expect(pill.className).toContain("!min-h-0");
    expect(pill.className).toContain("!min-w-0");

    // 紧凑态点击模型快切胶囊直接原位弹出浮层，不触发输入框展开跳动。
    await act(async () => pill.click());
    expect(footer.getAttribute("data-composer-compact")).toBe("true");
    expect(document.querySelector("[data-composer-model-popover]")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState({ refreshSettings: originalRefreshSettings });
    host.remove();
  }
});
