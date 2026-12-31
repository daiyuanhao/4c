import { useTranslation } from "react-i18next";
import type { LedgerEvent } from "../../types";
import { buildWorkTimelineStepFromActivity } from "../../components/messageBubble/workRhythmModel";
import {
  formatElapsedSeconds,
  type InlineLiveActorTurn,
} from "../../pages/chat/inlineLiveTurnModel";
import { relayPath } from "./liveActivity";
import { TurnClock } from "./TurnClock";

export function ActiveRelay({
  turn,
  events,
  names,
  stuck,
}: {
  turn: InlineLiveActorTurn;
  events: readonly LedgerEvent[];
  names: ReadonlyMap<string, string>;
  stuck: boolean;
}) {
  const { t } = useTranslation("chat");
  const path = relayPath(events, turn);
  const name = (id: string) => names.get(id) || id;
  const from = path.slice(0, -1).map(name).join(" → ");
  const tool =
    turn.activeTool ??
    turn.completedTools
      .slice()
      .reverse()
      .find((s) => s.kind !== "thinking" && s.kind !== "commentary");
  const action = tool
    ? buildWorkTimelineStepFromActivity(
        {
          id: tool.id,
          kind: tool.kind,
          status: tool.status,
          summary: tool.summary,
          tool_name: tool.toolName,
          command: tool.command,
          file_paths: tool.filePaths,
          query: tool.query,
        },
        {
          toolLabel: (key, fallback) => t(`workRhythm.tools.${key}`, { defaultValue: fallback }),
          verbLabel: (key, fallback) => t(`workRhythm.verbs.${key}`, { defaultValue: fallback }),
        },
        { isLive: !!turn.activeTool },
      ).summaryLabel
    : "";
  const actor = names.get(turn.actorId) || turn.actorLabel;
  return (
    <span
      data-live-relay={turn.actorId}
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1 text-[0.8125rem]"
      title={[from, actor, action].filter(Boolean).join(" · ")}
    >
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        {from && (
          <>
            <span className="min-w-0 truncate">{from}</span>
            <span aria-hidden="true">→</span>
          </>
        )}
        <strong className="min-w-0 truncate font-semibold text-[var(--color-text-primary)]">
          {actor}
        </strong>
        <span
          data-relay-working
          className={
            stuck
              ? "shrink-0 text-amber-700 dark:text-amber-400"
              : "shrink-0 text-emerald-700 dark:text-emerald-400"
          }
        >
          {stuck ? t("turnActivity.stuck") : t("turnActivity.running")}
        </span>
      </span>
      <TurnClock
        turn={turn}
        startedAtMs={turn.startedAtMs}
        format={formatElapsedSeconds}
        showDot
        className="inline-flex max-w-full flex-wrap gap-x-1 text-[0.75rem] tabular-nums text-[var(--color-text-secondary)]"
      />
      {action && (
        <span className="min-w-0 truncate text-[var(--color-text-secondary)]">{action}</span>
      )}
    </span>
  );
}
