import type { ChatMessageData, GroupDoc, LedgerEvent } from "../types";

export function mergeOlderLedgerEvents(
  current: LedgerEvent[],
  older: LedgerEvent[],
  before?: string,
): { events: LedgerEvent[]; added: number } {
  // An overlapping row fixes the position of the missing rows immediately
  // before it. Reuse the local row (including live receipts) at every overlap.
  const positions = new Map<string, number>();
  current.forEach((row, index) => {
    if (row.id) positions.set(row.id, index);
  });
  const pending = new Map<number, LedgerEvent[]>();
  const seen = new Set<string>();
  let at = positions.get(before ?? "") ?? 0;
  let added = 0;
  for (let i = older.length - 1; i >= 0; i--) {
    const row = older[i];
    const id = row.id?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const index = positions.get(id);
    if (index !== undefined) {
      at = index;
      continue;
    }
    const run = pending.get(at) ?? [];
    run.push(row);
    pending.set(at, run);
    added++;
  }
  if (!added) return { events: current, added };
  const events: LedgerEvent[] = [];
  for (let i = 0; i <= current.length; i++) {
    const run = pending.get(i);
    if (run) events.push(...run.reverse());
    if (i < current.length) events.push(current[i]);
  }
  return { events, added };
}

// Mirror shared_group::import::authored_after. Backfill arrives on the live
// ledger stream, but must not count as new Mail, a prompt, or a live reply.
export function isSharedHistory(group: GroupDoc | null, event: LedgerEvent): boolean {
  if (event._shared_history === true && event.kind === "chat.message" && event.id) return true;
  const shared = group?.shared_group;
  if (
    !group ||
    !shared?.joined_ms ||
    group.group_id !== event.group_id ||
    event.kind !== "chat.message" ||
    !event.id
  )
    return false;
  const sg = (event.data as ChatMessageData | undefined)?.sg;
  if (
    !sg?.author ||
    sg.author === shared.handle ||
    (sg.wire_group ?? event.group_id) !== (shared.wire_group ?? group.group_id)
  )
    return false;
  const clock = /^(\d+)-\d+$/.exec(sg.hlc ?? "");
  return !!clock && Number(clock[1]) < shared.joined_ms;
}

/** Only server-ordered pages can provide a pagination cursor. */
export function firstChatId(events: readonly LedgerEvent[]): string | undefined {
  return events.find((event) => event.kind === "chat.message" && event.id)?.id;
}

/** Only the start of the server page proves overlap. A newer live row at
 * the end can arrive even if everything between it and the old window is missing. */
export function tailHistoryBoundary(
  bucket: { events: LedgerEvent[]; historyBefore?: string; isLoadingHistory?: boolean } | undefined,
  page: readonly LedgerEvent[],
  hasMore: boolean,
) {
  const first = firstChatId(page);
  if (
    hasMore &&
    first &&
    bucket &&
    (bucket.historyBefore !== undefined || bucket.isLoadingHistory) &&
    bucket.events.some((row) => row.id === first)
  )
    return null;
  return { hasMoreHistory: hasMore, historyBefore: first };
}
