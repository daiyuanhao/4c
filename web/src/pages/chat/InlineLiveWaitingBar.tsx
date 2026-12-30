import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { InlineTurnStopButton } from "./InlineTurnStopButton";
import type { TurnStopControl } from "./useTurnStop";
import { ActorAvatar } from "../../components/ActorAvatar";
import { LiveElapsedTimer } from "../../components/LiveElapsedTimer";
import { LiveHeartbeatBadge } from "../../components/LiveHeartbeatBadge";
import { ActorAcpControls } from "../../components/headless/ActorAcpControls";
import { normalizeAvatarBadge } from "../../utils/actorAvatarBadge";
import { classNames } from "../../utils/classNames";
import { formatElapsedSeconds, type InlineLiveActorTurn } from "./inlineLiveTurnModel";

const RHYTHM_BAR_HEIGHTS = [4, 8, 11, 7, 9, 4];
const EXIT_GRACE_MS = 400;
const EXIT_ANIMATION_MS = 180;
const EMPTY_TURNS: readonly InlineLiveActorTurn[] = [];

function isWaitingAttention(turn: InlineLiveActorTurn): boolean {
  return (
    turn.statusKey === "ptyPermission" ||
    turn.statusKey === "ptyAuth" ||
    turn.statusKey === "ptyQuestion" ||
    turn.phase === "waiting"
  );
}

function waitingStatusText(
  turn: InlineLiveActorTurn,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  if (turn.mode === "pty" && turn.statusLine && turn.statusKey === "ptyWorking") {
    return turn.statusLine;
  }
  switch (turn.statusKey) {
    case "thinking":
      return t("inlineLive.statusThinking", { defaultValue: "Thinking" });
    case "queued":
      return t("inlineLive.statusQueued", { defaultValue: "Queued" });
    case "waiting":
      return t("inlineLive.statusWaiting", { defaultValue: "Waiting for input or confirmation" });
    case "error":
      return t("inlineLive.statusError", { defaultValue: "Runtime error, check terminal" });
    case "ptyPermission":
      return t("inlineLive.statusPtyPermission", {
        defaultValue: "Waiting for terminal permission",
      });
    case "ptyAuth":
      return t("inlineLive.statusPtyAuth", { defaultValue: "Waiting for terminal sign-in" });
    case "ptyQuestion":
      return t("inlineLive.statusPtyQuestion", { defaultValue: "Waiting for terminal input" });
    case "ptyWorking":
      return t("inlineLive.statusPtyWorking", { defaultValue: "Working" });
    case "working":
    default:
      return t("inlineLive.statusWorking", { defaultValue: "Working" });
  }
}

/**
 * 退出防闪缓冲：
 * - 出现时 0ms 立即展示；
 * - 成员升级进入消息流（`streamActorIds`）时 0ms 立即让出，绝不出现双影；
 * - 短暂空窗（如工具切换间隙闪回 idle）保留 400ms 缓冲，确认结束后再平滑淡出卸载。
 */
function useStabilizedWaitingTurns(
  turns: readonly InlineLiveActorTurn[],
  streamActorIds: ReadonlySet<string>,
  graceMs = EXIT_GRACE_MS,
): { renderedTurns: readonly InlineLiveActorTurn[]; leaving: boolean } {
  const [renderedTurns, setRenderedTurns] = useState<readonly InlineLiveActorTurn[]>(turns);
  const [leaving, setLeaving] = useState(false);
  const renderedRef = useRef<readonly InlineLiveActorTurn[]>(turns);
  const graceTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimers = () => {
      if (graceTimerRef.current !== null) {
        window.clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }
    };
    clearTimers();

    if (turns.length > 0) {
      renderedRef.current = turns;
      setRenderedTurns(turns);
      setLeaving(false);
      return clearTimers;
    }

    const prevTurns = renderedRef.current;
    if (prevTurns.length === 0) return clearTimers;

    // 任意原等待成员已进入消息流，立即让出悬浮条避免同一成员双影。
    const handedOffToStream = prevTurns.some((turn) => streamActorIds.has(turn.actorId));
    if (handedOffToStream) {
      renderedRef.current = EMPTY_TURNS;
      setRenderedTurns(EMPTY_TURNS);
      setLeaving(false);
      return clearTimers;
    }

    graceTimerRef.current = window.setTimeout(() => {
      graceTimerRef.current = null;
      setLeaving(true);
      unmountTimerRef.current = window.setTimeout(() => {
        unmountTimerRef.current = null;
        renderedRef.current = EMPTY_TURNS;
        setRenderedTurns(EMPTY_TURNS);
        setLeaving(false);
      }, EXIT_ANIMATION_MS);
    }, graceMs);

    return clearTimers;
  }, [graceMs, streamActorIds, turns]);

  return { renderedTurns, leaving };
}

type InlineLiveWaitingBarProps = {
  groupId: string;
  turns: readonly InlineLiveActorTurn[];
  streamActorIds: ReadonlySet<string>;
  isDark: boolean;
  readOnly?: boolean;
  stopControl?: TurnStopControl;
  onOpenRuntimeActor: (actorId: string) => void;
};

/**
 * 悬浮于输入框正上方预留留白区的极简等待态微胶囊：
 * 不参与消息列表文档流，出现、切换与消失全程 0px 抖动。
 */
export const InlineLiveWaitingBar = memo(function InlineLiveWaitingBar({
  groupId,
  turns,
  streamActorIds,
  isDark,
  readOnly,
  stopControl,
  onOpenRuntimeActor,
}: InlineLiveWaitingBarProps) {
  const { t } = useTranslation("chat");
  const { renderedTurns, leaving } = useStabilizedWaitingTurns(turns, streamActorIds);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (renderedTurns.length === 0) {
      setExpanded(false);
    }
  }, [renderedTurns.length]);

  const structuredWaitingIds = useMemo(
    () =>
      readOnly
        ? []
        : turns.filter((turn) => turn.mode === "structured").map((turn) => turn.actorId),
    [readOnly, turns],
  );

  if (renderedTurns.length === 0 && structuredWaitingIds.length === 0) return null;

  const control = !readOnly && turns.length > 0 ? stopControl : undefined;
  const isMulti = renderedTurns.length >= 2;
  const single = renderedTurns[0];
  const hasError = renderedTurns.some((turn) => turn.phase === "error");
  const hasAttention = renderedTurns.some(
    (turn) => turn.phase === "error" || isWaitingAttention(turn),
  );
  const earliestStartedAtMs = renderedTurns.reduce<number | null>((min, turn) => {
    if (turn.startedAtMs === null) return min;
    return min === null ? turn.startedAtMs : Math.min(min, turn.startedAtMs);
  }, null);

  const visibleNames = renderedTurns.slice(0, 2).map((turn) => turn.actorLabel);
  const extraCount = Math.max(0, renderedTurns.length - visibleNames.length);
  const multiLabel =
    extraCount > 0
      ? t("inlineLive.multiWorkingMore", {
          names: visibleNames.join("、"),
          count: renderedTurns.length,
          defaultValue: `${visibleNames.join(", ")} +${extraCount} working`,
        })
      : t("inlineLive.multiWorking", {
          names: visibleNames.join("、"),
          count: renderedTurns.length,
          defaultValue: `${visibleNames.join(", ")} working`,
        });

  const rhythmBars = (
    <span
      aria-hidden="true"
      className={classNames(
        "inline-flex h-3 shrink-0 items-center gap-[2px]",
        hasError
          ? "text-rose-500/85 dark:text-rose-400/85"
          : hasAttention
            ? "workbench-rhythm-live text-amber-600/85 dark:text-amber-400/85"
            : "workbench-rhythm-bars workbench-rhythm-live",
      )}
    >
      {RHYTHM_BAR_HEIGHTS.map((h, index) => (
        <i
          key={index}
          className="block w-[2px] rounded-full bg-current"
          style={{ height: `${h}px` }}
        />
      ))}
    </span>
  );

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-1.5 z-30 px-3 sm:px-4"
      data-inline-live-waiting-bar
      aria-live="polite"
    >
      <div className="chat-reading-width relative flex min-w-0 flex-col items-start gap-1.5 pr-12">
        {/* 结构化等待态若弹出权限审批卡片，向上悬浮承接且平时占 0px */}
        {structuredWaitingIds.length > 0 ? (
          <div className="pointer-events-auto w-full max-w-xl drop-shadow-lg empty:hidden">
            {structuredWaitingIds.map((actorId) => (
              <ActorAcpControls
                key={actorId}
                groupId={groupId}
                actorId={actorId}
                visible
                readOnly={readOnly}
                permissionsOnly
              />
            ))}
          </div>
        ) : null}

        {renderedTurns.length > 0 ? (
          <div
            data-inline-live-waiting-pill
            data-leaving={leaving ? "true" : undefined}
            className={classNames(
              "pointer-events-auto relative max-w-full transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
              leaving
                ? "translate-y-1 opacity-0"
                : "translate-y-0 opacity-100 animate-in fade-in-0 slide-in-from-bottom-1 duration-200",
            )}
          >
            {/* 多成员展开卡片：向上浮出，绝不推挤消息流（去掉高频区 backdrop-blur-xl 降低 GPU 重采样） */}
            {isMulti && expanded ? (
              <div
                className="absolute bottom-full left-0 mb-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-black/[0.08] bg-[var(--color-bg-elevated)] p-2 shadow-[0_10px_28px_-8px_rgba(0,0,0,0.22)] dark:border-white/[0.1] dark:shadow-[0_14px_36px_-8px_rgba(0,0,0,0.68)]"
                data-inline-live-waiting-popover
              >
                <ul className="space-y-1">
                  {renderedTurns.map((turn) => {
                    const badge = normalizeAvatarBadge(turn.avatarBadge);
                    const turnError = turn.phase === "error";
                    const turnAttention = isWaitingAttention(turn);
                    return (
                      <li
                        key={turn.actorId}
                        data-inline-live-waiting-actor={turn.actorId}
                        className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-[12px] leading-4"
                      >
                        <ActorAvatar
                          avatarUrl={turn.avatarUrl || undefined}
                          avatarBadge={badge || undefined}
                          runtime={turn.runtime || undefined}
                          title={turn.actorLabel}
                          isDark={isDark}
                          sizeClassName="h-4 w-4"
                          textClassName="text-[9px]"
                          className="shrink-0 rounded-[4px]"
                        />
                        <span className="max-w-[40%] truncate font-medium text-[var(--color-text-primary)]">
                          {turn.actorLabel}
                        </span>
                        <span
                          className={classNames(
                            "min-w-0 truncate text-[11.5px]",
                            turnError
                              ? "text-rose-600 dark:text-rose-400"
                              : turnAttention
                                ? "text-amber-700 dark:text-amber-300"
                                : "text-[var(--color-text-tertiary)]",
                          )}
                        >
                          {waitingStatusText(turn, t)}
                        </span>
                        <LiveElapsedTimer
                          startedAtMs={turn.startedAtMs}
                          format={formatElapsedSeconds}
                          className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]"
                        />
                        <LiveHeartbeatBadge
                          startedAtMs={turn.startedAtMs}
                          lastActivityAtMs={turn.lastActivityAtMs}
                          phase={turn.phase}
                          compact
                        />
                        <InlineTurnStopButton turn={turn} control={control} compact />
                        {turn.needsTerminalFallback ? (
                          <button
                            type="button"
                            onClick={() => onOpenRuntimeActor(turn.actorId)}
                            data-inline-live-terminal-btn
                            className="ml-auto inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-black/[0.08] bg-black/[0.03] px-1.5 text-[10.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] dark:border-white/[0.1] dark:bg-white/[0.04]"
                          >
                            <Terminal className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                            <span>
                              {t("inlineLive.openTerminal", { defaultValue: "Open terminal" })}
                            </span>
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <div className="inline-flex h-7 max-w-full items-center gap-2 rounded-full border border-black/[0.08] bg-[var(--color-chat-bg)] px-2.5 text-[12px] leading-4 shadow-[0_2px_10px_-3px_rgba(0,0,0,0.12)] dark:border-white/[0.1] dark:shadow-[0_4px_14px_-4px_rgba(0,0,0,0.45)]">
              {isMulti ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((prev) => !prev)}
                  data-inline-live-waiting-toggle
                  className="inline-flex min-w-0 items-center gap-2 text-left text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
                >
                  {rhythmBars}
                  <span className="flex shrink-0 items-center -space-x-1">
                    {renderedTurns.slice(0, 3).map((turn) => (
                      <ActorAvatar
                        key={turn.actorId}
                        avatarUrl={turn.avatarUrl || undefined}
                        avatarBadge={normalizeAvatarBadge(turn.avatarBadge) || undefined}
                        runtime={turn.runtime || undefined}
                        title={turn.actorLabel}
                        isDark={isDark}
                        sizeClassName="h-4 w-4"
                        textClassName="text-[9px]"
                        className="rounded-full ring-1 ring-[var(--color-bg-primary)]"
                      />
                    ))}
                  </span>
                  <span className="min-w-0 truncate font-medium text-[var(--color-text-primary)]">
                    {multiLabel}
                  </span>
                  <LiveElapsedTimer
                    startedAtMs={earliestStartedAtMs}
                    format={formatElapsedSeconds}
                    className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]"
                  />
                  {expanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                  ) : (
                    <ChevronUp className="h-3 w-3 shrink-0 opacity-70" />
                  )}
                </button>
              ) : (
                <div
                  className="inline-flex min-w-0 items-center gap-2"
                  data-inline-live-waiting-actor={single.actorId}
                >
                  <ActorAvatar
                    avatarUrl={single.avatarUrl || undefined}
                    avatarBadge={normalizeAvatarBadge(single.avatarBadge) || undefined}
                    runtime={single.runtime || undefined}
                    title={single.actorLabel}
                    isDark={isDark}
                    sizeClassName="h-4 w-4"
                    textClassName="text-[9px]"
                    className="shrink-0 rounded-full"
                  />
                  {rhythmBars}
                  <span className="max-w-[40%] truncate font-medium text-[var(--color-text-primary)]">
                    {single.actorLabel}
                  </span>
                  <span
                    className={classNames(
                      "min-w-0 truncate",
                      single.phase === "error"
                        ? "text-rose-600 dark:text-rose-400"
                        : isWaitingAttention(single)
                          ? "font-medium text-amber-700 dark:text-amber-300"
                          : "text-[var(--color-text-secondary)]",
                    )}
                  >
                    {waitingStatusText(single, t)}
                  </span>
                  <LiveElapsedTimer
                    startedAtMs={earliestStartedAtMs}
                    format={formatElapsedSeconds}
                    prefix="· "
                    className="shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]"
                  />
                  <LiveHeartbeatBadge
                    startedAtMs={single.startedAtMs}
                    lastActivityAtMs={single.lastActivityAtMs}
                    phase={single.phase}
                    compact
                  />
                  <InlineTurnStopButton turn={single} control={control} compact />
                  {single.needsTerminalFallback ? (
                    <button
                      type="button"
                      onClick={() => onOpenRuntimeActor(single.actorId)}
                      data-inline-live-terminal-btn
                      className={classNames(
                        "inline-flex h-5 shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10.5px] font-medium leading-none transition-colors",
                        single.phase === "error"
                          ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:text-rose-300"
                          : isWaitingAttention(single)
                            ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:text-amber-300"
                            : "border-black/[0.08] bg-black/[0.03] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] dark:border-white/[0.1] dark:bg-white/[0.04]",
                      )}
                    >
                      <Terminal className="h-2.5 w-2.5 shrink-0" strokeWidth={1.8} />
                      <span>{t("inlineLive.openTerminal", { defaultValue: "Open terminal" })}</span>
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
});
