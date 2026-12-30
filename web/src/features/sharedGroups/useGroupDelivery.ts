import { useCallback, useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import type { LedgerEvent } from "../../types";
import { readSharedStatus, type SharedGroupSummary } from "./sharedGroupApi";

type Progress = {
  groupId: string;
  wire: string;
  author: string;
  peers: { handle: string; name: string; seq: number }[];
  /** 共享文件夹里等人决定的事。 */
  waiting: number;
};

type DeliveryTarget = { seq: number; handles: Set<string> | null };

const useProgress = create<{ current: Progress | null }>(() => ({ current: null }));
const IDLE_DELAY = 5000;
// The sender wakes the sync loop immediately. Cover its next 3s round too.
const AFTER_SEND = [400, 1100, 1800];

function progressOf(group: SharedGroupSummary): Progress | null {
  const author = group.handle;
  if (!author || !group.shared || group.read_only || group.leaving || group.dissolved) return null;
  const members = group.members ?? [];
  if (!members.some((m) => m.handle === author && !m.removed)) return null;
  const peers = members
    .filter((m) => !m.removed && m.handle !== author)
    .map((member) => {
      const name = member.name.trim() || member.handle;
      const seq = member.received?.[author] ?? 0;
      return {
        handle: member.handle,
        name: name === member.handle ? name : `${name} · ${member.handle}`,
        seq: Number.isSafeInteger(seq) && seq > 0 ? seq : 0,
      };
    });
  return {
    groupId: group.group_id,
    wire: group.wire_group ?? group.group_id,
    author,
    peers,
    waiting: group.folder_waiting ?? -1,
  };
}

/** One status request for the active group, shared by every visible message. */
export function useGroupDeliveryTracker(groupId: string, wire: string, author: string) {
  const onSent = useRef<((event: LedgerEvent) => void) | null>(null);
  useEffect(() => {
    if (!groupId || !wire || !author) return;
    let stopped = false;
    let timer: number | undefined;
    let due = Infinity;
    let busy = false;
    // Before the first roster arrives, null represents a send to every device.
    let pending = new Map<string | null, number>();
    let attempt = 0;
    function keepUnconfirmed(current: Progress | null) {
      const all = pending.get(null) ?? 0;
      const remaining = new Map<string, number>();
      for (const peer of current?.peers ?? []) {
        const required = Math.max(all, pending.get(peer.handle) ?? 0);
        if (peer.seq < required) remaining.set(peer.handle, required);
      }
      pending = remaining;
    }
    function schedule() {
      if (stopped || busy || document.hidden) return;
      const delay = pending.size ? AFTER_SEND[attempt] : IDLE_DELAY;
      const next = Date.now() + delay;
      if (next >= due) return;
      window.clearTimeout(timer);
      due = next;
      timer = window.setTimeout(refresh, delay);
    }
    async function refresh() {
      if (stopped || busy) return;
      window.clearTimeout(timer);
      due = Infinity;
      if (document.hidden) return;
      busy = true;
      const checking = pending.size > 0;
      try {
        const result = await readSharedStatus(groupId);
        if (stopped) return;
        // A transport interruption doesn't undo verified receipts. An access
        // change or an invalid roster still clears them immediately.
        if (!result.ok && result.error.code === "NETWORK_ERROR" && !result.error.httpStatus) {
          pending.clear();
          return;
        }
        const group = result.ok && result.result.groups.find((entry) => entry.group_id === groupId);
        const next = group ? progressOf(group) : null;
        const current = next?.wire === wire && next.author === author ? next : null;
        // 同步繁忙时没有数字，沿用上一次的，提示不会闪。
        if (current && current.waiting < 0)
          current.waiting = useProgress.getState().current?.waiting ?? 0;
        if (JSON.stringify(current) !== JSON.stringify(useProgress.getState().current))
          useProgress.setState({ current });
        if (pending.size) keepUnconfirmed(current);
      } finally {
        busy = false;
        if (checking) {
          attempt += 1;
          if (attempt >= AFTER_SEND.length) pending.clear();
        }
        schedule();
      }
    }
    onSent.current = (event) => {
      const target = deliveryTarget(event, { groupId, wire, author });
      if (!target) return;
      const alreadyChecking = pending.size > 0;
      for (const handle of target.handles ?? [null]) {
        pending.set(handle, Math.max(target.seq, pending.get(handle) ?? 0));
      }
      const current = useProgress.getState().current;
      if (current) keepUnconfirmed(current);
      // Overlapping sends share the same timer and budget, even during a read.
      if (alreadyChecking || !pending.size) return;
      attempt = 0;
      schedule();
    };
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      stopped = true;
      onSent.current = null;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      useProgress.setState({ current: null });
    };
  }, [groupId, wire, author]);
  return useCallback((event: LedgerEvent) => onSent.current?.(event), []);
}

export function useFolderWaiting(groupId: string) {
  return useProgress((s) => (s.current?.groupId === groupId ? s.current.waiting : 0));
}

function deviceAudience(event: LedgerEvent) {
  const audience = (event.data as { to?: string[] } | undefined)?.to;
  const peopleOnly =
    Array.isArray(audience) &&
    audience.length > 0 &&
    audience.every((id) => typeof id === "string" && (id === "user" || id.startsWith("user:")));
  return peopleOnly
    ? new Set(audience.filter((id) => id !== "user").map((id) => id.slice("user:".length)))
    : null;
}

export function useOptimisticDeviceCount(event: LedgerEvent) {
  return useProgress(({ current }) => {
    if (!current || current.groupId !== event.group_id) return 0;
    const handles = deviceAudience(event);
    return handles
      ? current.peers.filter((member) => handles.has(member.handle)).length
      : current.peers.length;
  });
}

function deliveryTarget(
  event: LedgerEvent,
  current: Pick<Progress, "groupId" | "wire" | "author">,
): DeliveryTarget | null {
  if (event.kind !== "chat.message" || event.by !== "user" || event.group_id !== current.groupId)
    return null;
  const data = event.data as
    | { sg?: { author?: string; seq?: number; wire_group?: string }; _optimistic?: boolean }
    | undefined;
  const sg = data?.sg;
  const seq = sg?.seq ?? 0;
  if (
    data?._optimistic ||
    !sg ||
    sg.author !== current.author ||
    (sg.wire_group ?? event.group_id) !== current.wire ||
    !Number.isSafeInteger(seq) ||
    seq < 1
  )
    return null;
  return { seq, handles: deviceAudience(event) };
}

export function groupDelivery(event: LedgerEvent, current: Progress | null) {
  if (!current) return null;
  const target = deliveryTarget(event, current);
  if (!target) return null;
  const received: string[] = [],
    pending: string[] = [];
  for (const member of current.peers) {
    if (target.handles && !target.handles.has(member.handle)) continue;
    (member.seq >= target.seq ? received : pending).push(member.name);
  }
  return received.length || pending.length ? { received, pending } : null;
}

function sameMembers(a: string[], b: string[]) {
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

// Keep a stable snapshot per message when only newer receipts or folder counts change.
function deliverySelector(event: LedgerEvent) {
  let previous: ReturnType<typeof groupDelivery> = null;
  let last: Progress | null = null;
  return ({ current }: { current: Progress | null }) => {
    if (last === current) return previous;
    last = current;
    const next = groupDelivery(event, current);
    if (
      previous &&
      next &&
      sameMembers(previous.received, next.received) &&
      sameMembers(previous.pending, next.pending)
    )
      return previous;
    previous = next;
    return next;
  };
}

export function useGroupDelivery(event: LedgerEvent) {
  return useProgress(useMemo(() => deliverySelector(event), [event]));
}
