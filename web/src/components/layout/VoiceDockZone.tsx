import { useTranslation } from "react-i18next";
import type { CodexVoiceSessionController } from "../../features/codexVoice/useCodexVoiceSessionController";
import { useVoiceCallLabels } from "../../features/codexVoice/useVoiceCallLabels";
import { VoiceCallMark } from "../../features/codexVoice/voiceCallMark";
import { VoiceMuteKey } from "../../features/codexVoice/VoiceMuteKey";
import { voiceTargetParts, type VoiceCallState } from "../../features/codexVoice/voiceCallView";
import { classNames } from "../../utils/classNames";
import { framedTouchIconKey, framedTouchKeyGap } from "../ui/toolbarKey";
import { StopIcon } from "../Icons";

const CARD_SURFACE: Record<VoiceCallState, string> = {
  // At rest the key is as frameless as Chet's beside it; a subtle frame appears with a call state.
  idle: "border-transparent",
  failed:
    "border-amber-600/35 bg-amber-500/[0.06] hover:bg-amber-500/[0.1] dark:border-amber-400/30 dark:bg-amber-400/[0.08] dark:hover:bg-amber-400/[0.12]",
  connecting: "border-dashed border-[var(--glass-border)] bg-[var(--glass-tab-bg)]/50",
  listening:
    "border-emerald-700/35 bg-emerald-500/[0.06] dark:border-emerald-400/30 dark:bg-emerald-400/[0.08]",
  speaking:
    "border-emerald-700/35 bg-emerald-500/[0.06] dark:border-emerald-400/30 dark:bg-emerald-400/[0.08]",
  switching:
    "border-dashed border-amber-600/35 bg-amber-500/[0.06] dark:border-amber-400/30 dark:bg-amber-400/[0.08]",
  elsewhere: "border-dashed border-[var(--glass-border)] bg-[var(--glass-tab-bg)]/50",
  attention:
    "border-amber-600/40 bg-amber-500/[0.07] dark:border-amber-400/35 dark:bg-amber-400/[0.09]",
  stopping: "border-[var(--glass-border)] bg-[var(--glass-tab-bg)]/50",
};

// 面板已打开展示报错详情时，左下角入口退居承接态，避免与面板顶部错误条双重高亮抢视觉焦点。
const FAILED_OPEN_SURFACE =
  "border-[var(--glass-border)] bg-[var(--glass-tab-bg)] hover:bg-[var(--glass-tab-bg-hover)]";

/**
 * The realtime voice's half of the sidebar's tool row, the one desktop entry to the call. Idle,
 * it is a named key; in a call, a card with who the voice talks to, the Group, the microphone
 * key and an end key.
 * The key or the card opens the call panel; listening and speaking show in the mark, with the
 * words in the tooltip.
 */
export function VoiceDockZone({
  controller,
  variant = "row",
  panelOpen = false,
  onOpenPanel,
}: {
  controller: CodexVoiceSessionController;
  variant?: "row" | "collapsed";
  /** 面板已打开时，失败态卡片主动弱化边框与高亮色，让视线集中在面板错误详情上。 */
  panelOpen?: boolean;
  onOpenPanel: () => void;
}) {
  const { t } = useTranslation("chat");
  const { state, phaseLabel, stateLabel, targetLabel, openLabel, entryShortLabel, stopLabel } =
    useVoiceCallLabels(controller);
  const { name, group } = voiceTargetParts(controller.target);
  const engaged = controller.isEngaged;
  const mutedFailedCard = state === "failed" && panelOpen;
  const surfaceClass = mutedFailedCard ? FAILED_OPEN_SURFACE : CARD_SURFACE[state];
  const tooltip = engaged ? [targetLabel, stateLabel].join(" · ") : openLabel;
  const endKey = (big: boolean) => (
    <button
      type="button"
      onClick={() => void controller.disconnect()}
      disabled={controller.phase === "stopping"}
      aria-label={stopLabel}
      title={stopLabel}
      data-voice-end-call
      className={classNames(
        "flex flex-none items-center justify-center rounded-lg border border-rose-600/35 bg-rose-500/[0.06] text-rose-600 outline-none transition-colors hover:bg-rose-500/15 focus-visible:ring-2 focus-visible:ring-[var(--color-accent-primary)] disabled:opacity-50 dark:border-rose-400/30 dark:bg-rose-400/[0.08] dark:text-rose-400 dark:hover:bg-rose-400/15",
        big ? "h-11 w-11" : classNames("h-8 w-8", framedTouchIconKey),
      )}
    >
      <StopIcon size={big ? 16 : 14} aria-hidden="true" />
    </button>
  );
  // The call's state for screen readers, now that it no longer lives in Chet's console.
  const live = (
    <span className="sr-only" aria-live="polite" aria-atomic="true">
      {engaged ? stateLabel : ""}
    </span>
  );

  if (variant === "collapsed") {
    return (
      <div
        className="flex flex-col items-center gap-1.5"
        data-voice-dock-zone={state}
        data-voice-panel-open={panelOpen ? "true" : undefined}
      >
        <button
          type="button"
          onClick={onOpenPanel}
          aria-label={openLabel}
          title={tooltip}
          data-voice-entry
          className={classNames(
            "flex h-11 w-11 items-center justify-center rounded-lg border outline-none transition-colors hover:bg-[var(--glass-tab-bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-primary)]",
            surfaceClass,
          )}
        >
          <VoiceCallMark state={state} size={18} silent={controller.playbackBlocked} />
        </button>
        {engaged ? <VoiceMuteKey controller={controller} big /> : null}
        {engaged ? endKey(true) : null}
        {live}
      </div>
    );
  }

  if (!engaged && state !== "failed") {
    return (
      <div className="flex min-w-0 flex-1" data-voice-dock-zone="idle">
        <button
          type="button"
          onClick={onOpenPanel}
          aria-label={openLabel}
          title={openLabel}
          data-voice-entry
          // Full-width left-aligned row matching sidebar items above without leaving half a row empty.
          className={classNames(
            "flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left text-xs font-semibold text-[var(--color-text-primary)] outline-none transition-colors hover:bg-[var(--glass-tab-bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-primary)]",
            panelOpen && "bg-[var(--glass-tab-bg)]",
          )}
        >
          <VoiceCallMark state="idle" size={18} />
          <span className="truncate">{entryShortLabel}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-voice-dock-zone={state}
      data-voice-panel-open={panelOpen ? "true" : undefined}
      className={classNames(
        // On touch screens the end key's padded touch area must stop short of the sidebar's
        // resize handle, which reaches 8px into the row from the sidebar's edge.
        "flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border transition-colors",
        engaged ? "py-1 pl-2.5 pr-1.5 pointer-coarse:pr-3" : "px-2.5 py-1.5",
        framedTouchKeyGap,
        surfaceClass,
      )}
    >
      <button
        type="button"
        onClick={onOpenPanel}
        aria-label={openLabel}
        title={tooltip}
        data-voice-entry
        className="touch-shrink-key flex min-w-0 flex-1 items-center gap-2 self-stretch text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-primary)]"
      >
        {/* Beside the microphone key, a live call needs no mark: the green frame already says
            so, and the space goes to the name. Other states keep theirs. */}
        {controller.owned && (state === "listening" || state === "speaking") ? null : (
          <VoiceCallMark
            state={state}
            silent={controller.playbackBlocked}
            className={mutedFailedCard ? "opacity-70" : undefined}
          />
        )}
        {state === "failed" ? (
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-xs font-semibold text-[var(--color-text-primary)]">
              {t("voiceCall.failed")}
            </span>
            <span
              className={classNames(
                "block truncate text-[11px]",
                mutedFailedCard
                  ? "text-[var(--color-text-tertiary)]"
                  : "text-amber-700/90 dark:text-amber-300/90",
              )}
            >
              {t("voiceCall.failedOpen")}
            </span>
          </span>
        ) : (
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-xs font-semibold text-[var(--color-text-primary)]">
              {name}
            </span>
            <span className="block truncate text-[11px] text-[var(--color-text-muted)]">
              {state === "connecting" || state === "stopping" ? phaseLabel : group || stateLabel}
            </span>
          </span>
        )}
      </button>
      {engaged ? <VoiceMuteKey controller={controller} /> : null}
      {engaged ? endKey(false) : null}
      {live}
    </div>
  );
}
