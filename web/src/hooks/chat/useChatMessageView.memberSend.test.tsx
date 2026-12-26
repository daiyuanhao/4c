// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { OutboxEntry } from "../../stores/chatOutboxStore";
import { EMPTY_CHAT_BUCKET } from "../../stores/groupStoreCore";
import { useGroupStore } from "../../stores";
import type { LedgerEvent } from "../../types";

const search = vi.hoisted(() => vi.fn());
const fetchStatuses = vi.hoisted(() => vi.fn());

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  searchChatMessages: search,
  fetchLedgerStatuses: fetchStatuses,
}));

import { mergeSparseLiveTailEvents, useChatMessageView } from "./useChatMessageView";

type View = ReturnType<typeof useChatMessageView>;
let view: View;
let root: Root;
let host: HTMLDivElement;

function chatEvent(
  id: string,
  by: string,
  to: string[],
  text: string,
  ts: string,
  extra: Record<string, unknown> = {},
): LedgerEvent {
  return { id, kind: "chat.message", group_id: "g1", by, ts, data: { text, to, ...extra } };
}

function Probe({
  events,
  outboxEntries,
}: {
  events: LedgerEvent[];
  outboxEntries: Pick<OutboxEntry, "localId" | "event">[];
}) {
  view = useChatMessageView({
    selectedGroupId: "g1",
    liveJump: null,
    events,
    streamingEvents: [],
    outboxEntries,
    chatWindow: null,
    chatFilter: "all",
    directMember: { id: "design", role: "peer" },
    scrollSnapshot: null,
    hasLoadedTail: true,
    hasMoreHistory: false,
    isLoadingHistory: false,
    groupDoc: null,
    groupContext: null,
    groupSettings: null,
    actors: [],
    needsActors: false,
  });
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  search.mockReset();
  fetchStatuses.mockReset();
  fetchStatuses.mockResolvedValue({ ok: true, result: { statuses: {} } });
  useGroupStore.setState({ selectedGroupId: "g1", chatByGroup: { g1: { ...EMPTY_CHAT_BUCKET } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("keeps a newly sent message visible in a member tab between outbox settlement and forward refresh", async () => {
  const historyMsg = chatEvent("m1", "design", ["user"], "收到", "2026-12-26T10:00:00Z");
  const sentCanonical = chatEvent("m2", "user", ["design"], "可以", "2026-12-26T10:05:00Z", {
    client_id: "local_1",
  });
  const optimistic = chatEvent("local_1", "user", ["design"], "可以", "2026-12-26T10:05:00Z", {
    client_id: "local_1",
  });

  let resolveForward!: (value: {
    ok: true;
    result: { events: LedgerEvent[]; has_more: boolean; count: number; member: string };
  }) => void;
  search
    .mockResolvedValueOnce({
      ok: true,
      result: { events: [historyMsg], has_more: false, count: 1, member: "design" },
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveForward = resolve;
        }),
    );

  // 1. 初始加载成员 Tab 历史
  await act(async () => root.render(<Probe events={[historyMsg]} outboxEntries={[]} />));
  expect(view.chatMessages.map((m) => m.id)).toEqual(["m1"]);

  // 2. 用户发送消息：进入 outbox 乐观态
  await act(async () =>
    root.render(
      <Probe events={[historyMsg]} outboxEntries={[{ localId: "local_1", event: optimistic }]} />,
    ),
  );
  expect(view.chatMessages.map((m) => m.id)).toEqual(["m1", "local_1"]);

  // 3. HTTP 返回 canonical 并立刻结算清空 outbox，但 senderHistory 的 forward 请求尚未回包：
  // 消息不得短暂消失闪烁
  await act(async () => {
    useGroupStore.getState().appendEvent(sentCanonical, "g1");
    root.render(<Probe events={[historyMsg, sentCanonical]} outboxEntries={[]} />);
  });
  expect(view.chatMessages.map((m) => m.id)).toEqual(["m1", "m2"]);

  // 4. forward 回包后无缝衔接、不重复
  await act(async () => {
    resolveForward({
      ok: true,
      result: { events: [sentCanonical], has_more: false, count: 1, member: "design" },
    });
  });
  expect(view.chatMessages.map((m) => m.id)).toEqual(["m1", "m2"]);
});

it("bridges live tail events for quiet members whose history fell out of the main tail window", () => {
  const oldMemberMsg = chatEvent("old", "design", ["user"], "两天前", "2026-12-24T08:00:00Z");
  const unrelatedRecent = chatEvent("u1", "dev", ["user"], "别的聊", "2026-12-26T09:00:00Z");
  const newMemberMsg = chatEvent("m2", "user", ["design"], "刚刚发的", "2026-12-26T10:05:00Z");

  const merged = mergeSparseLiveTailEvents([oldMemberMsg], [unrelatedRecent, newMemberMsg]);
  expect(merged.map((m) => m.id)).toEqual(["old", "u1", "m2"]);
});
