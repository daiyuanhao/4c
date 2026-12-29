// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useGroupStore } from "../../stores/useGroupStore";
import type { GroupDoc, LedgerEvent } from "../../types";
import { isSharedHistory } from "../../stores/groupHistoryMerge";
import { reconcileLedgerTail } from "./reconcileLedgerTail";
import { createSharedHistoryBatch } from "./sharedHistory";

const { show, tail, search, older, boundary, statuses } = vi.hoisted(() => ({
  show: vi.fn(),
  tail: vi.fn(),
  search: vi.fn(),
  older: vi.fn(),
  boundary: vi.fn(),
  statuses: vi.fn().mockResolvedValue({ ok: true, result: { statuses: {} } }),
}));
vi.mock("../../services/api", async (importOriginal) => {
  const unavailable = async () => ({ ok: false, error: { code: "unavailable", message: "" } });
  return {
    ...(await importOriginal<typeof import("../../services/api")>()),
    fetchGroup: show,
    fetchLedgerTail: tail,
    fetchLedgerBoundary: boundary,
    searchChatMessages: search,
    fetchOlderMessages: older,
    fetchActors: unavailable,
    fetchSettings: unavailable,
    fetchPresentation: unavailable,
    fetchContext: unavailable,
    fetchLedgerStatuses: statuses,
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

it("does not cut a hole between an in-flight older page and a reconnect", async () => {
  const state = useGroupStore.getState();
  const gid = group.group_id;
  const page = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => event(start + i));
  state.setEvents(page(101, 800), gid);
  state.setHasMoreHistory(true, gid, "e101");
  let finish!: () => void;
  older
    .mockReset()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, result: { events: page(51, 50), has_more: true } });
        }),
    )
    .mockResolvedValueOnce({ ok: true, result: { events: page(1, 50), has_more: false } });
  const loading = state.loadMoreHistory(gid);
  boundary.mockResolvedValueOnce({ ok: true, result: { events: [event(1000)] } });
  search.mockResolvedValueOnce({ ok: true, result: { events: page(901, 100), has_more: false } });
  await reconcileLedgerTail(gid, () => true, "e900");
  finish();
  await loading;
  await state.loadMoreHistory(gid);
  expect(rows().length).toBe(1000);
  expect(rows().map((x) => x.id)).toEqual(page(1, 1000).map((x) => x.id));
  expect(useGroupStore.getState().chatByGroup[gid].hasMoreHistory).toBe(false);
});

it("keeps a manual reading window and its earlier cursor when replay falls back to a tail", async () => {
  const state = useGroupStore.getState();
  const gid = group.group_id;
  state.setEvents(
    Array.from({ length: 1400 }, (_, i) => event(i + 1)),
    gid,
  );
  state.setHasMoreHistory(true, gid, "e1");
  boundary.mockResolvedValue({ ok: true, result: { events: [event(1401)] } });
  search.mockResolvedValueOnce({ ok: false, error: { code: "event_not_found" } });
  tail.mockResolvedValueOnce({
    ok: true,
    result: { events: [event(1400), event(1401)], has_more: true },
  });
  await reconcileLedgerTail(gid, () => true, "expired");
  expect(rows()).toHaveLength(1401);
  expect(rows()[199]?.id).toBe("e200");
  expect(useGroupStore.getState().chatByGroup[gid].historyBefore).toBe("e1");
});

it("stops requesting history pages when the reader leaves during a catch-up", async () => {
  let current = true;
  boundary.mockResolvedValueOnce({ ok: true, result: { events: [event(10000)] } });
  search.mockReset().mockImplementation(async () => {
    current = false;
    const page = search.mock.calls.length;
    return { ok: true, result: { events: [event(page * 200)], has_more: page < 50 } };
  });
  const before = rows();
  await reconcileLedgerTail(group.group_id, () => current, "anchor");
  expect(search).toHaveBeenCalledTimes(1);
  expect(rows()).toBe(before);
});

it("fills a gap before a snapshot even when a live row already overlaps its end", async () => {
  const state = useGroupStore.getState();
  const gid = group.group_id;
  const ledger = Array.from({ length: 1000 }, (_, i) => event(i + 1));
  state.setEvents([...ledger.slice(0, 100), event(1000)], gid);
  state.setHasMoreHistory(false, gid, "e1");
  boundary.mockResolvedValue({ ok: true, result: { events: [event(1000)] } });
  search.mockResolvedValueOnce({ ok: false, error: { code: "event_not_found" } });
  tail.mockResolvedValueOnce({ ok: true, result: { events: ledger.slice(-60), has_more: true } });
  older.mockImplementation(async (_gid, before, limit) => {
    const end = ledger.findIndex((e) => e.id === before);
    return {
      ok: true,
      result: { events: ledger.slice(Math.max(0, end - limit), end), has_more: end > limit },
    };
  });
  await reconcileLedgerTail(gid, () => true, "expired");
  expect(useGroupStore.getState().chatByGroup[gid].historyBefore).toBe("e941");
  for (let i = 0; i < 20 && useGroupStore.getState().chatByGroup[gid].hasMoreHistory; i++)
    await state.loadMoreHistory(gid);
  expect(rows().map((e) => e.id)).toEqual(ledger.map((e) => e.id));
});

it("hydrates only the requested tail when re-opening a cached group", async () => {
  const state = useGroupStore.getState();
  state.setEvents(
    Array.from({ length: 1000 }, (_, i) => event(i + 1)),
    group.group_id,
  );
  statuses.mockClear();
  show.mockResolvedValueOnce({ ok: true, result: { group } });
  tail.mockResolvedValueOnce({
    ok: true,
    result: { events: [event(1000), event(1001)], has_more: true },
  });
  search.mockReset().mockResolvedValueOnce({ ok: true, result: { events: [], has_more: false } });
  void state.loadGroup(group.group_id);
  await vi.runOnlyPendingTimersAsync();
  expect(statuses).toHaveBeenCalledExactlyOnceWith(group.group_id, ["e1000", "e1001"]);
  expect(rows()).toHaveLength(1001);
});

it("does not rewind a restored or actively paged window to the delayed tail", async () => {
  const state = useGroupStore.getState();
  const gid = group.group_id;
  const ledger = Array.from({ length: 1050 }, (_, i) => event(1001 + i));
  state.setEvents(ledger.slice(100), gid);
  state.setHasMoreHistory(true, gid, ledger[100].id);
  show.mockResolvedValueOnce({ ok: true, result: { group } });
  tail.mockResolvedValueOnce({ ok: true, result: { events: ledger.slice(-120), has_more: true } });
  search.mockReset().mockResolvedValueOnce({ ok: true, result: { events: [], has_more: false } });
  older.mockReset().mockImplementation(async (_gid, before, limit) => {
    const end = ledger.findIndex((e) => e.id === before);
    return {
      ok: true,
      result: { events: ledger.slice(Math.max(0, end - limit), end), has_more: end > limit },
    };
  });
  void state.loadGroup(gid);
  await state.loadMoreHistory(gid);
  await vi.runOnlyPendingTimersAsync();
  expect(useGroupStore.getState().chatByGroup[gid].historyBefore).toBe(ledger[50].id);
  await state.loadMoreHistory(gid);
  expect(older).toHaveBeenCalledTimes(2);
  expect(rows().map((e) => e.id)).toEqual(ledger.map((e) => e.id));
  expect(useGroupStore.getState().chatByGroup[gid].hasMoreHistory).toBe(false);
});

it("keeps a fully read window complete after a cached tail refresh", async () => {
  const state = useGroupStore.getState();
  const gid = group.group_id;
  const ledger = Array.from({ length: 300 }, (_, i) => event(i + 1));
  state.setEvents(ledger, gid);
  state.setHasMoreHistory(false, gid, ledger[0].id);
  show.mockResolvedValueOnce({ ok: true, result: { group } });
  tail.mockResolvedValueOnce({ ok: true, result: { events: ledger.slice(-120), has_more: true } });
  search.mockReset().mockResolvedValueOnce({ ok: true, result: { events: [], has_more: false } });
  void state.loadGroup(gid);
  await vi.runOnlyPendingTimersAsync();
  const bucket = useGroupStore.getState().chatByGroup[gid];
  expect(bucket.hasMoreHistory).toBe(false);
  expect(bucket.historyBefore).toBe(ledger[0].id);
});

it.each([
  [false, false],
  [true, false],
  [true, true],
])(
  "recovers a full overlapping live tail after expiry (already present: %s, older pages: %s)",
  async (early, hadMore) => {
    const state = useGroupStore.getState(),
      gid = group.group_id;
    const all = Array.from({ length: 1000 }, (_, i) => event(i + 1));
    state.setEvents(all.slice(0, 100), gid);
    state.setHasMoreHistory(hadMore, gid, "e1");
    boundary.mockReset().mockResolvedValue({ ok: true, result: { events: [event(1000)] } });
    search.mockReset().mockResolvedValue({ ok: false, error: { code: "event_not_found" } });
    tail
      .mockReset()
      .mockResolvedValue({ ok: true, result: { events: all.slice(-60), has_more: true } });
    older.mockReset().mockImplementation(async (_gid, before, limit) => {
      const end = all.findIndex((e) => e.id === before);
      return {
        ok: true,
        result: { events: all.slice(Math.max(0, end - limit), end), has_more: end > limit },
      };
    });
    const append = () => all.slice(-60).forEach((row) => state.appendEvent(row, gid));
    if (early) append();
    const reading = reconcileLedgerTail(gid, () => true, "expired");
    if (!early) append();
    await reading;
    const b = useGroupStore.getState().chatByGroup[gid];
    expect(b.hasMoreHistory).toBe(true);
    expect(b.historyBefore).toBe("e941");
    for (let i = 0; i < 20 && useGroupStore.getState().chatByGroup[gid].hasMoreHistory; i++)
      await state.loadMoreHistory(gid);
    expect(rows().map((e) => e.id)).toEqual(all.map((e) => e.id));
  },
);

it("does not advance past a message missing from the chat snapshot", async () => {
  const state = useGroupStore.getState(),
    gid = group.group_id;
  state.setEvents([], gid);
  boundary.mockReset().mockResolvedValue({ ok: true, result: { events: [event(101)] } });
  tail
    .mockReset()
    .mockResolvedValue({ ok: true, result: { events: [event(99), event(100)], has_more: true } });
  search.mockReset().mockResolvedValue({ ok: true, result: { events: [], has_more: false } });
  const cursor = await reconcileLedgerTail(gid, () => true);
  expect(cursor).toBe("e100");
  expect(await reconcileLedgerTail(gid, () => true, cursor!)).toBe("e101");
  expect(rows().map((e) => e.id)).toEqual(["e99", "e100", "e101"]);
});

it("inserts missing rows in ledger order after stepping over an overlapping page", async () => {
  const state = useGroupStore.getState(),
    gid = group.group_id;
  const all = Array.from({ length: 1000 }, (_, i) => event(i + 1));
  const kept = { ...all[820], _read_status: { reader: true } };
  state.setEvents([...all.slice(0, 100), kept, ...all.slice(821)], gid);
  state.setHasMoreHistory(true, gid, "e881");
  older.mockReset().mockImplementation(async (_g, before, limit) => {
    const end = all.findIndex((e) => e.id === before);
    return {
      ok: true,
      result: { events: all.slice(Math.max(0, end - limit), end), has_more: end > limit },
    };
  });
  await state.loadMoreHistory(gid);
  expect(older.mock.calls.map((args) => args[1])).toEqual(["e881", "e831"]);
  expect(rows().map((e) => e.id)).toEqual(
    [...all.slice(0, 100), ...all.slice(630)].map((e) => e.id),
  );
  expect(rows().find((e) => e.id === "e821")).toBe(kept);
});
