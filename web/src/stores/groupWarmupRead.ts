import * as api from "../services/api";
import { INITIAL_LEDGER_TAIL_LIMIT } from "./groupStoreCore";

export type GroupWarmupRead = {
  group: Awaited<ReturnType<typeof api.fetchGroup>>;
  ledgerTail: Awaited<ReturnType<typeof api.fetchLedgerTail>>;
  actors: Awaited<ReturnType<typeof api.fetchActors>>;
};

const COMPLETED_WARMUP_REUSE_MS = 5_000;

type WarmupReadEntry = { promise: Promise<GroupWarmupRead>; expiresAt: number };

const warmupReads = new Map<string, WarmupReadEntry>();

function activeWarmupRead(groupId: string): WarmupReadEntry | undefined {
  const entry = warmupReads.get(groupId);
  if (!entry || entry.expiresAt >= Date.now()) return entry;
  warmupReads.delete(groupId);
  return undefined;
}

export function getGroupWarmupRead(groupId: string): Promise<GroupWarmupRead> | undefined {
  return activeWarmupRead(String(groupId || "").trim())?.promise;
}

export function startGroupWarmupRead(groupId: string): Promise<GroupWarmupRead> {
  const gid = String(groupId || "").trim();
  // Drop expired results even if their Group is never hovered again.
  const now = Date.now();
  for (const [id, entry] of warmupReads) {
    if (entry.expiresAt < now) warmupReads.delete(id);
  }
  const existing = activeWarmupRead(gid);
  if (existing) return existing.promise;

  const request = Promise.all([
    api.fetchGroup(gid),
    api.fetchLedgerTail(gid, INITIAL_LEDGER_TAIL_LIMIT, { includeStatuses: false }),
    api.fetchActors(gid, false, undefined, { includeInternal: true }),
  ]).then(([group, ledgerTail, actors]) => ({ group, ledgerTail, actors }));
  const entry: WarmupReadEntry = { promise: request, expiresAt: Number.POSITIVE_INFINITY };
  warmupReads.set(gid, entry);
  request.then(
    ({ group, ledgerTail, actors }) => {
      if (warmupReads.get(gid) !== entry) return;
      if (group.ok && ledgerTail.ok && actors.ok) {
        entry.expiresAt = Date.now() + COMPLETED_WARMUP_REUSE_MS;
      } else {
        warmupReads.delete(gid);
      }
    },
    () => {
      if (warmupReads.get(gid) === entry) warmupReads.delete(gid);
    },
  );
  return request;
}

export function resetGroupWarmupReadsForTests(): void {
  warmupReads.clear();
  opening = null;
}

// A selection hands its initial page to the first stream connection only.
// Never wait for a delayed cached-view refresh or share across selections.
type Tail = GroupWarmupRead["ledgerTail"];
let opening: { groupId: string; signal: AbortSignal; page: Promise<Tail>; expires: number } | null =
  null;

export function offerOpeningTail(groupId: string, page: Promise<Tail> | null, signal: AbortSignal) {
  opening = page
    ? { groupId, signal, page, expires: Date.now() + COMPLETED_WARMUP_REUSE_MS }
    : null;
}

export async function takeOpeningTail(groupId: string, boundaryId: string) {
  if (opening?.groupId !== groupId) return;
  const request = opening;
  opening = null;
  if (!boundaryId || request.signal.aborted || request.expires < Date.now()) return;
  // A stalled bootstrap must not block independent stream recovery.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    request.page.catch(() => null),
    new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), 150);
    }),
  ]).finally(() => clearTimeout(timeout));
  if (!result?.ok || request.signal.aborted) return;
  const events = result.result.events;
  if (events.at(-1)?.id !== boundaryId || !events.every((event) => event.group_id === groupId))
    return;
  return result;
}
