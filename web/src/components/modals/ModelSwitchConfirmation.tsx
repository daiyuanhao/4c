import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";

export function ModelSwitchConfirmation({
  memberName,
  saving,
  onCancel,
  onConfirm,
}: {
  /** Omitted for Chet, where queued work may also be discarded. */
  memberName?: string;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("actors");
  return (
    <div
      data-composer-model-busy-confirm
      className="mt-2.5 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-[var(--color-text-primary)]"
    >
      <p role="alert" className="leading-relaxed [overflow-wrap:anywhere]">
        {memberName
          ? t("runtimeModelBusy", { name: memberName })
          : t("modals:codexVoiceAnalystSettingsDiscardConfirm")}
      </p>
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          {t("common:cancel")}
        </Button>
        <Button type="button" variant="destructive" size="sm" disabled={saving} onClick={onConfirm}>
          {saving ? t("common:loading") : t("runtimeModelInterrupt")}
        </Button>
      </div>
    </div>
  );
}
