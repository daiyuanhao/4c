// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MessageActions } from "../../components/messageBubble/MessageActions";
import {
  chetSessionRoute,
  groupCloneSessionScope,
  isGroupCloneSessionScope,
  parseGroupCloneSessionScope,
} from "../../services/api/chets";
import { isGroupClonesRouteMissing, type GroupCloneSummary } from "../../services/api/groupClones";
import { GroupCloneDeleteDialog } from "./GroupCloneDeleteDialog";
import { GroupCloneTopTab } from "./GroupCloneTopTab";
import { ChetAssistantAvatarContext } from "../chet/chetScope";
import { ChetBlock } from "../chet/ChetTimelineRows";
import { ChetTimeline } from "../chet/ChetTimelineView";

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

function makeClone(overrides: Partial<GroupCloneSummary> = {}): GroupCloneSummary {
  return {
    id: "clone-1",
    group_id: "g_1",
    title: "排查分身",
    created_at: "2026-12-30T11:00:00Z",
    source: {
      event_id: "ev-1",
      actor_id: "design",
      actor_title: "design",
      avatar_url: null,
      avatar_badge: null,
      available: true,
    },
    runtime: "antigravity",
    model: null,
    has_user_turns: false,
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

describe("group clone routing scope & error classification", () => {
  it("routes group clone scopes to /api/v1/groups/{gid}/clones/{cid}", () => {
    const scope = groupCloneSessionScope("g_abc", "c-123");
    expect(isGroupCloneSessionScope(scope)).toBe(true);
    expect(parseGroupCloneSessionScope(scope)).toEqual({ groupId: "g_abc", cloneId: "c-123" });
    expect(chetSessionRoute("/chet/history", undefined, scope)).toBe(
      "/api/v1/groups/g_abc/clones/c-123/chet/history",
    );
    expect(chetSessionRoute("/codex_voice/calls/active", undefined, scope)).toBe(
      "/api/v1/groups/g_abc/clones/c-123/codex_voice/calls/active",
    );
  });

  it("distinguishes missing route 404 from business clone 404 errors", () => {
    expect(isGroupClonesRouteMissing({ code: "http_404", message: "Not Found" })).toBe(true);
    expect(isGroupClonesRouteMissing({ code: "group_clone_not_found", message: "missing" })).toBe(
      false,
    );
    expect(isGroupClonesRouteMissing({ code: "group_not_found", message: "missing" })).toBe(false);
  });
});

describe("GroupCloneTopTab & GroupCloneDeleteDialog", () => {
  it("shows working dot, unread dot, inline rename, and close trigger", async () => {
    const onSelect = vi.fn();
    const onRename = vi.fn();
    const onRequestClose = vi.fn();
    const clone = makeClone({ status: { ...baseStatus, working: ["in-1"] } });

    await act(async () =>
      root.render(
        <GroupCloneTopTab
          clone={clone}
          isActive={false}
          unread
          isDark={false}
          onSelect={onSelect}
          onRename={onRename}
          onRequestClose={onRequestClose}
        />,
      ),
    );

    expect(host.querySelector('[data-group-clone-working="clone-1"]')).not.toBeNull();
    expect(host.querySelector('[data-group-clone-unread="clone-1"]')).not.toBeNull();

    const tabBtn = host.querySelector<HTMLButtonElement>('button[role="tab"]')!;
    await act(async () => tabBtn.click());
    expect(onSelect).toHaveBeenCalledWith("clone-1");

    // 双击行内重命名
    await act(async () => {
      tabBtn.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const input = host.querySelector<HTMLInputElement>(
      '[data-group-clone-rename-input="clone-1"]',
    )!;
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "接口联调",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRename).toHaveBeenCalledWith("clone-1", "接口联调");

    // 点击关闭触发销毁回调
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-group-clone-close="clone-1"]')!.click();
    });
    expect(onRequestClose).toHaveBeenCalledWith(clone);
  });

  it("renders honest confirmation dialog for non-empty clone deletion", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    await act(async () =>
      root.render(
        <GroupCloneDeleteDialog open title="排查分身" onCancel={onCancel} onConfirm={onConfirm} />,
      ),
    );

    expect(document.body.querySelector("[data-group-clone-delete-dialog]")).not.toBeNull();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>("[data-group-clone-delete-confirm]")!.click();
    });
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("disables branch action in MessageActions with explanation when branchDisabled is true", async () => {
    const onBranch = vi.fn();
    await act(async () =>
      root.render(
        <MessageActions
          part="bar"
          eventId="ev-remote"
          event={{ id: "ev-remote", kind: "chat.message", by: "remote-1" }}
          copyableMessageText="hello"
          onCopyMessageText={vi.fn()}
          canReply
          onReply={vi.fn()}
          onBranch={onBranch}
          branchDisabled
          branchDisabledReason="远端成员不支持克隆"
        />,
      ),
    );

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="messageActions"]')!.click();
    });
    const branchBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-message-menu-action="branch"]',
    )!;
    expect(branchBtn).not.toBeNull();
    expect(branchBtn.getAttribute("aria-disabled")).toBe("true");
    expect(branchBtn.textContent).toContain("远端成员不支持克隆");
    await act(async () => branchBtn.click());
    expect(onBranch).not.toHaveBeenCalled();
  });

  it("uses source member ActorAvatar instead of ChetHead in empty state and reply rows when assistant avatar override is provided", async () => {
    await act(async () =>
      root.render(
        <ChetAssistantAvatarContext.Provider
          value={{ runtime: "codex", title: "Gem", isDark: false, emptyHint: "private clone hint" }}
        >
          <ChetTimeline
            items={[]}
            liveTurns={[]}
            loaded
            hasOlder={false}
            loadingOlder={false}
            onLoadOlder={vi.fn()}
            isDark={false}
            actions={{
              problems: new Map(),
              storageAvailable: true,
              sendAgainDisabled: false,
              resentIds: new Set(),
              onSendAgain: vi.fn(),
              onRetry: vi.fn(),
              onPutBack: vi.fn(),
              onDismiss: vi.fn(),
              onReviewRecovery: vi.fn(),
            }}
          />
          <ChetBlock meta={<span className="lcd-row-name">Gem</span>}>
            <p>hello</p>
          </ChetBlock>
        </ChetAssistantAvatarContext.Provider>,
      ),
    );

    expect(host.querySelector("[data-chet-head]")).toBeNull();
    expect(host.querySelectorAll("[data-runtime-logo]").length).toBe(2);
    expect(host.textContent).toContain("private clone hint");
  });
});
