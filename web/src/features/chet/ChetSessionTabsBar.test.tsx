// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MessageActions } from "../../components/messageBubble/MessageActions";
import type { ChetSessionSummary } from "../../services/api/chetSessions";
import { useGroupStore } from "../../stores";
import type { ActorProfile } from "../../types";
import { ChetSessionRuntimeDialog } from "./ChetSessionRuntimeDialog";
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
  it("renders concurrent working dots, unread dots, inline rename, and close/archive without archived menu", async () => {
    const onSelect = vi.fn();
    const onCreate = vi.fn();
    const onRename = vi.fn();
    const onArchive = vi.fn();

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

    await act(async () =>
      root.render(
        <ChetSessionTabsBar
          chetName="Chet"
          openSessions={openSessions}
          activeSessionId="main"
          unreadSessionIds={new Set(["s-1"])}
          mainWorking
          onSelectSession={onSelect}
          onCreateSession={onCreate}
          onRenameSession={onRename}
          onArchiveSession={onArchive}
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

    // 点击关闭按钮归档会话，顶栏不再渲染已归档历史菜单按钮
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-chet-session-close="s-2"]')!.click(),
    );
    expect(onArchive).toHaveBeenCalledWith("s-2");
    expect(host.querySelector("[data-chet-session-archived]")).toBeNull();
  });

  it("provides ⋮ menu with rename/edit-settings on main and rename/switch-runtime/close on clones, plus runtime indicators", async () => {
    const onRename = vi.fn();
    const onArchive = vi.fn();
    const onEditMainSettings = vi.fn();
    const onChangeSessionRuntime = vi.fn();

    const openSessions = [
      makeSession({ id: "main", effective_runtime: "claude" }),
      makeSession({
        id: "s-codex",
        title: "Codex 分身",
        runtime: { runtime: "codex" },
        effective_runtime: "codex",
      }),
      makeSession({
        id: "s-broken",
        title: "失效配置",
        runtime: { profile_id: "p-gone", profile_scope: "global", profile_owner: "" },
        effective_runtime: null,
      }),
    ];

    await act(async () =>
      root.render(
        <ChetSessionTabsBar
          chetName="nn"
          chetDefaultRuntime="claude"
          openSessions={openSessions}
          activeSessionId="s-codex"
          unreadSessionIds={new Set()}
          onSelectSession={vi.fn()}
          onCreateSession={vi.fn()}
          onRenameSession={onRename}
          onArchiveSession={onArchive}
          onEditMainSettings={onEditMainSettings}
          onChangeSessionRuntime={onChangeSessionRuntime}
        />,
      ),
    );

    // 独立 Runtime 分身展示 Runtime 图标；失效 Profile 分身展示琥珀点。
    expect(
      host.querySelector('[data-chet-session-tab="s-codex"] [data-runtime-logo]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-chet-session-tab="s-broken"] [data-chet-session-runtime-missing]'),
    ).not.toBeNull();

    // 1. main 分身 ⋮ 菜单：有重命名 + 编辑设置，无切换 Runtime 和关闭。
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-chet-session-menu="main"]')!.click();
    });
    expect(
      document.body.querySelector('[role="menuitem"][data-menu-action="rename-session"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector('[role="menuitem"][data-menu-action="switch-runtime"]'),
    ).toBeNull();
    expect(
      document.body.querySelector('[role="menuitem"][data-menu-action="close-session"]'),
    ).toBeNull();
    const editMainItem = document.body.querySelector<HTMLButtonElement>(
      '[role="menuitem"][data-menu-action="edit-chet-settings"]',
    )!;
    expect(editMainItem).not.toBeNull();
    await act(async () => editMainItem.click());
    expect(onEditMainSettings).toHaveBeenCalledTimes(1);

    // 2. 子分身 ⋮ 菜单：点击「切换 Runtime」触发回调。
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-chet-session-menu="s-codex"]')!.click();
    });
    const switchItem = document.body.querySelector<HTMLButtonElement>(
      '[role="menuitem"][data-menu-action="switch-runtime"]',
    )!;
    expect(switchItem).not.toBeNull();
    expect(
      document.body.querySelector('[role="menuitem"][data-menu-action="close-session"]'),
    ).not.toBeNull();
    await act(async () => switchItem.click());
    expect(onChangeSessionRuntime).toHaveBeenCalledWith(openSessions[1]);

    // 3. 子分身 ⋮ 菜单：点击「重命名」弹出内联框并保存。
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-chet-session-menu="s-codex"]')!.click();
    });
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[role="menuitem"][data-menu-action="rename-session"]')!
        .click();
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    });
    const renameInput = host.querySelector<HTMLInputElement>(
      '[data-chet-session-rename-input="s-codex"]',
    )!;
    expect(renameInput).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        renameInput,
        "深度调研",
      );
      renameInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRename).toHaveBeenCalledWith("s-codex", "深度调研");
  });
});

describe("ChetSessionRuntimeDialog", () => {
  it("submits follow/runtime/profile overrides and handles 409 busy confirmation", async () => {
    useGroupStore.setState({
      runtimeDetectionStatus: "ready",
      runtimes: [
        { name: "claude", display_name: "Claude Code", available: true },
        { name: "codex", display_name: "Codex", available: true },
      ],
    });
    const session = makeSession({
      id: "s-1",
      title: "调研分身",
      runtime: null,
      effective_runtime: "claude",
    });
    const profiles: ActorProfile[] = [
      {
        id: "prof-codex",
        name: "Codex Fast",
        scope: "global",
        owner_id: "",
        runtime: "codex",
        runner: "headless",
        command: "codex",
        submit: "enter",
        env: {},
        created_at: "2026-12-30T00:00:00Z",
        updated_at: "2026-12-30T00:00:00Z",
        revision: 1,
      },
    ];
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: "codex_voice_settings_busy", message: "busy" })
      .mockResolvedValueOnce({
        ok: true,
        session: {
          ...session,
          runtime: { profile_id: "prof-codex", profile_scope: "global", profile_owner: "" },
          effective_runtime: "codex",
        },
      });
    const onClose = vi.fn();

    // 每次都是新对象，和会话列表定时刷新后一样。
    const render = () =>
      act(async () =>
        root.render(
          <ChetSessionRuntimeDialog
            isOpen
            isDark={false}
            chetName="nn"
            chetDefaultRuntime="claude"
            session={{ ...session }}
            profiles={profiles}
            onSubmit={onSubmit}
            onClose={onClose}
          />,
        ),
      );
    await render();

    // 切到「使用配置」并点击保存：首次遇到 409 busy，展开内联确认按钮。
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>('[data-chet-session-runtime-mode="profile"]')!
        .click();
    });
    await render();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>("[data-chet-session-runtime-save]")!.click();
    });
    expect(onSubmit).toHaveBeenNthCalledWith(
      1,
      "s-1",
      { profile_id: "prof-codex", profile_scope: "global", profile_owner: "" },
      false,
    );
    await render();
    expect(document.body.querySelector("[data-chet-session-runtime-busy]")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // 点击「停止当前工作并切换」携带 discardCurrentWork=true 重试并成功关闭弹窗。
    await act(async () => {
      document.body
        .querySelector<HTMLButtonElement>("[data-chet-session-runtime-confirm-discard]")!
        .click();
    });
    expect(onSubmit).toHaveBeenNthCalledWith(
      2,
      "s-1",
      { profile_id: "prof-codex", profile_scope: "global", profile_owner: "" },
      true,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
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
