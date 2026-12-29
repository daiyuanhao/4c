import * as api from "../../services/api";
import { MAX_UI_EVENTS } from "../../stores/groupStoreCore";
import { firstChatId } from "../../stores/groupHistoryMerge";
import { useGroupStore } from "../../stores";
import type { LedgerEvent } from "../../types";
import {
  completeCanonicalOutboxReconciliation,
  reconcileCanonicalOutboxEvent,
} from "../../utils/chatOutboxReconciliation";
import {
  mergeEventWithExistingStatus,
  mergeLedgerEvents,
  projectCrossGroupReceipts,
} from "../../utils/mergeLedgerEvents";

const RECONNECT_LEDGER_TAIL_LIMIT = 60;
const RECONNECT_FORWARD_PAGE_LIMIT = 200;

type LedgerCatchup = { cursor: string; events: LedgerEvent[]; hasMoreHistory: boolean | null };

function lastEventId(events: readonly { id?: unknown }[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const eventId = String(events[index]?.id || "").trim();
    if (eventId) return eventId;
  }
  return "";
}

function mergeForwardLedgerEvents(
  existing: LedgerEvent[],
  incoming: LedgerEvent[],
  anchor: string,
): LedgerEvent[] {
  if (incoming.length === 0) return existing;
  const existingById = new Map(
    existing
      .map((event) => [String(event.id || "").trim(), event] as const)
      .filter(([eventId]) => eventId),
  );
  const hydratedIncoming = incoming.map((event) => {
    const current = existingById.get(String(event.id || "").trim());
    return mergeEventWithExistingStatus(event, current);
  });
  const incomingIds = new Set(
    hydratedIncoming.map((event) => String(event.id || "").trim()).filter(Boolean),
  );
  const anchorIndex = existing.findIndex((event) => String(event.id || "").trim() === anchor);
  const prefix = anchorIndex >= 0 ? existing.slice(0, anchorIndex + 1) : existing;
  const suffix = anchorIndex >= 0 ? existing.slice(anchorIndex + 1) : [];
  const combined = [
    ...prefix.filter((event) => !incomingIds.has(String(event.id || "").trim())),
    ...hydratedIncoming,
    ...suffix.filter((event) => !incomingIds.has(String(event.id || "").trim())),
  ];
  return projectCrossGroupReceipts(combined);
}

async function loadTailSnapshot(
  groupId: string,
  signal?: AbortSignal,
): Promise<LedgerCatchup | null> {
  const [tail, boundary] = await Promise.all([
    api.fetchLedgerTail(groupId, RECONNECT_LEDGER_TAIL_LIMIT, {
      includeStatuses: false,
      cache: "no-store",
      signal,
    }),
    api.fetchLedgerBoundary(groupId, signal),
  ]);
  if (!tail.ok) return null;
  const boundaryEvents = boundary.ok ? boundary.result.events || [] : [];
  return {
    cursor: lastEventId(boundaryEvents) || lastEventId(tail.result.events || []),
    events: tail.result.events || [],
    hasMoreHistory: !!tail.result.has_more,
  };
}

async function loadForwardCatchup(
  groupId: string,
  afterEventId: string,
  current: () => boolean,
  signal?: AbortSignal,
): Promise<LedgerCatchup | null> {
  const boundary = await api.fetchLedgerBoundary(groupId, signal);
  if (!current() || !boundary.ok) return null;
  const boundaryId = lastEventId(boundary.result.events || []);
  if (!boundaryId || boundaryId === afterEventId) {
    return { cursor: boundaryId || afterEventId, events: [], hasMoreHistory: null };
  }

  // Both cursors are exclusive in ledger_search. Bound every page to
  // the same snapshot even when its last event is not a chat message.
  const end = boundary.result.events.at(-1);
  let cursor = afterEventId;
  const events: LedgerCatchup["events"] = [];
  for (;;) {
    const response = await api.searchChatMessages(
      groupId,
      "",
      {
        after: cursor,
        before: boundaryId,
        limit: RECONNECT_FORWARD_PAGE_LIMIT,
        includeStatuses: false,
      },
      { signal },
    );
    if (!current()) return null;
    if (!response.ok) {
      if (response.error.code === "event_not_found") return loadTailSnapshot(groupId, signal);
      return null;
    }
    const page = response.result.events || [];
    const endIndex = page.findIndex((event) => event.id === boundaryId);
    if (endIndex >= 0) {
      // Older hosts may return the boundary along with the forward page.
      events.push(...page.slice(0, endIndex + 1));
      break;
    }
    events.push(...page);
    if (!response.result.has_more) {
      if (end?.kind === "chat.message") events.push(end);
      break;
    }
    const nextCursor = lastEventId(page);
    if (!nextCursor || nextCursor === cursor) return loadTailSnapshot(groupId, signal);
    cursor = nextCursor;
  }
  return { cursor: lastEventId(events) || boundaryId, events, hasMoreHistory: null };
}

export async function reconcileLedgerTail(
  groupId: string,
  isCurrentGroup: () => boolean,
  afterEventId = "",
  onReconciled?: (events: readonly LedgerEvent[], newForwardEvents: readonly LedgerEvent[]) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  const current = () => !signal?.aborted && isCurrentGroup();
  const anchor = String(afterEventId || "").trim();
  if (!current()) return null;
  const catchup = anchor
    ? await loadForwardCatchup(groupId, anchor, current, signal)
    : await loadTailSnapshot(groupId, signal);
  if (!catchup || !current()) return null;

  const store = useGroupStore.getState();
  const bucket = store.chatByGroup[groupId];
  const currentEvents = bucket?.events ?? [];
  // Old pages already carry statuses. Keep the recent tail and sender view
  // fresh without re-reading every cached row on each reconnect.
  const recent = [
    ...currentEvents.slice(-RECONNECT_LEDGER_TAIL_LIMIT),
    ...(bucket?.senderHistory?.events.slice(-RECONNECT_LEDGER_TAIL_LIMIT) ?? []),
  ];
  if (anchor && catchup.hasMoreHistory === null && !catchup.events.length) {
    onReconciled?.([], []);
    await refreshReceipts(groupId, recent, current, signal);
    return catchup.cursor;
  }
  const reconciliations = catchup.events.map((event) =>
    reconcileCanonicalOutboxEvent(event, groupId),
  );
  const reconciledEvents = reconciliations.map((item) => item.event);
  if (onReconciled) {
    // A cache read does not mean a message was counted. The caller compares
    // forward events with the bounded set of events actually processed.
    const existingIds = new Set<string>();
    const newForwardEvents: LedgerEvent[] = [];
    if (anchor && catchup.hasMoreHistory === null) {
      for (const event of reconciledEvents) {
        const id = String(event.id || "").trim();
        if (!id || existingIds.has(id)) continue;
        existingIds.add(id);
        newForwardEvents.push(event);
      }
    }
    onReconciled(reconciledEvents, newForwardEvents);
  }
  const merged =
    anchor && catchup.hasMoreHistory === null
      ? mergeForwardLedgerEvents(currentEvents, reconciledEvents, anchor)
      : mergeLedgerEvents(currentEvents, reconciledEvents, Number.MAX_SAFE_INTEGER);

  // Only bound a cold bootstrap here. For an open conversation the actual
  // viewport decides when trimLiveHistory can release rows without moving the reader.
  const cold =
    !bucket?.hasLoadedTail &&
    !bucket?.isLoadingHistory &&
    !bucket?.chatWindow &&
    !bucket?.chatWindowPending &&
    !bucket?.hasMoreHistory &&
    currentEvents.length < MAX_UI_EVENTS;
  const clipped = cold && merged.length > MAX_UI_EVENTS;
  const nextEvents = clipped ? merged.slice(-MAX_UI_EVENTS) : merged;
  store.setEvents(nextEvents, groupId, reconciledEvents);
  if (clipped) {
    store.setHasMoreHistory(true, groupId, "");
  } else if (catchup.hasMoreHistory !== null) {
    // A live row at the end of a snapshot says nothing about a gap before
    // its first row. Continue paging from the server's first chat ID.
    const first = firstChatId(catchup.events);
    const connected =
      first && bucket?.hasMoreHistory && currentEvents.some((event) => event.id === first);
    if (!connected || (!bucket?.isLoadingHistory && bucket?.historyBefore === undefined)) {
      store.setHasMoreHistory(catchup.hasMoreHistory, groupId, first);
    }
  }
  for (const reconciliation of reconciliations) {
    const canonicalEventId = String(reconciliation.event.id || "").trim();
    if (reconciliation.clientId && canonicalEventId) {
      store.promoteStreamingEventsByPrefix(
        `local:${reconciliation.clientId}:`,
        canonicalEventId,
        groupId,
      );
    }
    completeCanonicalOutboxReconciliation(groupId, reconciliation);
  }

  const received = clipped ? nextEvents : reconciledEvents;
  await refreshReceipts(groupId, [...recent, ...received], current, signal);
  return catchup.cursor;
}

async function refreshReceipts(
  groupId: string,
  events: LedgerEvent[],
  current: () => boolean,
  signal?: AbortSignal,
) {
  const store = useGroupStore.getState();
  const eventIds = events
    .filter((event) => event.kind === "chat.message")
    .map((event) => String(event.id || "").trim())
    .filter(Boolean);

  const uniqueIds = [...new Set(eventIds)];
  for (let start = 0; start < uniqueIds.length && current(); start += 1000) {
    const ids = uniqueIds.slice(start, start + 1000);
    const statuses = signal
      ? await api.fetchLedgerStatuses(groupId, ids, { signal })
      : await api.fetchLedgerStatuses(groupId, ids);
    if (statuses.ok && current()) {
      store.mergeEventStatuses(statuses.result.statuses || {}, groupId);
    }
  }
}
