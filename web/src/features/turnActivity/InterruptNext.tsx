import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogDescription,
  DialogFooter,
} from "../../components/ui/dialog";
import { prioritizeMessage } from "../../services/api/context";
import { useGroupStore, useUIStore } from "../../stores";
import type { InlineLiveActorTurn } from "../../pages/chat/inlineLiveTurnModel";
import type { TurnStopControl } from "../../pages/chat/useTurnStop";
import { latestProgress, useLastActivity, useQueuedTurn } from "./liveActivity";
import { QUIET_MS } from "./threshold";

export function InterruptNext({
  groupId,
  actorId,
  eventId,
}: {
  groupId: string;
  actorId: string;
  eventId: string;
}) {
  const { turn, stop } = useQueuedTurn(groupId, actorId);
  if (
    !stop ||
    !turn?.canCancel ||
    turn.runtime !== "antigravity" ||
    !turn.cancelTarget ||
    turn.groupId !== groupId
  )
    return null;
  return (
    <InterruptPrompt
      key={JSON.stringify([groupId, actorId, eventId, turn.cancelTarget])}
      turn={turn}
      stop={stop}
      groupId={groupId}
      eventId={eventId}
    />
  );
}

function InterruptPrompt({
  turn,
  stop,
  groupId,
  eventId,
}: {
  turn: InlineLiveActorTurn;
  stop: TurnStopControl;
  groupId: string;
  eventId: string;
}) {
  const { t } = useTranslation("chat");
  const last = useLastActivity(turn);
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [quietAt, setQuietAt] = useState<number>();
  useEffect(() => {
    setPrompt(false);
    if (last == null) return;
    const delay = last + QUIET_MS - Date.now();
    if (delay <= 0) {
      setQuietAt(last);
      return;
    }
    const timer = window.setTimeout(() => setQuietAt(last), delay);
    return () => window.clearTimeout(timer);
  }, [last]);
  if (last == null || last !== quietAt) return null;
  function stillQuiet() {
    const state = useGroupStore.getState();
    if (state.selectedGroupId !== groupId || useUIStore.getState().webReadOnly) return false;
    const current = latestProgress(
      turn,
      state.chatByGroup[groupId]?.rawHeadlessEventsByActorId[turn.actorId],
    );
    return current === last && current != null && Date.now() - current >= QUIET_MS;
  }
  async function interrupt() {
    if (lock.current || stop.isStopping(turn)) return;
    setPrompt(false);
    if (!stillQuiet()) return;
    lock.current = true;
    setBusy(true);
    const ui = useUIStore.getState();
    try {
      // The daemon atomically checks the queued source. Never send a new
      // copy, nor interrupt if this message was already consumed or steered.
      const result = await prioritizeMessage(groupId, eventId, turn.actorId);
      if (!stillQuiet()) return;
      if (!result.ok || result.result.priority !== "next") {
        ui.showNotice({ message: t("turnActivity.queueChanged") });
        return;
      }
      await stop.requestStop(turn);
    } catch {
      if (useGroupStore.getState().selectedGroupId === groupId)
        ui.showError(t("turnActivity.queueChanged"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        data-interrupt-next={turn.actorId}
        className="touch-target-sm shrink-0 rounded font-medium text-amber-700 hover:underline dark:text-amber-400"
        disabled={busy || stop.isStopping(turn)}
        onClick={() => setPrompt(true)}
      >
        {t("turnActivity.interrupt")}
      </button>
      {prompt && (
        <Dialog open onOpenChange={setPrompt}>
          <DialogContent className="max-w-md gap-4 p-5">
            <DialogTitle className="pr-8">{t("turnActivity.interrupt")}</DialogTitle>
            <DialogDescription className="overflow-y-auto leading-relaxed [overflow-wrap:anywhere]">
              {t("turnActivity.confirm", { actor: turn.actorLabel })}
            </DialogDescription>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setPrompt(false)}>
                {t("common:cancel")}
              </Button>
              <Button type="button" variant="destructive" onClick={() => void interrupt()}>
                {t("turnActivity.interrupt")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
