import { useGroupStore } from "../../stores/useGroupStore";
import type { LedgerEvent } from "../../types";
import { isSharedHistory } from "../../stores/groupHistoryMerge";
import { mergeLedgerEvents } from "../../utils/mergeLedgerEvents";

// Bound both the pending batch and the wait. A live message, receipt or
// disconnect flushes first so the ledger cursor never outruns a closed view.
export function createSharedHistoryBatch(groupId: string) {
  const pending = new Map<string, LedgerEvent>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (!pending.size) return;
    clearTimeout(timer);
    timer = undefined;
    const store = useGroupStore.getState();
    const bucket = store.chatByGroup[groupId];
    const incoming = Array.from(pending.values());
    pending.clear();
    if (!bucket && store.selectedGroupId !== groupId) return;
    const merged = mergeLedgerEvents(bucket?.events ?? [], incoming, Number.MAX_SAFE_INTEGER);
    store.setEvents(merged, groupId, incoming);
  }
  function consume(event: LedgerEvent, seen: boolean) {
    if (event.group_id !== groupId || !isSharedHistory(useGroupStore.getState().groupDoc, event)) {
      flush();
      return false;
    }
    if (!seen) {
      pending.set(event.id!, event);
      if (pending.size >= 64) flush();
      else timer ??= setTimeout(flush, 150);
    }
    return true;
  }
  return { consume, flush };
}
