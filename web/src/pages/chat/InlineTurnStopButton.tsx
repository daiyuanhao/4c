import { useTranslation } from "react-i18next";
import { StopIcon } from "../../components/Icons";
import { LcdSpinner } from "../../components/LcdSpinner";
import { classNames } from "../../utils/classNames";
import type { InlineLiveActorTurn } from "./inlineLiveTurnModel";
import type { TurnStopControl } from "./useTurnStop";

export function InlineTurnStopButton({
  turn,
  control,
  compact = false,
}: {
  turn: InlineLiveActorTurn;
  control?: TurnStopControl;
  compact?: boolean;
}) {
  const { t } = useTranslation("chat");
  if (
    !control ||
    !turn.canCancel ||
    !turn.cancelTarget ||
    turn.mode !== "structured" ||
    turn.phase === "queued"
  )
    return null;
  const stopping = control.isStopping(turn);
  const label = t(stopping ? "inlineLive.stoppingActor" : "inlineLive.stopActor", {
    actor: turn.actorLabel,
  });
  const icon = <StopIcon aria-hidden="true" size={11} fill="currentColor" strokeWidth={1} />;
  return (
    <button
      key={`${turn.cancelTarget.generation}:${turn.cancelTarget.turnId}`}
      type="button"
      data-inline-live-stop={turn.actorId}
      disabled={stopping}
      aria-busy={stopping}
      aria-label={label}
      title={label}
      className={classNames(
        "relative inline-flex h-6 !min-h-0 min-w-7 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[0.75rem] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-rose-500/10 hover:text-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-wait disabled:opacity-70 dark:hover:text-rose-300 motion-reduce:transition-none after:absolute after:-inset-y-1 pointer-coarse:after:-inset-y-2 after:inset-x-0",
        compact && "ml-auto",
      )}
      onClick={() => control.requestStop(turn)}
    >
      {stopping ? <LcdSpinner className="h-3 w-3">{icon}</LcdSpinner> : icon}
      {!compact && <span>{t(stopping ? "inlineLive.stopping" : "inlineLive.stop")}</span>}
    </button>
  );
}
