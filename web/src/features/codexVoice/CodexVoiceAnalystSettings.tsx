import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { StructuredRuntimeSettingsFields } from "../../components/modals/StructuredRuntimeSettingsFields";
import { SettingsSaveBar } from "../../components/modals/settings/SettingsKit";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../components/ui/dialog";
import { ChetConfirmationTerminal } from "../chet/ChetConfirmationTerminal";
import { useChetName } from "../chet/chetScope";
import { RUNTIME_INFO } from "../../types";
import { voiceRuntimeMode } from "../voice/voiceRuntimeOptions";
import { VoiceRuntimeProfileActions } from "../voice/VoiceRuntimeProfileActions";
import { useCodexVoiceAnalystSettings } from "./useCodexVoiceAnalystSettings";
import type { CodexVoiceSessionController } from "./useCodexVoiceSessionController";

// A wrapped save bar can cover the newly opened fields on a narrow screen.
function revealAdvanced(panel: HTMLDivElement | null) {
  panel?.scrollIntoView?.({ block: "nearest" });
}

export function CodexVoiceAnalystSettings({
  active,
  controller,
}: {
  active: boolean;
  controller: CodexVoiceSessionController;
}) {
  const form = useCodexVoiceAnalystSettings(active, controller);
  return <CodexVoiceAnalystSettingsFields form={form} controller={controller} />;
}

export function CodexVoiceAnalystSettingsFields({
  controller,
  form,
  onProfileEditingChange,
  onSaved,
}: {
  form: ReturnType<typeof useCodexVoiceAnalystSettings>;
  controller: CodexVoiceSessionController;
  onProfileEditingChange?: (editing: boolean) => void;
  /** 保存（含保存并重启）成功后回调，供外层弹窗自动收起。 */
  onSaved?: () => void;
}) {
  const { t } = useTranslation(["modals", "common", "actors"]);
  const name = useChetName();
  const runtime = form.mode === "profile" ? form.selectedProfile?.runtime : form.settings.runtime;
  const structured = runtime && voiceRuntimeMode(runtime) === "structured";
  const review = form.settingsConfirmation;
  const errorRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const error = errorRef.current;
    if (form.error && !error?.closest("details")?.open) {
      error?.scrollIntoView?.({ block: "nearest" });
    }
  }, [form.error, review]);

  const hasStatusNotice =
    !review &&
    Boolean(form.hasChanges || form.error || form.callActive || form.analystBusy || form.saved);
  // The one-off provider prompt is separate from Chet's structured chat.
  // Keep its explanation in the disclosure even while the terminal is hidden.
  const advanced =
    structured || review
      ? {
          notice: review ? (
            <span
              ref={errorRef}
              role="alert"
              className="mt-1 block scroll-mb-32 text-xs leading-5 font-normal text-amber-700 sm:scroll-mb-20 dark:text-amber-300"
            >
              {form.error}
            </span>
          ) : null,
          content: (
            <div
              key={review}
              ref={revealAdvanced}
              className="mb-4 scroll-mb-32 space-y-3 sm:scroll-mb-20"
            >
              {structured && (
                <dl className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
                  <dt className="font-medium text-[var(--color-text-muted)]">
                    {t("actors:structuredMode.label", {
                      runtime: RUNTIME_INFO[runtime]?.label || runtime,
                    })}
                  </dt>
                  <dd className="text-[var(--color-text-secondary)]">
                    {t("actors:structuredMode.option")}
                  </dd>
                </dl>
              )}
              {review && (
                <div className="h-[min(22rem,50dvh)] min-h-48 overflow-hidden rounded-lg border border-[var(--glass-border-subtle)]">
                  <ChetConfirmationTerminal
                    generation={review}
                    isVisible
                    closedHint={t("chet.reviewClaudeClosed")}
                  />
                </div>
              )}
            </div>
          ),
        }
      : undefined;

  return (
    <section
      className="min-w-0 space-y-5"
      aria-busy={form.loading || form.saving || form.profileSaving}
    >
      <StructuredRuntimeSettingsFields form={form} role="chet" hideHeader advanced={advanced} />

      {hasStatusNotice ? (
        <div className="min-w-0 border-t border-[var(--glass-border-subtle)] pt-4 text-xs leading-5 break-words">
          {form.hasChanges ? (
            <p className="mb-1 font-medium text-[var(--color-text-primary)]">
              {t("codexVoiceUnsavedChanges")}
            </p>
          ) : null}
          {form.error ? (
            <span
              ref={errorRef}
              className="block scroll-mb-20 whitespace-pre-line text-rose-500"
              role="alert"
            >
              {form.error}
            </span>
          ) : form.callActive ? (
            <p className="text-amber-700 dark:text-amber-300">
              {t("codexVoiceAnalystSettingsCallActive")}
            </p>
          ) : form.analystBusy ? (
            <p className="text-amber-700 dark:text-amber-300">
              {t("codexVoiceAnalystSettingsWorkActive")}
            </p>
          ) : form.saved ? (
            <p className="text-emerald-600 dark:text-emerald-400" role="status">
              {form.saved}
            </p>
          ) : null}
        </div>
      ) : null}
      {/* A direct child of the whole form, so it stays in view however long the form is. */}
      <SettingsSaveBar
        label={
          controller.analyst
            ? t("codexVoiceAnalystSettingsApplyRestart")
            : t("codexVoiceAnalystSettingsSave")
        }
        busy={form.saving}
        disabled={form.saveDisabled}
        onSave={() => {
          void form.save().then((ok) => {
            if (ok) onSaved?.();
          });
        }}
        actions={
          <>
            {form.hasChanges ? (
              <Button
                type="button"
                variant="ghost"
                className="px-1 sm:px-2"
                disabled={form.editingDisabled}
                onClick={form.discard}
              >
                {t("codexVoiceDiscardChanges")}
              </Button>
            ) : null}
            <VoiceRuntimeProfileActions
              form={form}
              name={name}
              onEditingChange={onProfileEditingChange}
            />
          </>
        }
      />
      {form.pendingConfirmation ? (
        <Dialog open onOpenChange={(open) => !open && form.cancelPending()}>
          <DialogContent className="max-w-md gap-4 p-5" data-chet-save-confirm>
            <DialogTitle className="pr-8">{t("codexVoiceAnalystSettingsApplyRestart")}</DialogTitle>
            <DialogDescription className="leading-relaxed text-[var(--color-text-secondary)]">
              {form.pendingConfirmation.message}
            </DialogDescription>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={form.cancelPending}>
                {t("common:cancel")}
              </Button>
              <Button
                type="button"
                variant={form.pendingConfirmation.destructive ? "destructive" : "default"}
                onClick={form.confirmPending}
              >
                {t("codexVoiceAnalystSettingsApplyRestart")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
