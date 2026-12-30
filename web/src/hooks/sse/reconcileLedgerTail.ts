import { takeOpeningTail } from "../../stores/groupWarmupRead";
import * as api from "../../services/api";
import { MAX_UI_EVENTS } from "../../stores/groupStoreCore";
import { firstChatId, tailHistoryBoundary } from "../../stores/groupHistoryMerge";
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
// Older daemons cap this at 200. Always follow has_more and their actual last ID.
const RECONNECT_FORWARD_PAGE_LIMIT = 1000;

type LedgerCatchup = {
  cursor: string;
  events: LedgerEvent[];
  hasMoreHistory: boolean | null;
  openingPage?: boolean;
};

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
  boundary: LedgerEvent | undefined,
  signal?: AbortSignal,
): Promise<LedgerCatchup | null> {
  const tail = await api.fetchLedgerTail(groupId, RECONNECT_LEDGER_TAIL_LIMIT, {
    includeStatuses: false,
    cache: "no-store",
    signal,
  });
  if (!tail.ok) return null;
  const events = tail.result.events || [];
  const lastChat = lastEventId(events);
  // A separately observed chat ID is not evidence that we loaded its body.
  // A non-chat boundary is safe because we took it before reading this page.
  if (!lastChat && boundary?.kind === "chat.message") return null;
  return {
    cursor: boundary?.kind === "chat.message" ? lastChat : boundary?.id || lastChat,
    events,
    hasMoreHistory: !!tail.result.has_more,
  };
}

async function loadCatchup(
  groupId: string,
  afterEventId: string,
  current: () => boolean,
  signal?: AbortSignal,
): Promise<LedgerCatchup | null> {
  const boundary = await api.fetchLedgerBoundary(groupId, signal);
  if (!current()) return null;
  const end = boundary.ok ? boundary.result.events?.at(-1) : undefined;
  if (!afterEventId) {
    // Only reuse a full chat page that demonstrably reaches the independently
    // observed stream boundary. A non-chat boundary cannot prove this.
    const page = await takeOpeningTail(groupId, end?.kind === "chat.message" ? (end.id ?? "") : "");
    if (!current()) return null;
    if (page)
      return {
        cursor: lastEventId(page.result.events),
        events: page.result.events,
        hasMoreHistory: page.result.has_more,
        openingPage: true,
      };
    return loadTailSnapshot(groupId, end, signal);
  }
  if (!boundary.ok) return null;
  const boundaryId = lastEventId(boundary.result.events || []);
  if (!boundaryId || boundaryId === afterEventId) {
    return { cursor: boundaryId || afterEventId, events: [], hasMoreHistory: null };
  }

  // Both cursors are exclusive in ledger_search. Bound every page to
  // the same snapshot even when its last event is not a chat message.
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
      if (response.error.code === "event_not_found") return loadTailSnapshot(groupId, end, signal);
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
    if (!nextCursor || nextCursor === cursor) return loadTailSnapshot(groupId, end, signal);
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
  const initial = useGroupStore.getState().chatByGroup[groupId];
  const catchup = await loadCatchup(groupId, anchor, current, signal);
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
  // loadGroup may have already rendered this exact page. Still reconcile
  // outbox, unread and receipt state, but don't replace the list a second time.
  const rendered =
    catchup.openingPage &&
    bucket?.hasLoadedTail &&
    !bucket.senderHistory &&
    currentEvents.length === reconciledEvents.length &&
    currentEvents.every((event, index) => event.id && event.id === reconciledEvents[index].id);
  const merged = rendered
    ? currentEvents
    : anchor && catchup.hasMoreHistory === null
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
  if (!rendered) store.setEvents(nextEvents, groupId, reconciledEvents);
  if (clipped) {
    store.setHasMoreHistory(true, groupId, "");
  } else if (!rendered && catchup.hasMoreHistory !== null) {
    // An expired cursor invalidates the old "no more" verdict. In-flight
    // live deliveries must not manufacture overlap with a manual reading window.
    const joinsOldEnd =
      initial?.hasMoreHistory && lastEventId(initial.events) === firstChatId(catchup.events);
    const previous = anchor && !joinsOldEnd ? undefined : initial;
    const boundary = tailHistoryBoundary(previous, catchup.events, catchup.hasMoreHistory);
    if (boundary) store.setHasMoreHistory(boundary.hasMoreHistory, groupId, boundary.historyBefore);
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

  const received = rendered ? [] : clipped ? nextEvents : reconciledEvents;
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
