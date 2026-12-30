import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  evaluateLiveHeartbeat,
  formatCompactQuietDuration,
  LIVE_HEARTBEAT_JUST_NOW_SEC,
  type InlineLiveActorTurn,
} from "../pages/chat/inlineLiveTurnModel";
import { classNames } from "../utils/classNames";

export interface LiveHeartbeatBadgeProps {
  startedAtMs: number | null;
  lastActivityAtMs?: number | null;
  phase: InlineLiveActorTurn["phase"];
  compact?: boolean;
  className?: string;
}

/**
 * 叶子级活体心跳与静默超时预警微组件：
 * - 独立隔离 1 秒定时器，避免外层 Markdown、时间线或消息列表被动重渲染；
 * - 短任务（< 60s）静默隐藏，日常快问答零噪音；
 * - 长任务持续活跃时展示克制绿点与最近活跃时间；
 * - 连续静默 >= 3 分钟时切换为琥珀黄预警胶囊，帮用户第一时间识别卡死回合。
 */
export const LiveHeartbeatBadge = memo(function LiveHeartbeatBadge({
  startedAtMs,
  lastActivityAtMs,
  phase,
  compact = false,
  className,
}: LiveHeartbeatBadgeProps) {
  const { t } = useTranslation("chat");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const active = startedAtMs !== null && phase !== "queued" && phase !== "error";

  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNowMs(Date.now());
    };
    const timer = window.setInterval(tick, 1000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNowMs(Date.now());
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [active, startedAtMs, lastActivityAtMs]);

  if (!active) return null;

  const status = evaluateLiveHeartbeat({ startedAtMs, lastActivityAtMs, nowMs, phase });

  if (status.state === "hidden") return null;

  const duration = formatCompactQuietDuration(status.quietSec);

  if (status.state === "stale") {
    const label = t("inlineLive.possiblyStuck", {
      duration,
      defaultValue: `May be stuck · quiet ${duration}`,
    });
    return (
      <span
        role="status"
        data-inline-live-heartbeat="stale"
        title={label}
        className={classNames(
          "inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 font-medium leading-none tabular-nums text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300",
          compact ? "h-5 px-1.5 text-[10.5px]" : "h-[22px] px-2 text-[11px]",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400"
        />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  const label =
    status.quietSec < LIVE_HEARTBEAT_JUST_NOW_SEC
      ? t("inlineLive.activeJustNow", { defaultValue: "Active just now" })
      : t("inlineLive.activeAgo", { duration, defaultValue: `Active ${duration} ago` });

  return (
    <span
      data-inline-live-heartbeat="live"
      title={label}
      className={classNames(
        "inline-flex shrink-0 items-center gap-1.5 tabular-nums text-[var(--color-text-tertiary)]",
        compact ? "text-[10.5px]" : "text-[11px]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/80 dark:bg-emerald-400/80 animate-pulse motion-reduce:animate-none"
      />
      <span className="truncate">{label}</span>
    </span>
  );
});
