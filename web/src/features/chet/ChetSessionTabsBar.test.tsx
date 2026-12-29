// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MessageActions } from "../../components/messageBubble/MessageActions";
import type { ChetSessionSummary } from "../../services/api/chetSessions";
import { ChetSessionTabsBar } from "./ChetSessionTabsBar";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const baseStatus = {
  generation: null,
  preparing: [],
  queued: [],
  working: [],
  history_write_failed: false,
  start_problem: null,
  owner_busy: false,
  manually_stopped: false,
  restart_required: false,
};

function makeSession(overrides: Partial<ChetSessionSummary> = {}): ChetSessionSummary {
  return {
    id: "main",
    title: "",
    created_at: "2026-12-29T00:00:00Z",
    archived: false,
    branched_from: null,
    latest_result_id: null,
    status: baseStatus,
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("ChetSessionTabsBar", () => {
  it("renders concurrent working dots, unread dots, inline rename, close/archive, and archived restore", async () => {
    const onSelect = vi.fn();
    const onCreate = vi.fn();
    const onRename = vi.fn();
    const onArchive = vi.fn();
    const onRestore = vi.fn();

    const openSessions = [
      makeSession({ id: "main" }),
      makeSession({
        id: "s-1",
        title: "重构方案",
        status: { ...baseStatus, working: ["in-1"] },
        latest_result_id: "res-1",
      }),
      makeSession({ id: "s-2", title: "" }),
    ];
    const archivedSessions = [makeSession({ id: "s-old", title: "历史排查", archived: true })];

    await act(async () =>
      root.render(
        <ChetSessionTabsBar
          chetName="Chet"
          openSessions={openSessions}
          archivedSessions={archivedSessions}
          activeSessionId="main"
          unreadSessionIds={new Set(["s-1"])}
          mainWorking
          onSelectSession={onSelect}
          onCreateSession={onCreate}
          onRenameSession={onRename}
          onArchiveSession={onArchive}
          onRestoreSession={onRestore}
        />,
      ),
    );

    // 多个并发会话均可同时显示工作态呼吸绿点，非活跃有新结果的 Tab 显示未读点
    expect(host.querySelector('[data-chet-session-working="main"]')).not.toBeNull();
    expect(host.querySelector('[data-chet-session-working="s-1"]')).not.toBeNull();
    expect(host.querySelector('[data-chet-session-unread="s-1"]')).not.toBeNull();
    // main 不可关闭，非 main 均有归档关闭按钮，且压制触屏 44px 强撑与非激活态占位
    expect(host.querySelector('[data-chet-session-close="main"]')).toBeNull();
    const s1Close = host.querySelector('[data-chet-session-close="s-1"]');
    expect(s1Close).not.toBeNull();
    expect(s1Close?.getAttribute("class")).toContain("!min-h-0 !min-w-0");
    expect(s1Close?.getAttribute("class")).toContain("pointer-coarse:hidden");
    expect(
      host
        .querySelector('[data-chet-session-tab="main"] button[role="tab"]')
        ?.getAttribute("class"),
    ).toContain("!min-h-0 !min-w-0");

    // 点击 + 新建会话 Tab
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chet-session-add]")!.click(),
    );
    expect(onCreate).toHaveBeenCalledTimes(1);

    // 双击 main 与非 main Tab 均支持行内重命名（零 window.prompt）
    const mainTabButton = host.querySelector<HTMLButtonElement>(
      '[data-chet-session-tab="main"] button[role="tab"]',
    )!;
    await act(async () => {
      mainTabButton.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const mainRenameInput = host.querySelector<HTMLInputElement>(
      '[data-chet-session-rename-input="main"]',
    )!;
    expect(mainRenameInput).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        mainRenameInput,
        "主线任务",
      );
      mainRenameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      mainRenameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRename).toHaveBeenCalledWith("main", "主线任务");

    const s1TabButton = host.querySelector<HTMLButtonElement>(
      '[data-chet-session-tab="s-1"] button[role="tab"]',
    )!;
    await act(async () => {
      s1TabButton.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const renameInput = host.querySelector<HTMLInputElement>(
      '[data-chet-session-rename-input="s-1"]',
    )!;
    expect(renameInput).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        renameInput,
        "并发会话设计",
      );
      renameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRename).toHaveBeenCalledWith("s-1", "并发会话设计");

    // 点击关闭按钮归档会话
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-chet-session-close="s-2"]')!.click(),
    );
    expect(onArchive).toHaveBeenCalledWith("s-2");

    // 点开归档列表并一键恢复
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chet-session-archived]")!.click(),
    );
    const restoreBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-chet-session-restore="s-old"]',
    );
    expect(restoreBtn).not.toBeNull();
    await act(async () => restoreBtn!.click());
    expect(onRestore).toHaveBeenCalledWith("s-old");
  });
});

describe("MessageActions branch in new chat", () => {
  it("renders Branch in new chat inside overflow menu only when onBranch is provided", async () => {
    const onBranch = vi.fn();
    await act(async () =>
      root.render(
        <MessageActions
          part="bar"
          eventId="rec-1"
          event={{ by: "assistant" }}
          copyableMessageText="hello"
          onCopyMessageText={vi.fn()}
          canReply
          onReply={vi.fn()}
          onBranch={onBranch}
        />,
      ),
    );
    const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="messageActions"]');
    expect(moreBtn).not.toBeNull();
    await act(async () => moreBtn!.click());

    const branchBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-message-menu-action="branch"]',
    );
    expect(branchBtn).not.toBeNull();
    expect(branchBtn?.textContent).toContain("branchInNewChat");
    await act(async () => branchBtn!.click());
    expect(onBranch).toHaveBeenCalledTimes(1);
  });
});
