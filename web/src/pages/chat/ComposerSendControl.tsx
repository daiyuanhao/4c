import { memo } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpIcon, SendIcon, StopIcon } from "../../components/Icons";
import { Button } from "../../components/ui/button";
import { LcdSpinner } from "../../components/LcdSpinner";
import { preserveComposerFocusOnSend } from "./composerSendFocus";

export const ComposerSendControl = memo(function ComposerSendControl({
  onSend,
  wakeOnSend = false,
  onStopUploadWaiting,
  onStopActiveTurn,
  canStopActiveTurn = false,
  stoppingActiveTurn = false,
  busy,
  canSend,
  title,
}: {
  onSend: () => void;
  wakeOnSend?: boolean;
  onStopUploadWaiting?: () => void;
  onStopActiveTurn?: () => void;
  canStopActiveTurn?: boolean;
  stoppingActiveTurn?: boolean;
  busy: boolean;
  canSend: boolean;
  title: string;
}) {
  const { t } = useTranslation("chat");
  const sendIcon = (
    <>
      <SendIcon data-composer-send-icon="classic" size={14} strokeWidth={1.25} />
      <ArrowUpIcon data-composer-send-icon="preview" size={15} strokeWidth={2.2} />
    </>
  );
  const showStopPrimary = !canSend && !busy && canStopActiveTurn && Boolean(onStopActiveTurn);
  const emphasizePrimary = canSend && !busy;
  const showWakeLabel = wakeOnSend && !busy;
  return (
    <div
      data-composer-send-control
      className={`flex shrink-0 items-stretch rounded-full transition-colors ${
        emphasizePrimary || showStopPrimary ? "" : "bg-[var(--glass-tab-bg)]"
      }`}
    >
      {onStopUploadWaiting && (
        <Button
          variant="ghost"
          className="!h-9 !min-h-9 !w-9 !min-w-9 rounded-full px-0 @min-[600px]/composer:!h-8 @min-[600px]/composer:!min-h-8 @min-[600px]/composer:!w-8 @min-[600px]/composer:!min-w-8"
          onClick={onStopUploadWaiting}
          aria-label={t("stopUploadWaiting")}
          title={t("stopUploadWaiting")}
        >
          <StopIcon size={14} strokeWidth={1.25} />
        </Button>
      )}
      {showStopPrimary ? (
        <Button
          variant="default"
          data-composer-stop-primary
          disabled={stoppingActiveTurn}
          className="!h-9 !min-h-9 !w-9 !min-w-9 rounded-full px-0 text-xs shadow-none @min-[600px]/composer:!h-8 @min-[600px]/composer:!min-h-8 @min-[600px]/composer:!w-auto @min-[600px]/composer:!min-w-9 @min-[600px]/composer:px-3"
          onClick={onStopActiveTurn}
          aria-label={t("stopActiveTurn", { defaultValue: "停止当前执行" })}
          title={t("stopActiveTurn", { defaultValue: "停止当前执行" })}
        >
          {stoppingActiveTurn ? (
            <LcdSpinner className="h-4 w-4">
              <StopIcon size={12} strokeWidth={1.5} />
            </LcdSpinner>
          ) : (
            <StopIcon size={12} strokeWidth={1.5} />
          )}
          <span
            data-composer-stop-label
            className="hidden max-w-28 truncate @min-[600px]/composer:inline"
          >
            {t("stopAction", { defaultValue: "停止" })}
          </span>
        </Button>
      ) : (
        <Button
          variant={emphasizePrimary ? "default" : "ghost"}
          data-composer-send-primary
          onPointerDown={preserveComposerFocusOnSend}
          data-can-send={emphasizePrimary ? "true" : undefined}
          data-busy={busy ? "" : undefined}
          className={`!h-9 !min-h-9 !min-w-9 rounded-full text-xs shadow-none ${showWakeLabel ? "!w-auto px-3" : "!w-9 px-0"} @min-[600px]/composer:!h-8 @min-[600px]/composer:!min-h-8 @min-[600px]/composer:!w-auto @min-[600px]/composer:!min-w-9 @min-[600px]/composer:px-3 ${
            emphasizePrimary
              ? "hover:brightness-100 hover:bg-[color-mix(in_srgb,var(--primary)_86%,var(--primary-foreground))] active:bg-[color-mix(in_srgb,var(--primary)_94%,var(--primary-foreground))] dark:hover:bg-[color-mix(in_srgb,var(--primary)_55%,white)] dark:active:bg-[color-mix(in_srgb,var(--primary)_90%,black)]"
              : ""
          }`}
          onClick={onSend}
          disabled={busy || !canSend}
          aria-label={busy ? t("sending") : t(wakeOnSend ? "workView.wakeAndSend" : "sendMessage")}
          title={busy ? t("sending") : title}
        >
          {busy ? <LcdSpinner className="h-4 w-4">{sendIcon}</LcdSpinner> : sendIcon}
          <span
            data-composer-send-label
            className={`max-w-28 truncate ${showWakeLabel ? "inline" : "hidden @min-[600px]/composer:inline"}`}
          >
            {t(showWakeLabel ? "workView.wakeAndSend" : "modeSend")}
          </span>
        </Button>
      )}
    </div>
  );
});
