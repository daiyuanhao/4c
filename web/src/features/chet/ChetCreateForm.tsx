import { useEffect, useId, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { SettingsNotice } from "../../components/modals/settings/SettingsKit";
import { inputClass, labelClass } from "../../components/modals/settings/types";
import { SelectCombobox } from "../../components/SelectCombobox";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { createChet } from "../../services/api/chets";
import { useGroupStore } from "../../stores";
import { useChetsStore } from "../../stores/useChetsStore";
import {
  emptyVoiceAnalystSettings,
  managedAnalystRuntimes,
} from "../codexVoice/codexVoiceAnalystSettingsModel";
import {
  isStructuredRuntimeMissing,
  pickDefaultInstalledStructuredRuntime,
  structuredRuntimeSelectorItems,
  voiceRuntimeMode,
} from "../voice/voiceRuntimeOptions";
import { CHET_NAME_MAX, chetManageErrorText } from "./chetErrors";

/** A new Chet's name and Runtime; the rest is in its settings. */
export function ChetCreateForm({
  defaultRuntime,
  nameRef,
  saving,
  onSavingChange,
  onCancel,
  onCreated,
}: {
  defaultRuntime?: string;
  nameRef?: Ref<HTMLInputElement>;
  /** Held by the dialog around the form, which stays open meanwhile. */
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation(["modals", "actors", "common"]);
  const nameId = useId();
  const refresh = useChetsStore((state) => state.refresh);
  const runtimes = useGroupStore((state) => state.runtimes);
  const detectionStatus = useGroupStore((state) => state.runtimeDetectionStatus);
  const refreshRuntimes = useGroupStore((state) => state.refreshRuntimes);
  useEffect(() => {
    if (detectionStatus === "idle") void refreshRuntimes();
  }, [detectionStatus, refreshRuntimes]);
  const [name, setName] = useState("");
  const [picked, setRuntime] = useState("");
  const candidates = [...managedAnalystRuntimes];
  const runtime =
    picked ||
    pickDefaultInstalledStructuredRuntime(
      candidates,
      defaultRuntime,
      emptyVoiceAnalystSettings.runtime,
      runtimes,
      detectionStatus,
      "chet",
    );
  const selectedMissing = isStructuredRuntimeMissing(runtime, runtimes, detectionStatus, "chet");
  const runtimeItems = structuredRuntimeSelectorItems({
    availableRuntimes: candidates,
    runtimes,
    status: detectionStatus,
    role: "chet",
    value: runtime,
    notDetectedGroup: t("actors:runtimeSwitch.notDetected"),
    retiredOptionLabel: t("actors:runtimeDetection.retiredOption"),
  });
  const [error, setError] = useState("");
  const create = async () => {
    if (saving || !name.trim() || selectedMissing) return;
    onSavingChange(true);
    setError("");
    const { runtime_mode: _defaultMode, ...baseSettings } = emptyVoiceAnalystSettings;
    const runtimeMode = voiceRuntimeMode(runtime);
    const response = await createChet(name.trim(), {
      ...baseSettings,
      runtime,
      ...(runtimeMode ? { runtime_mode: runtimeMode } : {}),
    });
    if (!response.ok) {
      onSavingChange(false);
      setError(chetManageErrorText(t, response.error));
      return;
    }
    await refresh();
    onSavingChange(false);
    onCreated(response.result.chet.id);
  };
  return (
    <form
      className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-4 sm:px-6 sm:py-5"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div>
        <label htmlFor={nameId} className={labelClass()}>
          {t("modals:chet.manage.name")}
        </label>
        <Input
          ref={nameRef}
          id={nameId}
          value={name}
          maxLength={CHET_NAME_MAX}
          autoComplete="off"
          disabled={saving}
          onChange={(event) => {
            setName(event.target.value);
            setError("");
          }}
        />
      </div>
      <div>
        <span className={labelClass()}>{t("actors:runtime")}</span>
        <SelectCombobox
          className={inputClass()}
          ariaLabel={t("actors:runtime")}
          value={runtime}
          disabled={saving}
          onChange={setRuntime}
          items={runtimeItems}
          searchable
        />
        {selectedMissing ? (
          <SettingsNotice tone="warning" role="status" className="mt-2">
            {t("actors:runtimeDetection.missing")}
          </SettingsNotice>
        ) : null}
      </div>
      <p className="text-xs leading-5 text-[var(--color-text-muted)]">
        {t("modals:chet.create.hint")}
      </p>
      {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>
          {t("common:cancel")}
        </Button>
        <Button type="submit" disabled={saving || !name.trim() || selectedMissing}>
          {saving ? t("modals:chet.create.creating") : t("modals:chet.create.submit")}
        </Button>
      </div>
    </form>
  );
}
