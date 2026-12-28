import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cancelHeadlessTurn, type HeadlessTurnTarget } from "../../services/api/headlessControl";
import { useGroupStore, useUIStore } from "../../stores";
import type { InlineLiveActorTurn } from "./inlineLiveTurnModel";

export type TurnStopControl = {
  requestStop: (turn: InlineLiveActorTurn) => void;
  isStopping: (turn: InlineLiveActorTurn) => boolean;
};

function stopKey(groupId: string, turn: InlineLiveActorTurn) {
  return JSON.stringify([
    groupId,
    turn.actorId,
    turn.cancelTarget?.generation,
    turn.cancelTarget?.turnId ?? turn.turnEventId,
  ]);
}

// A successful POST means the interrupt was sent. The matching terminal event
// tells us whether the runtime stopped, finished normally, or failed.
function waitForTurnEnd(groupId: string, actorId: string, target: HeadlessTurnTarget) {
  const streamId = `${target.generation}:${target.turnId}`;
  return new Promise<string | undefined>((resolve) => {
    function finish(outcome?: string) {
      unsubscribe();
      window.clearTimeout(timer);
      resolve(outcome);
    }
    function check() {
      const state = useGroupStore.getState();
      if (state.selectedGroupId !== groupId) return finish();
      const events = state.chatByGroup[groupId]?.rawHeadlessEventsByActorId?.[actorId];
      for (let i = (events?.length ?? 0) - 1; events && i >= 0; i--) {
        const event = events[i];
        if (event.data?.stream_id !== streamId) continue;
        if (
          event.type === "headless.turn.cancelled" ||
          event.type === "headless.turn.completed" ||
          event.type === "headless.turn.failed"
        ) {
          return finish(event.type);
        }
      }
    }
    const timer = window.setTimeout(() => finish(), 10_000);
    const unsubscribe = useGroupStore.subscribe(check);
    check(); // The event may already have arrived before the HTTP response.
  });
}

export function useTurnStop(groupId: string, latestUserMessageId: string, readOnly?: boolean) {
  const { t } = useTranslation("chat");
  const pending = useRef(new Set<string>());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const [stoppedByActor, setStoppedByActor] = useState<Record<string, string>>({});
  useEffect(() => {
    setStoppedByActor({});
  }, [groupId, latestUserMessageId]);

  const requestStop = useCallback(
    async (turn: InlineLiveActorTurn) => {
      const { actorId, actorLabel, cancelTarget, turnEventId } = turn;
      const key = stopKey(groupId, turn);
      if (readOnly || !groupId || !actorId || !turn.canCancel || pending.current.has(key)) return;
      pending.current.add(key);
      setStopping(new Set(pending.current));
      const stillHere = () => useGroupStore.getState().selectedGroupId === groupId;
      const ui = useUIStore.getState();
      try {
        const result = await cancelHeadlessTurn(groupId, actorId, cancelTarget);
        if (!stillHere()) return;
        if (!result.ok) {
          ui.showError(result.message || t("stopActiveTurnFailed"));
          return;
        }
        if (!result.cancelled) {
          ui.showNotice({ message: t("inlineLive.alreadyEnded", { actor: actorLabel }) });
          return;
        }
        if (cancelTarget) {
          const outcome = await waitForTurnEnd(groupId, actorId, cancelTarget);
          if (!stillHere()) return;
          if (outcome === "headless.turn.failed") {
            ui.showError(t("stopActiveTurnFailed"));
            return;
          }
          if (outcome !== "headless.turn.cancelled") {
            ui.showNotice({
              message: t(outcome ? "inlineLive.alreadyEnded" : "inlineLive.stopUnconfirmed", {
                actor: actorLabel,
              }),
            });
            return;
          }
          ui.showNotice({ message: t("inlineLive.stopped", { actor: actorLabel }) });
        }
        // SSE settles just this stream. Never purge another turn's preview or queue.
        if (turnEventId) setStoppedByActor((prev) => ({ ...prev, [actorId]: turnEventId }));
      } catch {
        if (stillHere()) ui.showError(t("stopActiveTurnFailed"));
      } finally {
        pending.current.delete(key);
        setStopping(new Set(pending.current));
      }
    },
    [groupId, readOnly, t],
  );
  const isStopping = useCallback(
    (turn: InlineLiveActorTurn) => stopping.has(stopKey(groupId, turn)),
    [groupId, stopping],
  );
  return { stoppedByActor, requestStop, isStopping };
}
