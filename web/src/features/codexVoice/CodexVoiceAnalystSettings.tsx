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
import { VoiceRuntimeProfileActions } from "../voice/VoiceRuntimeProfileActions";
import { useCodexVoiceAnalystSettings } from "./useCodexVoiceAnalystSettings";
import type { CodexVoiceSessionController } from "./useCodexVoiceSessionController";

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
  const { t } = useTranslation(["modals", "common"]);
  const name = useChetName();
  // A refused save explains itself under the fields; bring it above the sticky save bar.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (form.error)
      errorRef.current?.scrollIntoView?.({
        block: form.settingsConfirmation ? "start" : "nearest",
      });
  }, [form.error, form.settingsConfirmation]);

  const hasStatusNotice = Boolean(
    form.hasChanges || form.error || form.callActive || form.analystBusy || form.saved,
  );

  return (
    <section
      className="min-w-0 space-y-5"
      aria-busy={form.loading || form.saving || form.profileSaving}
    >
      <StructuredRuntimeSettingsFields form={form} role="chet" hideHeader />

      {hasStatusNotice ? (
        <div className="min-w-0 border-t border-[var(--glass-border-subtle)] pt-4 text-xs leading-5 break-words">
          {form.hasChanges ? (
            <p className="mb-1 font-medium text-[var(--color-text-primary)]">
              {t("codexVoiceUnsavedChanges")}
            </p>
          ) : null}
          {form.error ? (
            <p
              ref={errorRef}
              className={`scroll-mt-4 scroll-mb-20 whitespace-pre-line ${form.settingsConfirmation ? "text-amber-700 dark:text-amber-300" : "text-rose-500"}`}
              role="alert"
            >
              {form.error}
            </p>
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
      {form.settingsConfirmation ? (
        <div className="h-[min(22rem,50dvh)] min-h-48 overflow-hidden rounded-lg border border-[var(--glass-border-subtle)]">
          <ChetConfirmationTerminal
            generation={form.settingsConfirmation}
            isVisible
            closedHint={t("chet.reviewClaudeClosed")}
          />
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
