// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { LedgerEvent } from "../types";
import { VirtualMessageList } from "./VirtualMessageList";
import { VIRTUALIZATION_THRESHOLD } from "./virtualMessageListHelpers";
import type { VirtualMessageListProps } from "./virtualMessageList/types";

// Keep the real virtualizer and record which messages it mounts before the
// first scheduled scroll. Checking only the eventual position misses a second render.
const mounted = vi.hoisted(() => [] as string[]);
vi.mock("./MessageBubble", () => ({
  MessageBubble: ({
    event,
    onOpenReplyTarget,
  }: {
    event: LedgerEvent;
    onOpenReplyTarget?: (id: string) => void;
  }) => {
    mounted.push(String(event.id));
    const target = (event.data as { reply_to?: string })?.reply_to;
    return target ? (
      <button data-jump={target} onClick={() => onOpenReplyTarget?.(target)}>
        jump
      </button>
    ) : null;
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement;
let root: Root;
const messages: LedgerEvent[] = Array.from({ length: 120 }, (_, i) => ({
  id: "m" + i,
  kind: "chat.message",
  by: "agent",
  data: { text: "a line\n".repeat(1 + (i % 5)) },
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openList(options: Partial<VirtualMessageListProps> = {}) {
  mounted.length = 0;
  await act(async () => {
    root.render(
      <VirtualMessageList
        messages={messages}
        actors={[]}
        agentStates={[]}
        taskById={new Map()}
        isDark={false}
        groupId="group"
        groupLabelById={{}}
        onReply={vi.fn()}
        onShowRecipients={vi.fn()}
        showScrollButton={false}
        onScrollButtonClick={vi.fn()}
        chatUnreadCount={0}
        {...options}
      />,
    );
  });
}

it.each(["ready", "loading"])(
  "mounts the newest messages first when the live tail is %s on entry",
  async (state) => {
    if (state === "loading") await openList({ messages: [] });
    await openList();
    expect(mounted).toContain("m119");
    expect(mounted).not.toContain("m0");
  },
);

it("keeps the requested message in the first live range after leaving its context", async () => {
  await openList({
    viewKey: "group:window:m43",
    messages: messages.slice(13, 74),
    contextWindow: true,
    initialScrollTargetId: "m43",
  });
  await openList({
    viewKey: "group:live:jump:1",
    liveJumpActive: true,
    initialScrollAnchorId: "m43",
    initialScrollAnchorOffsetPx: -101,
    showScrollButton: true,
    chatUnreadCount: 2,
  });
  expect(mounted).toContain("m43");
  expect(mounted).not.toContain("m0");
  expect(mounted).not.toContain("m119");
});

it("starts a jump within a filtered live list at the requested message", async () => {
  await openList({ liveJumpActive: true, initialScrollAnchorId: "m72", hasActiveFilters: true });
  expect(mounted).toContain("m72");
  expect(mounted).not.toContain("m0");
});

it("keeps a jump to the last message within the live range", async () => {
  await openList({ liveJumpActive: true, initialScrollAnchorId: "m119" });
  expect(mounted).toContain("m119");
  expect(mounted).not.toContain("m0");
});

it.each([
  { initialScrollOffsetPx: 0 },
  { liveJumpActive: true, initialScrollAnchorId: "m43", initialScrollOffsetPx: 0 },
  { liveJumpActive: true, initialScrollAnchorId: "missing" },
  { initialScrollTargetId: "m4" },
  { initialScrollAnchorId: "m43" },
  { contextWindow: true },
  { hasActiveFilters: true },
  { chatUnreadCount: 1 },
  { showScrollButton: true },
])("keeps the existing opening position for %o", async (props) => {
  await openList(props);
  expect(mounted).toContain("m0");
  expect(mounted).not.toContain("m119");
});

it("does not jump to the end when an open list becomes virtual", async () => {
  await openList({ messages: messages.slice(0, VIRTUALIZATION_THRESHOLD - 1) });
  await openList();
  expect(mounted).toContain("m0");
  expect(mounted).not.toContain("m119");
});

it("starts inside the conversation at a saved offset", async () => {
  await openList({ initialScrollAnchorId: "m42", initialScrollOffsetPx: 6000 });
  expect(mounted.length).toBeGreaterThan(0);
  expect(mounted).not.toContain("m0");
  expect(mounted).not.toContain("m119");
});

it("respects a scroll gesture before the first messages arrive", async () => {
  await openList({ messages: [] });
  const log = host.querySelector(".chat-reading-scroller")!;
  await act(async () => {
    log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
  });
  await openList();
  expect(mounted).toContain("m0");
  expect(mounted).not.toContain("m119");
});

function update(id: string): LedgerEvent {
  return {
    id,
    kind: "chat.message",
    by: "dev",
    data: { text: "Completed " + id, to: ["lead"], message_mode: "mail" },
  };
}

it.each([21, 22])(
  "keeps the same renderer and focused header when toggling near the virtual threshold with %i older rows",
  async (older) => {
    await openList({
      collapseInternalChatter: true,
      messages: [...messages.slice(0, older), update("a"), update("b")],
    });
    const head = host.querySelector<HTMLButtonElement>("[data-update-fold]")!;
    const row = head.closest<HTMLElement>("[data-message-row]")!;
    const position = row.style.position;
    head.focus();
    for (const open of [true, false]) {
      await act(async () => head.click());
      expect(head.getAttribute("aria-expanded")).toBe(String(open));
      expect(host.querySelector("[data-update-fold]")).toBe(head);
      expect(document.activeElement).toBe(head);
      expect(row.style.position).toBe(position);
    }
  },
);

it.each([0, 110])(
  "discloses individual messages without losing their IDs with %i older rows",
  async (count) => {
    const onScrollChange = vi.fn();
    const options = {
      collapseInternalChatter: true,
      onScrollChange,
      messages: [...messages.slice(0, count), update("u1"), update("u2")],
    };
    await openList(options);
    const head = host.querySelector<HTMLButtonElement>("[data-update-fold]")!;
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(head.textContent).toContain("Completed u2");
    expect(mounted).not.toContain("u1");
    await act(async () => head.click());
    expect(onScrollChange).toHaveBeenCalledWith(false);
    expect(host.querySelectorAll("[data-update-member]")).toHaveLength(2);
    expect(mounted).not.toContain("u2");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-message-id="u2"] button')!.click(),
    );
    expect(mounted).toContain("u2");
    expect(mounted).not.toContain("u1");
    await openList({ ...options, messages: [...options.messages, update("u3")] });
    expect(host.querySelectorAll("[data-update-member]")).toHaveLength(3);
    expect(host.querySelector('[data-message-id="u2"] button')?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    await act(async () => head.click());
    expect(host.querySelector("[data-update-member]")).toBeNull();
  },
);

it("opens both the fold and a quoted message before navigating to it", async () => {
  await openList({
    collapseInternalChatter: true,
    messages: [
      update("u1"),
      update("u2"),
      {
        id: "response",
        kind: "chat.message",
        by: "user",
        data: { to: ["dev"], text: "Thanks", reply_to: "u2" },
      },
    ],
  });
  await act(async () => host.querySelector<HTMLButtonElement>('[data-jump="u2"]')!.click());
  expect(host.querySelector('[data-message-id="u2"] button')?.getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(mounted).toContain("u2");
  expect(mounted).not.toContain("u1");
});
