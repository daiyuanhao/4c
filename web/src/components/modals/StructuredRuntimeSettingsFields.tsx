import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActorSecretManager } from "./ActorSecretManager";
import type { ActorSecretChanges } from "./actorSecretManagerModel";
import {
  RuntimeCommandControl,
  RuntimeConfigurationModePicker,
  RuntimeProfilePicker,
  OpenCodeManagedModelHint,
} from "./RuntimeProfileControls";
import { RuntimeModelPicker } from "./RuntimeModelPicker";
import { isModelRuntime } from "./runtimeModelCommand";
import { SelectCombobox } from "../SelectCombobox";
import { Button } from "../ui/button";
import { LcdIcon } from "../Icons";
import { LcdSpinner } from "../LcdSpinner";
import { inputClass } from "./settings/types";
import { SettingsCard, SettingsNotice, SettingsRow } from "./settings/SettingsKit";
import { useGroupStore } from "../../stores";
import { isRetiredRuntime, type ActorProfile } from "../../types";
import { runtimeSetupHintKey } from "../../utils/runtimeModes";
import {
  isStructuredRuntimeMissing,
  structuredRuntimeSelectorItems,
  structuredVoiceRuntimes,
  type StructuredVoiceRole,
} from "../../features/voice/voiceRuntimeOptions";

export type StructuredRuntimeForm = {
  mode: "custom" | "profile";
  settings: { runtime: string; command: string; profile_id: string };
  compatibleProfiles: ActorProfile[];
  profileIdentity: string;
  loading: boolean;
  editingDisabled: boolean;
  changeMode: (mode: "custom" | "profile") => void;
  selectProfile: (identity: string) => void;
  setRuntime: (runtime: string) => void;
  defaultCommand: string;
  useDefaultCommand: boolean;
  setCommand: (command: string) => void;
  setUseDefaultCommand: (useDefault: boolean) => void;
  environmentKeys: string[];
  environmentChanges: ActorSecretChanges;
  environmentRefreshing: boolean;
  settingsLoadFailed: boolean;
  refreshEnvironment: () => Promise<unknown>;
  setEnvironmentChanges: (changes: ActorSecretChanges) => void;
};

export function StructuredRuntimeSettingsFields({
  form,
  role,
  runtimeHint,
  hideHeader = false,
  allowUnconfigured = false,
  availableRuntimes = structuredVoiceRuntimes,
  advanced,
}: {
  form: StructuredRuntimeForm;
  role: StructuredVoiceRole;
  runtimeHint?: string;
  hideHeader?: boolean;
  allowUnconfigured?: boolean;
  availableRuntimes?: readonly string[];
  /** Keep interactive content disconnected until the user opens Advanced. */
  advanced?: { notice?: ReactNode; content: ReactNode };
}) {
  const { t } = useTranslation("modals");
  const { t: tActors } = useTranslation("actors");
  const runtimes = useGroupStore((s) => s.runtimes);
  const detectionStatus = useGroupStore((s) => s.runtimeDetectionStatus);
  const refreshRuntimes = useGroupStore((s) => s.refreshRuntimes);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  useEffect(() => {
    if (detectionStatus === "idle") void refreshRuntimes();
  }, [detectionStatus, refreshRuntimes]);
  const checking = detectionStatus === "idle" || detectionStatus === "loading";
  const setupHintKey = runtimeSetupHintKey(form.settings.runtime);
  // A retired saved value stays visible, cannot be chosen again, and says what to do.
  const retired = isRetiredRuntime(form.settings.runtime);
  const selectedMissing = isStructuredRuntimeMissing(
    form.settings.runtime,
    runtimes,
    detectionStatus,
    role,
  );
  const runtimeItems = structuredRuntimeSelectorItems({
    availableRuntimes,
    runtimes,
    status: detectionStatus,
    role,
    value: form.settings.runtime,
    allowUnconfigured,
    selectRuntimeLabel: tActors("selectRuntime"),
    notDetectedGroup: tActors("runtimeSwitch.notDetected"),
    retiredOptionLabel: tActors("runtimeDetection.retiredOption"),
  });
  const commandRequired = form.settings.runtime === "custom" || !form.defaultCommand.trim();
  const commandControl = form.settings.runtime && (
    <RuntimeCommandControl
      runtime={form.settings.runtime}
      command={form.settings.command}
      defaultCommand={form.defaultCommand}
      useDefaultCommand={form.useDefaultCommand}
      disabled={form.editingDisabled}
      onCommandChange={form.setCommand}
      onUseDefaultCommandChange={commandRequired ? undefined : form.setUseDefaultCommand}
    />
  );
  return (
    <SettingsCard
      title={hideHeader ? undefined : tActors("sectionRuntime")}
      description={hideHeader ? undefined : runtimeHint}
    >
      <SettingsRow label={tActors("creationMode")}>
        <RuntimeConfigurationModePicker
          value={form.mode}
          disabled={form.editingDisabled}
          onChange={form.changeMode}
          hideLabel
          className="w-full max-w-sm"
        />
      </SettingsRow>
      {form.mode === "profile" ? (
        <div className="py-3.5">
          <RuntimeProfilePicker
            value={form.profileIdentity}
            profiles={form.compatibleProfiles}
            busy={form.loading}
            disabled={form.editingDisabled}
            emptyHint={t("codexVoiceAnalystCompatibleProfilesEmpty")}
            detailsLabel={t("codexVoiceAnalystProfileDetails")}
            structuredRole={role}
            onChange={form.selectProfile}
          />
        </div>
      ) : (
        <>
          <SettingsRow label={tActors("runtime")}>
            <div className="w-full min-w-0">
              <div className="flex items-center gap-1.5">
                <SelectCombobox
                  className={inputClass()}
                  ariaLabel={tActors("runtime")}
                  value={form.settings.runtime}
                  disabled={form.editingDisabled}
                  onChange={form.setRuntime}
                  items={runtimeItems}
                  searchable
                />
                <Button
                  type="button"
                  variant="ghost"
                  data-lcd-key
                  size="sm"
                  className="h-[44px] w-[44px] pointer-fine:h-9 pointer-fine:w-9 shrink-0 rounded-lg px-0 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                  disabled={form.editingDisabled || checking}
                  title={tActors("runtimeDetection.recheck")}
                  aria-label={tActors("runtimeDetection.recheck")}
                  onClick={() => void refreshRuntimes()}
                >
                  {checking ? (
                    <LcdSpinner className="h-[14px] w-[14px]">
                      <LcdIcon icon={RefreshCw} glyph="reload" size={14} aria-hidden="true" />
                    </LcdSpinner>
                  ) : (
                    <LcdIcon icon={RefreshCw} glyph="reload" size={14} aria-hidden="true" />
                  )}
                  <span className="sr-only">{tActors("runtimeDetection.recheck")}</span>
                </Button>
              </div>
              {retired ? (
                <SettingsNotice tone="warning" role="status" className="mt-2">
                  {tActors("runtimeDetection.retired")}
                </SettingsNotice>
              ) : selectedMissing ? (
                <SettingsNotice tone="warning" role="status" className="mt-2">
                  {tActors("runtimeDetection.missing")}
                </SettingsNotice>
              ) : null}
              <OpenCodeManagedModelHint runtime={form.settings.runtime} structuredRole={role} />
              {isModelRuntime(form.settings.runtime) ? (
                <RuntimeModelPicker
                  runtime={form.settings.runtime}
                  command={form.settings.command.trim() || form.defaultCommand}
                  disabled={form.editingDisabled}
                  onCommandChange={(command) =>
                    command === form.defaultCommand
                      ? form.setUseDefaultCommand(true)
                      : form.setCommand(command)
                  }
                />
              ) : null}
              {setupHintKey && (
                <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">
                  {tActors(setupHintKey)}
                </p>
              )}
            </div>
          </SettingsRow>
          {commandRequired && commandControl && <div className="py-3.5">{commandControl}</div>}
        </>
      )}
      {(form.mode === "custom" || advanced) && (
        <details
          data-runtime-advanced
          open={advancedOpen}
          className="open:pb-3.5"
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer py-3.5 select-none text-sm font-semibold">
            {tActors("sectionAdvanced")}
            {advanced?.notice}
          </summary>
          {advancedOpen && advanced?.content}
          {form.mode === "custom" && !commandRequired && (
            <div className="mb-4">{commandControl}</div>
          )}
          {form.mode === "custom" && (
            <div>
              <p className="mb-2 text-xs text-[var(--color-text-secondary)]">
                {tActors("secretsSection")}
              </p>
              <ActorSecretManager
                keys={form.environmentKeys}
                masks={{}}
                changes={form.environmentChanges}
                loading={form.environmentRefreshing}
                keysLoadFailed={form.settingsLoadFailed}
                disabled={form.editingDisabled}
                onRefresh={() => void form.refreshEnvironment()}
                onChangesChange={form.setEnvironmentChanges}
              />
            </div>
          )}
        </details>
      )}
    </SettingsCard>
  );
}
