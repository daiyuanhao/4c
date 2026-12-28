import { useCallback, useEffect, useState } from "react";
import { useGroupStore } from "../../stores";
import {
  isRetiredRuntime,
  isWebModelRuntime,
  type Actor,
  type ChatMessageData,
  type LedgerEvent,
} from "../../types";
import { manualStartHintShown } from "../../utils/manualStartHint";
import { resolveActorRunningState } from "../useActorDisplayState";

export type DirectMemberWake = "stopped" | "waking" | "manual" | null;

/** Only managed, observable members that can start on delivery get a wake affordance. */
export function memberWakeOnSend(actor: Actor | undefined): DirectMemberWake {
  if (
    !actor ||
    actor.external_session_id ||
    actor.runtime_retired ||
    isRetiredRuntime(actor.runtime) ||
    isWebModelRuntime(actor.runtime) ||
    actor.runtime_observation_error ||
    actor.runtime_confirmation_paused ||
    actor.runtime_confirmation_required ||
    actor.runtime_session_refused_reason ||
    (typeof actor.running !== "boolean" && actor.enabled !== false)
  )
    return null;
  const { isRunning } = resolveActorRunningState({ actor, actorStatusProvisional: false });
  if (isRunning) return null;
  return manualStartHintShown(actor, isRunning) ? "manual" : "stopped";
}

/**
 * An explicit user send already starts its recipient in the daemon. Never race it with
 * a second start, or wake a member while files are still uploading. The returned event
 * identifies the only message whose delivery can settle this short-lived indication.
 */
export function useDirectMemberWake(
  groupId: string,
  actor: Actor | undefined,
  events: readonly LedgerEvent[],
) {
  const state = memberWakeOnSend(actor);
  const actorId = actor?.id;
  const key =
    state === "stopped" && actor
      ? JSON.stringify([groupId, actor.id, actor.generation ?? actor.created_at])
      : "";
  const [pending, setPending] = useState<{ key: string; eventId: string } | null>(null);
  const delivery =
    pending && actorId && pending.key === key
      ? events.find((event) => event.id === pending.eventId)?._obligation_status?.[actorId]
          ?.delivery_state
      : undefined;
  const waking =
    pending?.key === key &&
    !!key &&
    delivery !== "failed" &&
    delivery !== "ambiguous" &&
    delivery !== "accepted";

  const sentToMember = useCallback(
    (event: LedgerEvent) => {
      const data = event.data as ChatMessageData | undefined;
      if (
        !key ||
        !event.id ||
        event.group_id !== groupId ||
        data?.message_mode !== "send" ||
        data.to?.length !== 1 ||
        data.to[0] !== actorId
      )
        return;
      setPending({ key, eventId: event.id });
    },
    [key, groupId, actorId],
  );

  useEffect(() => {
    if (!pending) return;
    if (!waking) {
      setPending(null);
      return;
    }
    // Start and delivery events normally arrive over SSE. Reconcile once if the stream
    // is delayed, without leaving the composer in a permanent starting state.
    const timer = window.setTimeout(() => {
      const store = useGroupStore.getState();
      if (store.selectedGroupId === groupId) void store.refreshActors(groupId);
      setPending(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [pending, waking, groupId]);

  return { directMemberWake: waking ? ("waking" as const) : state, sentToMember };
}
