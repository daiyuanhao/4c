import { useGroupStore } from "../../stores/useGroupStore";
import type { LedgerEvent } from "../../types";
import { isSharedHistory } from "../../stores/groupHistoryMerge";
import { projectCrossGroupReceipts } from "../../utils/mergeLedgerEvents";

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
    const existing = bucket?.events ?? [];
    // Do not rehydrate, reparse timestamps and sort the entire conversation
    // for each old page. Preserve status already seen via HTTP and leave
    // local/live messages at the end. The chat view sorts for display.
    for (const row of existing) {
      if (row.id) pending.delete(row.id);
    }
    const incoming = Array.from(pending.values());
    pending.clear();
    if (!incoming.length || (!bucket && store.selectedGroupId !== groupId)) return;
    let at = existing.length;
    while (at && !isSharedHistory(store.groupDoc, existing[at - 1])) at--;
    const merged = existing.slice();
    merged.splice(at, 0, ...incoming);
    store.setEvents(projectCrossGroupReceipts(merged), groupId, incoming);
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
