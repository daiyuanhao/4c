import { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";
import { useGroupStore } from "../../stores";
import type { Actor, ChatMessageData, HeadlessStreamEvent, LedgerEvent } from "../../types";
import type { InlineLiveActorTurn } from "../../pages/chat/inlineLiveTurnModel";
import type { TurnStopControl } from "../../pages/chat/useTurnStop";

import { actorGenerationIdentity } from "../../utils/actorIdentity";
type Turn = InlineLiveActorTurn;

// Prefer the actual SSE fact, including output deltas that never become a
// visible step. A replay or a queue placeholder is not fresh activity.
export function latestProgress(turn: Turn, events?: readonly HeadlessStreamEvent[]): number | null {
  const target = turn.cancelTarget;
  if (!target || turn.mode !== "structured" || !["working", "thinking"].includes(turn.phase))
    return null;
  const stream = target.generation + ":" + target.turnId;
  if (events)
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev.actor_id !== turn.actorId || (ev.group_id && ev.group_id !== turn.groupId)) continue;
      if (ev.type === "headless.turn.started" && ev.data?.stream_id !== stream) return null;
      if (ev.data?.stream_id !== stream && ev.data?.stream_id !== stream + ":thinking") continue;
      if (/^headless\.turn\.(completed|failed|cancelled)$/.test(ev.type || "")) return null;
      if (
        !/^headless\.(turn\.(started|progress)|activity\.(started|updated|completed|failed)|message\.(delta|started|completed))$/.test(
          ev.type || "",
        )
      )
        continue;
      const at = Date.parse(ev.ts || "");
      if (Number.isFinite(at)) return at;
      if (ev._receivedAt) return ev._receivedAt;
    }
  return turn.lastActivityAtMs ?? null;
}

export function useLastActivity(turn: Turn) {
  return useGroupStore((state) =>
    latestProgress(
      turn,
      turn.groupId
        ? state.chatByGroup?.[turn.groupId]?.rawHeadlessEventsByActorId?.[turn.actorId]
        : undefined,
    ),
  );
}

// Only subscriptions for the matching member or source row see stream changes.
export type Scope = { groupId: string; turns: readonly Turn[]; stop?: TurnStopControl };
export function createScope() {
  return createStore<Scope>(() => ({ groupId: "", turns: [] }));
}
export const TurnContext = createContext(createScope());
export function useQueuedTurn(groupId: string | undefined, actorId: string) {
  const store = useContext(TurnContext);
  const turn = useStore(store, (state) =>
    state.groupId === groupId ? state.turns.find((t) => t.actorId === actorId) : undefined,
  );
  const stop = useStore(store, (state) => state.stop);
  return { turn, stop };
}

export function activeHandoff(
  events: readonly LedgerEvent[],
  turns: readonly Turn[],
  groupId: string,
) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (
      !event.id ||
      event.group_id !== groupId ||
      event.kind !== "chat.message" ||
      !event.by ||
      event.by === "user" ||
      event.by.startsWith("user:")
    )
      continue;
    const data = event.data as ChatMessageData | undefined;
    if (
      data?.src_group_id ||
      data?.dst_group_id ||
      data?.src_instance_id ||
      data?.dst_instance_id ||
      data?.message_mode === "mail" ||
      data?.group_chat ||
      !Array.isArray(data?.to)
    )
      continue;
    const recipients = data.to;
    const turn = turns.find(
      (t) =>
        t.sourceEventId === event.id &&
        t.groupId === groupId &&
        t.mode === "structured" &&
        t.phase !== "queued" &&
        t.actorId !== event.by &&
        recipients.length === 1 &&
        recipients[0] === t.actorId,
    );
    if (turn) return turn;
  }
}
export function useHandoff(events: readonly LedgerEvent[], groupId: string) {
  return useStore(useContext(TurnContext), (state) =>
    state.groupId === groupId ? activeHandoff(events, state.turns, groupId) : undefined,
  );
}

// Trace actual, contiguous single-recipient edges only. A broadcast, cross-Group
// message or a later unrelated note must never be mistaken for a delegation.
export function relayPath(events: readonly LedgerEvent[], turn: Turn) {
  const path = [turn.actorId];
  const end = events.findIndex((event) => event.id === turn.sourceEventId);
  for (let i = end; i >= 0 && path.length < 4; i--) {
    const event = events[i];
    const data = event.data as ChatMessageData | undefined;
    if (
      event.kind !== "chat.message" ||
      data?.group_chat ||
      !event.by ||
      event.by === "user" ||
      event.by.startsWith("user:") ||
      event.group_id !== events[end].group_id ||
      data?.src_group_id ||
      data?.dst_group_id ||
      data?.src_instance_id ||
      data?.dst_instance_id ||
      data?.message_mode === "mail" ||
      !Array.isArray(data?.to) ||
      data.to.length !== 1 ||
      data.to[0] !== path[0]
    )
      break;
    if (path.includes(event.by)) break;
    path.unshift(event.by);
  }
  return path;
}

// Only the marker is used. Never project text from a private turn into a report.
export function lastReportMarker(events: readonly HeadlessStreamEvent[] | undefined, actor: Actor) {
  if (!events?.length || actor.internal_kind || actor.runtime_retired) return;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === "headless.reply.unpublished") {
      if (
        event.id &&
        event.actor_id === actor.id &&
        event.data?.actor_generation &&
        event.data.actor_generation === actorGenerationIdentity(actor)
      )
        return event;
      return;
    }
    if (
      event.type === "headless.turn.started" ||
      event.type === "headless.turn.completed" ||
      event.type === "headless.session.started"
    )
      return;
  }
}
