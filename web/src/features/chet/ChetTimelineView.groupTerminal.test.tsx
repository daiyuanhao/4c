// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChetGroupSource } from "../../services/api/chet";
import type { ChetProgressItem, ChetRequestItem, ChetTimelineItem } from "./chetTimeline";
import { ChetTimeline, type ChetRequestActions } from "./ChetTimelineView";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
// The renderer's own button is covered with MessageBubble; here only the target matters.
vi.mock("../../components/LazyMarkdownRenderer", () => ({
  LazyMarkdownRenderer: ({
    content,
    onBringToTerminal,
  }: {
    content: string;
    onBringToTerminal?: (command: string) => void;
  }) => (
    <div>
      {content}
      {onBringToTerminal ? (
        <button type="button" data-bring onClick={() => onBringToTerminal("echo hi")}>
          bring
        </button>
      ) : null}
    </div>
  ),
}));

const available: ChetGroupSource = {
  status: "available",
  group_title: "Design",
  sender_title: "Member",
  text: "how do I release?",
  sent_at: "2026-12-08T12:00:00Z",
  has_attachments: false,
  truncated: false,
  reply_event_id: null,
};

function answered(id: string, group?: string): ChetRequestItem {
  return {
    kind: "request",
    id,
    source: group ? "group" : "text",
    createdAt: "2026-12-08T12:00:00Z",
    text: "ask",
    context: group ? null : { group_id: "g-page", group_title: "Page", scope_key: null },
    state: "completed",
    outcome: {
      generation: "gen",
      turn_id: `t-${id}`,
      status: "completed",
      text: "run it",
      error: "",
    },
    resultAt: "2026-12-08T12:01:00Z",
    outcomeShownLater: false,
    notStartedReason: "",
    sourceMissing: false,
    group: group
      ? {
          input: {
            group_id: group,
            group_generation: "g-gen",
            event_id: `ev-${id}`,
            sender: { kind: "user" },
            reply_to: null,
          },
          message: available,
        }
      : null,
  };
}

const actions: ChetRequestActions = {
  problems: new Map(),
  storageAvailable: true,
  sendAgainDisabled: false,
  resentIds: new Set(),
  onSendAgain: vi.fn(),
  onRetry: vi.fn(),
  onPutBack: vi.fn(),
  onDismiss: vi.fn(),
  onReviewRecovery: vi.fn(),
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(
  items: ChetTimelineItem[],
  onBringToTerminal?: (c: string, g: string | null) => void,
  hasOlder = false,
  onOpenGroupMessage?: (group: string, event: string) => void,
) {
  act(() =>
    root.render(
      <ChetTimeline
        items={items}
        liveTurns={[]}
        loaded
        hasOlder={hasOlder}
        loadingOlder={false}
        onLoadOlder={vi.fn()}
        isDark={false}
        actions={actions}
        onOpenGroupMessage={onOpenGroupMessage}
        onBringToTerminal={onBringToTerminal}
      />,
    ),
  );
}

it("sends an answer's command to the Group the request came from", () => {
  const bring = vi.fn();
  render([answered("a", "g1")], bring);
  act(() => host.querySelector<HTMLButtonElement>("[data-bring]")!.click());
  expect(bring).toHaveBeenCalledWith("echo hi", "g1");
});

it("leaves the Group open for a typed request, whatever page it was asked from", () => {
  const bring = vi.fn();
  render([answered("a")], bring);
  act(() => host.querySelector<HTMLButtonElement>("[data-bring]")!.click());
  expect(bring).toHaveBeenCalledWith("echo hi", null);
});

it("asks for the Group when the answer opens loaded history and earlier pages are unread", () => {
  const bring = vi.fn();
  render([answered("a", "g1")], bring, true);
  act(() => host.querySelector<HTMLButtonElement>("[data-bring]")!.click());
  expect(bring).toHaveBeenCalledWith("echo hi", null);
});

it("offers nothing where no terminal can open", () => {
  render([answered("a", "g1")]);
  expect(host.querySelector("[data-bring]")).toBeNull();
});

it("shows a single progress line that can open its Group but never offers a send or retry", () => {
  const open = vi.fn();
  const progress: ChetProgressItem = {
    kind: "progress",
    id: "p1",
    createdAt: available.sent_at,
    input: {
      group_id: "g1",
      group_generation: "gen",
      event_id: "source-1",
      sender: { kind: "actor", actor_id: "dev" },
      reply_to: null,
    },
    message: { ...available, text: "First step done.\n   Checking the output." },
  };
  render([progress], undefined, false, open);
  const line = host.querySelector<HTMLButtonElement>("button[data-chet-progress]");
  expect(line?.textContent).toContain("First step done. Checking the output.");
  expect(line?.textContent).toContain("Design");
  expect(
    host.querySelector("[data-chet-request], [data-chet-state], [data-chet-answer]"),
  ).toBeNull();
  expect(host.querySelectorAll("button")).toHaveLength(1);
  line!.click();
  expect(open).toHaveBeenCalledWith("g1", "source-1");
  render([{ ...progress, message: { status: "unavailable" } }], undefined, false, open);
  expect(host.querySelector("[data-chet-progress]")?.textContent).toContain(
    "chet.groupMessageUnavailable",
  );
  expect(host.querySelector("button")).toBeNull();
});
