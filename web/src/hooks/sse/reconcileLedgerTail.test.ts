import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as api from "../../services/api";
import type { LedgerEvent } from "../../types";
import type { GroupChatBucket } from "../../stores/groupStoreCore";
import { offerOpeningTail } from "../../stores/groupWarmupRead";
import { reconcileLedgerTail } from "./reconcileLedgerTail";

const testState = vi.hoisted(() => ({
  chatByGroup: {} as Record<
    string,
    Pick<GroupChatBucket, "events"> &
      Partial<Pick<GroupChatBucket, "senderHistory" | "chatWindow" | "hasLoadedTail">>
  >,
  setEvents: vi.fn(),
  setHasMoreHistory: vi.fn(),
  promoteStreamingEventsByPrefix: vi.fn(),
  mergeEventStatuses: vi.fn(),
}));

vi.mock("../../services/api", () => ({
  fetchLedgerBoundary: vi.fn(),
  fetchLedgerStatuses: vi.fn(),
  fetchLedgerTail: vi.fn(),
  searchChatMessages: vi.fn(),
}));

vi.mock("../../stores", () => ({ useGroupStore: { getState: () => testState } }));

vi.mock("../../utils/chatOutboxReconciliation", () => ({
  reconcileCanonicalOutboxEvent: (event: LedgerEvent) => ({ event, clientId: "" }),
  completeCanonicalOutboxReconciliation: vi.fn(),
}));

function event(id: string, kind = "chat.message"): LedgerEvent {
  return {
    v: 1,
    id,
    ts: "2026-08-26T00:00:00Z",
    kind,
    group_id: "g-test",
    scope_key: "",
    by: "user",
    data: { text: id },
  } as LedgerEvent;
}

describe("reconcileLedgerTail", () => {
  const fetchBoundary = vi.mocked(api.fetchLedgerBoundary);
  const fetchStatuses = vi.mocked(api.fetchLedgerStatuses);
  const fetchTail = vi.mocked(api.fetchLedgerTail);
  const searchMessages = vi.mocked(api.searchChatMessages);

  beforeEach(() => {
    vi.clearAllMocks();
    testState.chatByGroup = { "g-test": { events: [event("anchor")] } };
    testState.setEvents.mockImplementation((events: LedgerEvent[], groupId: string) => {
      testState.chatByGroup[groupId] = { ...testState.chatByGroup[groupId], events };
    });
    fetchStatuses.mockResolvedValue({ ok: true, result: { statuses: {} } });
  });

  it("shares only a current initial page ending exactly at the stream boundary", async () => {
    const page = {
      ok: true as const,
      result: { events: [event("first"), event("second")], has_more: false, count: 2 },
    };
    const offer = () =>
      offerOpeningTail("g-test", Promise.resolve(page), new AbortController().signal);
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("second")], has_more: true, count: 1 },
    });
    fetchTail.mockResolvedValue(page);
    offer();
    expect(await reconcileLedgerTail("g-test", () => true)).toBe("second");
    expect(fetchTail).not.toHaveBeenCalled();
    expect(testState.chatByGroup["g-test"].events.some((e) => e.id === "first")).toBe(true);
    await reconcileLedgerTail("g-test", () => true);
    expect(fetchTail).toHaveBeenCalledTimes(1);
    for (const boundary of [event("new"), event("second", "actor.activity")]) {
      offer();
      fetchBoundary.mockResolvedValueOnce({
        ok: true,
        result: { events: [boundary], has_more: true, count: 1 },
      });
      await reconcileLedgerTail("g-test", () => true);
    }
    expect(fetchTail).toHaveBeenCalledTimes(3);
  });

  it("does not publish the opening rows twice and still refreshes receipts", async () => {
    const events = [event("first"), event("last")];
    const page = { ok: true as const, result: { events, count: 2, has_more: false } };
    testState.chatByGroup["g-test"] = { events, hasLoadedTail: true };
    offerOpeningTail("g-test", Promise.resolve(page), new AbortController().signal);
    fetchBoundary.mockResolvedValueOnce(page);
    const reconciled = vi.fn();
    expect(await reconcileLedgerTail("g-test", () => true, "", reconciled)).toBe("last");
    expect(testState.setEvents).not.toHaveBeenCalled();
    expect(testState.setHasMoreHistory).not.toHaveBeenCalled();
    expect(reconciled).toHaveBeenCalledWith(events, []);
    expect(fetchStatuses).toHaveBeenCalledWith("g-test", ["first", "last"]);
  });

  it("keeps catch-up independent when the initial page stalls", async () => {
    vi.useFakeTimers();
    try {
      const tail = {
        ok: true as const,
        result: { events: [event("last")], has_more: false, count: 1 },
      };
      fetchBoundary.mockResolvedValueOnce(tail);
      fetchTail.mockResolvedValueOnce(tail);
      offerOpeningTail("g-test", new Promise(() => {}), new AbortController().signal);
      const result = reconcileLedgerTail("g-test", () => true);
      await vi.advanceTimersByTimeAsync(160);
      expect(await result).toBe("last");
      expect(fetchTail).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to a fresh bounded snapshot when the saved cursor no longer exists", async () => {
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("latest-fact", "actor.activity")], has_more: true, count: 1 },
    });
    searchMessages.mockResolvedValue({
      ok: false,
      error: { code: "event_not_found", message: "cursor expired" },
    });
    fetchTail.mockResolvedValue({
      ok: true,
      result: { events: [event("tail-1"), event("tail-2")], has_more: true, count: 2 },
    });

    const reconciled = vi.fn();
    const cursor = await reconcileLedgerTail("g-test", () => true, "expired", reconciled);

    expect(cursor).toBe("latest-fact");
    expect(testState.setHasMoreHistory).toHaveBeenCalledWith(true, "g-test", "tail-1");
    expect(testState.chatByGroup["g-test"].events.map((item) => item.id)).toContain("tail-2");
    expect(reconciled.mock.calls[0][1]).toEqual([]);
  });

  it("refreshes receipts for sender-only rows as well as the raw reconnect tail", async () => {
    testState.chatByGroup["g-test"].senderHistory = {
      key: "filter",
      senders: ["user"],
      events: [event("private-old"), event("anchor")],
      messageRevision: 0,
      receiptRevision: 0,
    };
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("anchor")], has_more: true, count: 1 },
    });
    await reconcileLedgerTail("g-test", () => true, "anchor");
    expect(fetchStatuses).toHaveBeenCalledWith("g-test", ["anchor", "private-old"]);
  });

  it("stops at the observed end even if writers keep appending", async () => {
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("end")], count: 1, has_more: true },
    });
    searchMessages
      .mockResolvedValueOnce({
        ok: true,
        result: { events: [event("end")], count: 1, has_more: true },
      })
      .mockResolvedValue({
        ok: true,
        result: { events: [event("later")], count: 1, has_more: false },
      });
    expect(await reconcileLedgerTail("g-test", () => true, "anchor")).toBe("end");
    expect(searchMessages).toHaveBeenCalledTimes(1);
  });

  it.each(["chat.message", "group.started"])(
    "uses a fixed exclusive boundary for %s",
    async (kind) => {
      fetchBoundary.mockResolvedValue({
        ok: true,
        result: { events: [event("end", kind)], count: 1, has_more: true },
      });
      searchMessages
        .mockResolvedValueOnce({
          ok: true,
          result: { events: [event("middle")], count: 1, has_more: true },
        })
        .mockResolvedValueOnce({
          ok: true,
          result: { events: [event("last")], count: 1, has_more: false },
        });
      await reconcileLedgerTail("g-test", () => true, "anchor");
      expect(searchMessages.mock.calls.map((call) => [call[2]?.after, call[2]?.before])).toEqual([
        ["anchor", "end"],
        ["middle", "end"],
      ]);
      expect(testState.chatByGroup["g-test"].events.map((row) => row.id)).toEqual([
        "anchor",
        "middle",
        "last",
        ...(kind === "chat.message" ? ["end"] : []),
      ]);
    },
  );

  it.each([200, 1000])(
    "fills a 2000-message gap on hosts serving %i events per page",
    async (hostLimit) => {
      const rows = Array.from({ length: 2000 }, (_, i) => event(String(i + 1)));
      fetchBoundary.mockResolvedValue({
        ok: true,
        result: { events: rows.slice(-1), count: 1, has_more: true },
      });
      searchMessages.mockImplementation(async (_gid, _text, opts) => {
        const start = opts?.after === "anchor" ? 0 : Number(opts?.after);
        const end = Math.min(start + Math.min(opts?.limit ?? 0, hostLimit), 1999);
        const events = rows.slice(start, end);
        return { ok: true, result: { events, count: events.length, has_more: end < 1999 } };
      });
      const settled = vi.fn();
      expect(await reconcileLedgerTail("g-test", () => true, "anchor", settled)).toBe("2000");
      expect(searchMessages).toHaveBeenCalledTimes(2000 / hostLimit);
      expect(settled).toHaveBeenCalledTimes(1);
      expect(settled.mock.calls[0][1].map((row: LedgerEvent) => row.id)).toEqual(
        rows.map((row) => row.id),
      );
    },
  );

  it("bounds receipt reads when the ledger has not moved", async () => {
    testState.chatByGroup["g-test"].events = Array.from({ length: 10001 }, (_, i) =>
      event(String(i)),
    );
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("10000")], count: 1, has_more: true },
    });
    await reconcileLedgerTail("g-test", () => true, "10000");
    expect(fetchStatuses).toHaveBeenCalledTimes(1);
    expect(fetchStatuses.mock.calls[0][1]).toContain("10000");
    expect(testState.setEvents).not.toHaveBeenCalled();
  });
});
