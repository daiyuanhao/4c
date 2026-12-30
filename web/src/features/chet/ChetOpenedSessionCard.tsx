import { useState } from "react";
import { Check, CircleAlert, CircleStop } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import { isChetOpenedSessionEnded, type ChetOpenedSession } from "../../services/api/chetSessions";
import { classNames } from "../../utils/classNames";
import { useChetName } from "./chetScope";

export type ChetOpenedSessions = {
  items: readonly ChetOpenedSession[];
  canOpen(id: string): boolean;
  onOpen(id: string): void;
  /** 只读时没有。 */
  onStop?: (id: string) => Promise<boolean>;
};

const ERROR_KEYS: Record<string, string> = {
  chet_session_limit: "limit",
  chet_sessions_full: "full",
  not_taken: "notTaken",
  unconfirmed: "unconfirmed",
  chet_stopped: "chetStopped",
};

/** 这些情况下会话里什么都没有，不提供打开。 */
const NEVER_STARTED = ["chet_session_limit", "chet_sessions_full", "chet_stopped", "not_taken"];

function StateMark({ state }: Pick<ChetOpenedSession, "state">) {
  if (state === "completed") return <Check size={14} aria-hidden="true" />;
  if (state === "failed") return <CircleAlert size={14} aria-hidden="true" />;
  if (state === "stopped") return <CircleStop size={14} aria-hidden="true" />;
  return (
    <span
      aria-hidden="true"
      className={classNames(
        "h-1.5 w-1.5 rounded-full",
        state === "needs_user"
          ? "bg-amber-500"
          : "animate-pulse bg-emerald-500 motion-reduce:animate-none dark:bg-emerald-400",
      )}
    />
  );
}

/** Chet 另开的会话：标题、状态、结果开头，以及打开和停止。 */
export function ChetOpenedSessionCard({
  session,
  opened,
}: {
  session: ChetOpenedSession;
  opened: ChetOpenedSessions;
}) {
  const { t } = useTranslation("chat");
  const name = useChetName();
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const ended = isChetOpenedSessionEnded(session);
  const stopping = !ended && (asking || session.stop_requested);
  const { onStop } = opened;
  const neverStarted = NEVER_STARTED.includes(session.error);
  const openable = opened.canOpen(session.id) && !neverStarted;
  const state = neverStarted ? "not_started" : session.state;
  const detail =
    session.state === "failed"
      ? t(`chetSessions.openedError.${ERROR_KEYS[session.error] ?? "other"}`, { name })
      : session.excerpt;

  const stop = async () => {
    if (!onStop) return;
    setAsking(true);
    setRefused(false);
    setRefused(!(await onStop(session.id)));
    setAsking(false);
  };

  return (
    <div
      data-chet-opened-session={session.id}
      data-state={session.state}
      className="w-[28rem] max-w-full rounded-lg border border-[var(--glass-border-subtle)] px-3 py-2"
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        <span className="flex h-5 w-3.5 flex-none items-center justify-center text-[var(--color-text-muted)]">
          <StateMark state={session.state} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={session.title}>
          {session.title}
        </span>
        <span role="status" className="shrink-0 text-xs text-[var(--color-text-muted)]">
          {stopping ? t("chetSessions.stopping") : t(`chetSessions.openedState.${state}`)}
        </span>
        <div className="-mr-1.5 flex shrink-0 empty:hidden">
          {openable ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-lcd-key
              className="relative !h-7 !min-h-0 !min-w-0 !px-2 text-xs after:absolute after:-inset-y-2 after:-inset-x-0.5 after:content-['']"
              onClick={() => opened.onOpen(session.id)}
            >
              {t("chetSessions.open")}
            </Button>
          ) : null}
          {!ended && onStop ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-lcd-key
              className="relative !h-7 !min-h-0 !min-w-0 !px-2 text-xs after:absolute after:-inset-y-2 after:-inset-x-0.5 after:content-['']"
              disabled={stopping}
              onClick={() => void stop()}
            >
              {t("chetSessions.stop")}
            </Button>
          ) : null}
        </div>
      </div>
      {detail ? (
        <p className="mb-1 line-clamp-4 pl-[1.375rem] text-sm leading-6 break-words whitespace-pre-line text-[var(--color-text-secondary)]">
          {detail}
          {session.state === "completed" && session.truncated ? "…" : ""}
        </p>
      ) : null}
      {refused ? (
        <p role="alert" className="mt-1 pl-[1.375rem] text-xs text-[var(--color-text-secondary)]">
          {t("chetSessions.stopFailed")}
        </p>
      ) : null}
    </div>
  );
}
