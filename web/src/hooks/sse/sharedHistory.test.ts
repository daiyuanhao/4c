// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useGroupStore } from "../../stores/useGroupStore";
import type { GroupDoc, LedgerEvent } from "../../types";
import { isSharedHistory } from "../../stores/groupHistoryMerge";
import { createSharedHistoryBatch } from "./sharedHistory";

const { show, tail, search, older } = vi.hoisted(() => ({
  show: vi.fn(),
  tail: vi.fn(),
  search: vi.fn(),
  older: vi.fn(),
}));
vi.mock("../../services/api", async (importOriginal) => {
  const unavailable = async () => ({ ok: false, error: { code: "unavailable", message: "" } });
  return {
    ...(await importOriginal<typeof import("../../services/api")>()),
    fetchGroup: show,
    fetchLedgerTail: tail,
    searchChatMessages: search,
    fetchOlderMessages: older,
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

it("pages in ledger order across two authors even when the oldest timestamp arrives last", async () => {
  const state = useGroupStore.getState();
  state.setEvents([], group.group_id);
  const ledger = Array.from({ length: 240 }, (_, i) =>
    i < 180 ? event(i + 200) : event(i - 180, "bob"),
  );
  show.mockResolvedValueOnce({ ok: true, result: { group } });
  tail.mockResolvedValueOnce({ ok: true, result: { events: ledger.slice(-120), has_more: true } });
  search.mockResolvedValueOnce({ ok: true, result: { events: [], has_more: false } });
  older.mockImplementation(async (_groupId, before, limit) => {
    const end = ledger.findIndex((e) => e.id === before);
    return {
      ok: true,
      result: { events: ledger.slice(Math.max(0, end - limit), end), has_more: end > limit },
    };
  });
  void state.loadGroup(group.group_id);
  await vi.advanceTimersByTimeAsync(0);
  expect(rows()[0].id).toBe(ledger[180].id);
  for (let i = 0; i < 3; i++) await state.loadMoreHistory(group.group_id);
  expect(older.mock.calls[0][1]).toBe(ledger[120].id);
  expect(rows()).toHaveLength(240);
  expect(new Set(rows().map((x) => x.id)).size).toBe(240);
  expect(useGroupStore.getState().chatByGroup[group.group_id].hasMoreHistory).toBe(false);
});

it("advances past an entirely overlapping history page without marking the end", async () => {
  const state = useGroupStore.getState();
  const current = [event(12), event(13)];
  state.setEvents(current, group.group_id);
  state.setHasMoreHistory(true, group.group_id);
  older
    .mockReset()
    .mockResolvedValueOnce({ ok: true, result: { events: [current[1]], has_more: true } })
    .mockResolvedValueOnce({ ok: true, result: { events: [event(11)], has_more: false } });
  await state.loadMoreHistory(group.group_id);
  expect(older.mock.calls.map((call) => call[1])).toEqual(["e12", "e13"]);
  expect(rows().map((e) => e.id)).toEqual(["e11", "e12", "e13"]);
});

it("uses the host admission marker even before the Group document arrives", () => {
  useGroupStore.setState({ groupDoc: { group_id: group.group_id } });
  const history = createSharedHistoryBatch(group.group_id);
  const old = { ...event(777), _shared_history: true };
  expect(history.consume(old, false)).toBe(true);
  expect(history.consume(event(1100), false)).toBe(false);
  expect(rows().map((row) => row.id)).toEqual(["e777", "e1001"]);
  expect(history.consume({ ...old, group_id: "other" }, false)).toBe(false);
  expect(history.consume({ ...old, kind: "actor.add" }, false)).toBe(false);
});

it("keeps existing statuses, a live answer and manual reads when batches overlap", () => {
  const item = { ...event(101), _read_status: { reader: true } };
  const state = useGroupStore.getState();
  state.setEvents([item, event(1001, "me")], group.group_id);
  const history = createSharedHistoryBatch(group.group_id);
  for (let i = 101; i <= 900; i++) history.consume(event(i), false);
  history.flush();
  expect(rows()).toHaveLength(801);
  expect(rows()[0]).toBe(item);
  expect(rows().at(-1)?.id).toBe("e1001");
  expect(new Set(rows().map((row) => row.id)).size).toBe(801);
});

it("recovers the ledger boundary after trimming a mixed shared view", async () => {
  const ledger = Array.from({ length: 850 }, (_, i) => event(i + 1));
  const state = useGroupStore.getState();
  state.setEvents(ledger, group.group_id);
  useGroupStore.setState((s) => ({
    chatByGroup: {
      [group.group_id]: {
        ...s.chatByGroup[group.group_id],
        hasLoadedTail: true,
        historyBefore: ledger[0].id,
      },
    },
  }));
  state.trimLiveHistory(group.group_id);
  expect(rows()).toHaveLength(800);
  older.mockReset().mockImplementation(async (_gid, before, limit) => {
    const end = before ? ledger.findIndex((e) => e.id === before) : ledger.length;
    return {
      ok: true,
      result: { events: ledger.slice(Math.max(0, end - limit), end), has_more: end > limit },
    };
  });
  await state.loadMoreHistory(group.group_id);
  expect(older).toHaveBeenCalledTimes(5);
  expect(rows().map((e) => e.id)).toEqual(ledger.map((e) => e.id));
  expect(useGroupStore.getState().chatByGroup[group.group_id].hasMoreHistory).toBe(false);
});

it("stops a repeated cursor without losing retry or resetting the visible page", async () => {
  const state = useGroupStore.getState();
  state.setHasMoreHistory(true, group.group_id);
  older.mockReset().mockResolvedValue({ ok: true, result: { events: rows(), has_more: true } });
  await state.loadMoreHistory(group.group_id);
  expect(older).toHaveBeenCalledTimes(1);
  const bucket = useGroupStore.getState().chatByGroup[group.group_id];
  expect(bucket.isLoadingHistory).toBe(false);
  expect(bucket.hasMoreHistory).toBe(true);
  expect(rows().map((e) => e.id)).toEqual(["e1001"]);
});
