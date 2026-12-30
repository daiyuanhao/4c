import { lazy, memo, Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDownIcon, MicrophoneIcon, VoiceMoreIcon } from "../../components/Icons";
import { Button } from "../../components/ui/button";
import { classNames } from "../../utils/classNames";
import { recoverDynamicImportError } from "../../utils/vitePreloadRecovery";
import { reloadForNewBuild, reloadPage } from "../../features/connect/reloadPage";
import type {
  VoiceSecretaryCaptureMode,
  VoiceSecretaryComposerControlProps,
  VoiceSecretaryInitialAction,
} from "./VoiceSecretaryComposerControl";

function hasPendingVoiceAskNotice(groupId: string): boolean {
  const gid = String(groupId || "").trim();
  if (!gid || typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(`cccc_voice_ask_notice:${encodeURIComponent(gid)}`);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { requestId?: unknown; hidden?: unknown } | null;
    return (
      typeof parsed?.requestId === "string" &&
      parsed.requestId.trim().length > 0 &&
      parsed.hidden !== true
    );
  } catch {
    return false;
  }
}

function VoiceSecretaryLoadFailure(props: VoiceSecretaryComposerControlProps) {
  const { t } = useTranslation("chat");
  const assistantRow = props.variant === "assistantRow";
  const label = t("voiceSecretaryLoadFailed", {
    defaultValue: "Voice controls failed to load. Reload the page to retry.",
  });
  return (
    <button
      type="button"
      className={classNames(
        "glass-btn inline-flex items-center justify-center rounded-lg text-[var(--color-accent-danger)] transition-colors",
        assistantRow ? "h-11 w-24 gap-1.5 text-[11px] font-semibold sm:h-9" : "h-11 w-11",
      )}
      aria-label={label}
      title={label}
      onClick={reloadPage}
    >
      <MicrophoneIcon size={15} aria-hidden="true" />
      {assistantRow ? t("voiceSecretaryReloadShort", { defaultValue: "Reload" }) : null}
    </button>
  );
}

let voiceModulePromise: Promise<{
  default: typeof import("./VoiceSecretaryComposerControl").VoiceSecretaryComposerControl;
}> | null = null;

function loadVoiceSecretaryComposerControl() {
  if (!voiceModulePromise) {
    voiceModulePromise = import("./VoiceSecretaryComposerControl")
      .then((module) => ({ default: module.VoiceSecretaryComposerControl }))
      .catch((error) => {
        voiceModulePromise = null;
        const recovered = recoverDynamicImportError(error, reloadForNewBuild);
        if (!recovered) throw error;
        return { default: VoiceSecretaryLoadFailure };
      });
  }
  return voiceModulePromise;
}

const VoiceSecretaryComposerControl = lazy(loadVoiceSecretaryComposerControl);

export type { VoiceSecretaryCaptureMode };

export const LazyVoiceSecretaryComposerControl = memo(function LazyVoiceSecretaryComposerControl(
  props: VoiceSecretaryComposerControlProps,
) {
  const { t } = useTranslation("chat");
  const assistantRow = props.variant === "assistantRow";
  const controlDisabled = Boolean(props.disabled);
  const [activated, setActivated] = useState(
    () => Boolean(props.initiallyOpen) || hasPendingVoiceAskNotice(props.selectedGroupId),
  );
  const [pendingAction, setPendingAction] = useState<VoiceSecretaryInitialAction | undefined>(
    undefined,
  );

  useEffect(() => {
    if (activated) return;
    if (props.initiallyOpen || hasPendingVoiceAskNotice(props.selectedGroupId)) {
      setActivated(true);
    }
  }, [activated, props.initiallyOpen, props.selectedGroupId]);

  const warmVoiceModule = useCallback(() => {
    if (controlDisabled || activated) return;
    void loadVoiceSecretaryComposerControl();
  }, [activated, controlDisabled]);

  const activateWith = useCallback(
    (action: VoiceSecretaryInitialAction) => {
      if (controlDisabled) return;
      setPendingAction(action);
      setActivated(true);
    },
    [controlDisabled],
  );

  const clearPendingAction = useCallback(() => {
    setPendingAction(undefined);
  }, []);

  if (!activated) {
    const captureMode = props.captureMode ?? "prompt";
    const recordLabel =
      captureMode === "document"
        ? t("voiceSecretaryStartDocument", { defaultValue: "Start voice dictation" })
        : t("voiceSecretaryStartPrompt", { defaultValue: "Start voice prompt" });
    const modeLabel =
      captureMode === "document"
        ? t("voiceSecretaryModeDocument", { defaultValue: "Notes" })
        : t("voiceSecretaryModePrompt", { defaultValue: "Prompt" });
    const optionsLabel = t("voiceSecretaryMobileOptions", { defaultValue: "Voice options" });
    const openLabel = t("voiceSecretaryOpen", { defaultValue: "Open Voice Secretary" });

    if (assistantRow) {
      return (
        <div
          className="relative inline-flex max-w-full flex-col items-start gap-1"
          onPointerEnter={warmVoiceModule}
          onFocus={warmVoiceModule}
        >
          <div
            data-voice-assistant-row-control
            className="inline-flex h-8 min-w-0 max-w-full shrink items-center gap-0.5 rounded-full border border-transparent bg-transparent transition-colors @min-[600px]/composer:h-8 @min-[600px]/composer:shrink-0 @min-[600px]/composer:p-0"
            role="group"
            aria-label={t("voiceSecretaryTitle", { defaultValue: "Voice Secretary" })}
          >
            <button
              type="button"
              data-voice-row-record
              className={classNames(
                "relative inline-flex h-8 w-8 !min-h-8 !min-w-8 shrink-0 items-center justify-center rounded-full transition-colors after:absolute after:-inset-1.5 after:content-[''] disabled:cursor-not-allowed disabled:opacity-50 @min-[600px]/composer:h-8 @min-[600px]/composer:w-8 @min-[600px]/composer:after:inset-0",
                props.isDark
                  ? "text-[var(--color-text-secondary)] hover:bg-white/10 hover:text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:bg-black/5 hover:text-gray-900",
              )}
              disabled={controlDisabled}
              aria-pressed={false}
              aria-label={recordLabel}
              title={`${recordLabel} · ${modeLabel}`}
              onClick={(event) => {
                event.preventDefault();
                activateWith("record");
              }}
              onContextMenu={(event) => {
                if (controlDisabled) return;
                event.preventDefault();
                activateWith("menu");
              }}
            >
              <MicrophoneIcon size={16} aria-hidden="true" />
            </button>
            <div className="flex" data-voice-row-more>
              <Button
                type="button"
                variant="ghost"
                size="iconTouch"
                className="relative !h-8 !w-6 !min-h-8 !min-w-6 rounded-full text-[var(--color-text-muted)] after:absolute after:-inset-y-1.5 after:-inset-x-1 after:content-[''] hover:text-[var(--color-text-primary)] @min-[600px]/composer:!h-8 @min-[600px]/composer:!w-5 @min-[600px]/composer:!min-w-5 @min-[600px]/composer:after:inset-0"
                disabled={controlDisabled}
                aria-label={optionsLabel}
                title={optionsLabel}
                onClick={() => activateWith("menu")}
              >
                <VoiceMoreIcon
                  size={15}
                  className="@min-[600px]/composer:hidden"
                  aria-hidden="true"
                />
                <ChevronDownIcon
                  size={13}
                  className="hidden @min-[600px]/composer:block"
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>
        </div>
      );
    }

    const buttonSizePx = props.buttonSizePx ?? 44;
    return (
      <button
        type="button"
        className={classNames(
          props.buttonClassName ||
            classNames(
              "glass-btn flex items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              controlDisabled
                ? "text-[var(--color-text-tertiary)]"
                : props.isDark
                  ? "text-[var(--color-text-secondary)] hover:bg-white/10 hover:text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:bg-black/5 hover:text-gray-800",
            ),
          "relative",
        )}
        style={
          props.buttonClassName
            ? undefined
            : { width: `${buttonSizePx}px`, height: `${buttonSizePx}px` }
        }
        disabled={controlDisabled}
        aria-pressed={false}
        aria-label={openLabel}
        title={openLabel}
        onPointerEnter={warmVoiceModule}
        onFocus={warmVoiceModule}
        onClick={() => activateWith("openPanel")}
      >
        <MicrophoneIcon size={15} className="transition-transform" />
      </button>
    );
  }

  return (
    <Suspense
      fallback={
        <button
          type="button"
          disabled
          aria-label={t("voiceSecretaryInitializing", { defaultValue: "Initializing voice" })}
          className={classNames(
            "glass-btn inline-flex items-center justify-center rounded-lg text-[var(--color-text-secondary)] opacity-60",
            assistantRow ? "h-11 w-24 gap-1.5 text-[11px] font-semibold sm:h-9" : "h-11 w-11",
          )}
        >
          <MicrophoneIcon size={15} aria-hidden="true" />
          {assistantRow ? t("voiceSecretaryInitializingShort", { defaultValue: "Loading" }) : null}
        </button>
      }
    >
      <VoiceSecretaryComposerControl
        {...props}
        initialAction={pendingAction}
        onInitialActionHandled={clearPendingAction}
      />
    </Suspense>
  );
});
