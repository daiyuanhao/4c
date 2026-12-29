import type { ChatMessageData, GroupDoc, LedgerEvent } from "../types";

export function mergeOlderLedgerEvents(
  current: LedgerEvent[],
  older: LedgerEvent[],
  before?: string,
): { events: LedgerEvent[]; added: number } {
  const existingIds = new Set(
    current.map((event) => String(event.id || "").trim()).filter(Boolean),
  );
  const uniqueOlder = older.filter((event) => {
    const eventId = String(event.id || "").trim();
    if (!eventId || existingIds.has(eventId)) return false;
    existingIds.add(eventId);
    return true;
  });
  // An expired cursor can leave a gap inside a preserved reading window.
  const index = before
    ? Math.max(
        0,
        current.findIndex((event) => event.id === before),
      )
    : 0;
  return {
    events: [...current.slice(0, index), ...uniqueOlder, ...current.slice(index)],
    added: uniqueOlder.length,
  };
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
