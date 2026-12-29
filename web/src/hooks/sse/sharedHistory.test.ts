// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useGroupStore } from "../../stores/useGroupStore";
import type { GroupDoc, LedgerEvent } from "../../types";
import { isSharedHistory } from "../../stores/groupHistoryMerge";
import { createSharedHistoryBatch } from "./sharedHistory";

const { show, tail, search } = vi.hoisted(() => ({
  show: vi.fn(),
  tail: vi.fn(),
  search: vi.fn(),
}));
vi.mock("../../services/api", async (importOriginal) => {
  const unavailable = async () => ({ ok: false, error: { code: "unavailable", message: "" } });
  return {
    ...(await importOriginal<typeof import("../../services/api")>()),
    fetchGroup: show,
    fetchLedgerTail: tail,
    searchChatMessages: search,
    fetchActors: unavailable,
    fetchSettings: unavailable,
    fetchPresentation: unavailable,
    fetchContext: unavailable,
    fetchLedgerStatuses: unavailable,
  };
});

const group: GroupDoc = {
  group_id: "g_shared",
  shared_group: { handle: "me", joined_ms: 1000, read_only: false, people: [] },
};
const event = (ms: number, author = "alice"): LedgerEvent => ({
  kind: "chat.message",
  by: "user:" + author,
  id: "e" + ms,
  group_id: group.group_id,
  ts: new Date(ms).toISOString(),
  data: { text: "test", sg: { author, hlc: ms + "-0" } },
});
const original = useGroupStore.getState();
const rows = () => useGroupStore.getState().chatByGroup[group.group_id].events;
beforeEach(() => {
  vi.useFakeTimers();
  useGroupStore.setState({ selectedGroupId: group.group_id, groupDoc: group, chatByGroup: {} });
  useGroupStore.getState().setEvents([event(1001, "me")], group.group_id);
});
afterEach(() => {
  vi.useRealTimers();
  useGroupStore.setState(original, true);
});

it("batches verified pre-join messages without displacing live chat or duplicating a repeated page", () => {
  const history = createSharedHistoryBatch(group.group_id);
  const changed = vi.fn();
  const stop = useGroupStore.subscribe(changed);
  try {
    for (let i = 1; i <= 64; i++) expect(history.consume(event(i), false)).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(65);
    expect(rows().at(-1)?.id).toBe("e1001");
    history.consume(event(65), false);
    history.consume(event(64), false);
    history.consume(event(66), true);
    vi.advanceTimersByTime(150);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(66);
    expect(rows().at(-2)?.id).toBe("e65");
    history.consume(event(67), false);
    expect(history.consume(event(1000), false)).toBe(false);
    expect(rows().at(-2)?.id).toBe("e67");
    vi.runOnlyPendingTimers();
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});

it("only classifies a remote message from the current share strictly before admission", () => {
  expect(isSharedHistory(group, event(999))).toBe(true);
  expect(isSharedHistory(group, event(1000))).toBe(false);
  expect(isSharedHistory(group, event(900, "me"))).toBe(false);
  expect(isSharedHistory(group, { ...event(900), kind: "actor.add" })).toBe(false);
  expect(isSharedHistory(group, { ...event(900), group_id: "other" })).toBe(false);
  expect(
    isSharedHistory(group, {
      ...event(900),
      data: { sg: { author: "alice", wire_group: "old", hlc: "900-1" } },
    }),
  ).toBe(false);
  expect(isSharedHistory({ group_id: group.group_id }, event(900))).toBe(false);
  expect(isSharedHistory(group, { ...event(900), data: {} })).toBe(false);
});

it("renders the tail first and restores new messages buried under later imports on reload", async () => {
  const state = useGroupStore.getState();
  state.setEvents([], group.group_id);
  show.mockResolvedValueOnce({ ok: true, result: { group } });
  tail.mockResolvedValueOnce({
    ok: true,
    result: { events: [event(100), event(200)], has_more: true },
  });
  let finish!: () => void;
  search.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            ok: true,
            result: { events: [event(1001, "me"), event(1002)], has_more: false },
          });
      }),
  );
  void state.loadGroup(group.group_id);
  await vi.advanceTimersByTimeAsync(0);
  expect(rows().map((e) => e.id)).toEqual(["e100", "e200"]);
  expect(search).toHaveBeenCalledWith(
    group.group_id,
    "",
    expect.objectContaining({ since: new Date(1000).toISOString() }),
    expect.anything(),
  );
  state.appendEvent(event(1002), group.group_id);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(rows().map((e) => e.id)).toEqual(["e100", "e200", "e1001", "e1002"]);
});
