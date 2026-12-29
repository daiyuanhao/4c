import { GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { MAIN_CHET_SESSION_ID, type ChetSessionSummary } from "../../services/api/chetSessions";
import type { ChetLifecycle } from "./chetLifecycle";
import type { ChetLifecycleAction } from "./useChetConversation";

export function ChetHeaderStatePill({
  lifecycle,
  lifecycleAction,
  startingNewSession,
  lifecycleBusy,
  webReadOnly,
  onStart,
  onStop,
}: {
  lifecycle: ChetLifecycle;
  lifecycleAction: ChetLifecycleAction | null;
  startingNewSession: boolean;
  lifecycleBusy: boolean;
  webReadOnly: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation(["modals", "actors", "layout"]);
  let pill: {
    key: "transition" | "stop" | "paused";
    text: string;
    tone: "muted" | "amber";
    actionLabel?: string;
    onClick?: () => void;
  } | null = null;

  if (lifecycleAction === "start") {
    pill = { key: "transition", text: t("actors:launching"), tone: "muted" };
  } else if (lifecycleAction === "stop") {
    pill = { key: "transition", text: t("modals:codexVoicePhase.stopping"), tone: "muted" };
  } else if (lifecycleAction === "restart") {
    pill = { key: "transition", text: t("modals:chet.restarting"), tone: "muted" };
  } else if (startingNewSession) {
    pill = { key: "transition", text: t("modals:chet.startingNewSession"), tone: "muted" };
  } else if (lifecycle === "stopped" || lifecycle === "not_started") {
    pill = {
      key: "stop",
      text: t("layout:statusStopped"),
      tone: "muted",
      actionLabel: t("actors:launch"),
      onClick: onStart,
    };
  } else if (lifecycle === "stop_pending") {
    pill = {
      key: "paused",
      text: t("layout:statusPaused"),
      tone: "amber",
      actionLabel: t("modals:chet.lifecycle.retryStop"),
      onClick: onStop,
    };
  } else if (lifecycle === "paused_busy") {
    pill = { key: "paused", text: t("layout:statusPaused"), tone: "amber" };
  }

  if (!pill) return null;
  const dotClass =
    pill.tone === "amber"
      ? "h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400"
      : "h-1.5 w-1.5 rounded-full bg-[var(--color-text-tertiary)]";

  if (!webReadOnly && pill.onClick) {
    return (
      <button
        type="button"
        data-chet-state-pill={pill.key}
        disabled={lifecycleBusy}
        title={pill.actionLabel}
        aria-label={`${pill.text} · ${pill.actionLabel}`}
        onClick={pill.onClick}
        className={
          pill.tone === "amber"
            ? "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 disabled:opacity-50 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300 dark:hover:bg-amber-400/20"
            : "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)]/70 px-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
        }
      >
        <span aria-hidden="true" className={dotClass} />
        <span>{pill.text}</span>
      </button>
    );
  }

  return (
    <span
      role="status"
      data-chet-state-pill={pill.key}
      title={pill.text}
      className={
        pill.tone === "amber"
          ? "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 text-[11px] font-medium text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
          : "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)]/70 px-2 text-[11px] font-medium text-[var(--color-text-secondary)]"
      }
    >
      <span aria-hidden="true" className={dotClass} />
      <span>{pill.text}</span>
    </span>
  );
}

/** 分叉会话时间线顶部的克制来源提示行，点击可跳回源会话 Tab。 */
export function ChetBranchOriginBanner({
  chetName,
  session,
  sessions,
  onSelectSession,
}: {
  chetName: string;
  session: ChetSessionSummary | null;
  sessions: readonly ChetSessionSummary[];
  onSelectSession: (sessionId: string) => void;
}) {
  const { t } = useTranslation("chat");
  if (!session?.branched_from) return null;
  const sourceId = session.branched_from.session_id;
  const sourceTitle =
    sessions.find((item) => item.id === sourceId)?.title.trim() ||
    (sourceId === MAIN_CHET_SESSION_ID ? chetName : t("chetSessions.untitled"));

  return (
    <div
      data-chet-branch-banner=""
      className="flex items-center gap-1.5 pb-1 text-xs text-[var(--color-text-tertiary)]"
    >
      <GitBranch size={13} strokeWidth={1.75} aria-hidden="true" />
      <span>{t("chetSessions.branchedFrom", { source: sourceTitle })}</span>
      <button
        type="button"
        onClick={() => onSelectSession(sourceId)}
        className="underline decoration-[var(--color-border-secondary)] underline-offset-2 hover:text-[var(--color-text-primary)]"
      >
        {t("chetSessions.viewSource")}
      </button>
    </div>
  );
}
