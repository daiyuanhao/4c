import { isRetiredRuntime } from "../../types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  buildActorSecretSaveChanges,
  emptyActorSecretChanges,
  type ActorSecretChanges,
} from "../../components/modals/actorSecretManagerModel";
import {
  copyVoiceAnalystPrivateEnvToProfile,
  fetchCodexVoiceAnalystSettings,
  listActorProfiles,
  updateCodexVoiceAnalystSettings,
} from "../../services/api";
import type { ActorProfile } from "../../types";
import { actorProfileIdentityKey, actorProfileMatchesRef } from "../../utils/actorProfiles";
import type { RuntimeConfigurationMode } from "../../components/modals/RuntimeProfileControls";
import type { CodexVoiceSessionController } from "./useCodexVoiceSessionController";
import {
  bindVoiceAnalystProfile,
  commandAfterRuntimeChange,
  emptyVoiceAnalystSettings,
  managedAnalystRuntimes,
  normalizeVoiceAnalystSettings,
  voiceAnalystIdentityChanged,
  voiceCommandOverride,
  type VoiceAnalystDraftSettings,
} from "./codexVoiceAnalystSettingsModel";
import {
  saveVoiceRuntimeProfile,
  type VoiceProfileCheckpoint,
} from "../voice/saveVoiceRuntimeProfile";
import { saveVoiceAnalystSettingsWithConsent } from "./codexVoiceAnalystSettingsSave";
import { codexVoiceSettingsErrorText } from "./codexVoiceControllerText";
import { voiceRoleAcceptsProfileMode, voiceRuntimeMode } from "../voice/voiceRuntimeOptions";
import { useVoiceRuntimeDraft } from "../voice/useVoiceRuntimeDraft";

export function useCodexVoiceAnalystSettings(
  active: boolean,
  controller: CodexVoiceSessionController,
  chet?: { id: string; name: string },
) {
  const chetId = chet?.id;
  const { t } = useTranslation("modals");
  const { t: tActors } = useTranslation("actors");
  const [loadedSettings, setLoadedSettings] =
    useState<VoiceAnalystDraftSettings>(emptyVoiceAnalystSettings);
  const [mode, setMode] = useState<RuntimeConfigurationMode>("custom");
  const [profiles, setProfiles] = useState<ActorProfile[]>([]);
  const [environmentKeys, setEnvironmentKeys] = useState<string[]>([]);
  const [environmentChanges, setEnvironmentChangesState] =
    useState<ActorSecretChanges>(emptyActorSecretChanges);
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false);
  const [profilesLoadFailed, setProfilesLoadFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [environmentRefreshing, setEnvironmentRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  // 桌面 WebView（如 Mac 4C.app）会静默抑制 window.confirm 并返回 false，改用应用内确认弹窗。
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    message: string;
    destructive: boolean;
  } | null>(null);
  const confirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const { settings, setSettings, commandFields } = useVoiceRuntimeDraft(
    emptyVoiceAnalystSettings,
    () => setSaved(""),
  );
  const profileSaveRef = useRef<VoiceProfileCheckpoint | null>(null);
  const dirty = useRef(false);
  const loadInFlight = useRef(false);

  const settlePendingConfirmation = useCallback((confirmed: boolean) => {
    const resolve = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setPendingConfirmation(null);
    resolve?.(confirmed);
  }, []);

  const requestConfirmation = useCallback(
    (message: string, destructive: boolean): Promise<boolean> => {
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
      return new Promise<boolean>((resolve) => {
        confirmResolverRef.current = resolve;
        setPendingConfirmation({ message, destructive });
      });
    },
    [],
  );

  useEffect(() => () => settlePendingConfirmation(false), [settlePendingConfirmation]);

  const settingsError = useCallback(
    (error: { code: string; message: string; details?: unknown }) =>
      codexVoiceSettingsErrorText(t, error.code, error.message, error.details),
    [t],
  );

  const load = useCallback(
    async (force = false) => {
      if ((!force && (!active || dirty.current)) || loadInFlight.current) return;
      loadInFlight.current = true;
      setLoading(true);
      try {
        const [settingsResponse, profilesResponse] = await Promise.all([
          fetchCodexVoiceAnalystSettings(chetId),
          listActorProfiles(),
        ]);
        if (settingsResponse.ok) {
          // Secret values are write-only. A fresh source snapshot invalidates
          // the copy checkpoint, but keeps the destination Profile for retry.
          if (profileSaveRef.current) profileSaveRef.current.copied = false;
          const nextSettings = normalizeVoiceAnalystSettings(settingsResponse.result.settings);
          setSettings(nextSettings);
          setLoadedSettings(nextSettings);
          setMode(nextSettings.profile_id ? "profile" : "custom");
          setEnvironmentKeys(settingsResponse.result.environment_keys);
          setEnvironmentChangesState(emptyActorSecretChanges());
          setSettingsLoadFailed(false);
          setError("");
        } else {
          setSettingsLoadFailed(true);
          setError(settingsError(settingsResponse.error));
        }
        if (profilesResponse.ok) {
          setProfiles(profilesResponse.result.profiles);
          setProfilesLoadFailed(false);
        } else {
          setProfiles([]);
          setProfilesLoadFailed(true);
          if (settingsResponse.ok) setError(t("codexVoiceAnalystProfilesUnavailable"));
        }
      } catch {
        setSettingsLoadFailed(true);
        setError(t("codexVoiceAnalystSettingsUnavailable"));
      } finally {
        loadInFlight.current = false;
        setLoading(false);
      }
    },
    [active, chetId, setSettings, settingsError, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const compatibleProfiles = useMemo(
    () =>
      profiles.filter(
        (profile) =>
          (managedAnalystRuntimes.has(String(profile.runtime).trim().toLowerCase()) &&
            voiceRoleAcceptsProfileMode(profile)) ||
          // The saved Profile stays visible on a retired runtime but cannot be chosen anew.
          (isRetiredRuntime(profile.runtime) &&
            actorProfileMatchesRef(profile, {
              profileId: loadedSettings.profile_id,
              profileScope: loadedSettings.profile_scope,
              profileOwner: loadedSettings.profile_owner,
            })),
      ),
    [
      profiles,
      loadedSettings.profile_id,
      loadedSettings.profile_scope,
      loadedSettings.profile_owner,
    ],
  );
  const profileIdentity = settings.profile_id
    ? actorProfileIdentityKey({
        id: settings.profile_id,
        scope: settings.profile_scope,
        owner_id: settings.profile_owner,
      })
    : "";
  const selectedProfile = compatibleProfiles.find((profile) =>
    actorProfileMatchesRef(profile, {
      profileId: settings.profile_id,
      profileScope: settings.profile_scope,
      profileOwner: settings.profile_owner,
    }),
  );
  const environmentSaveChanges = useMemo(
    () => buildActorSecretSaveChanges(environmentChanges),
    [environmentChanges],
  );
  const hasEnvironmentChanges =
    mode === "custom" &&
    (environmentSaveChanges.clear ||
      environmentSaveChanges.unsetKeys.length > 0 ||
      Object.keys(environmentSaveChanges.setVars).length > 0);
  const hasChanges =
    JSON.stringify(settings) !== JSON.stringify(loadedSettings) || hasEnvironmentChanges;
  dirty.current = hasChanges;
  const callActive = controller.isEngaged;
  const analystBusy = controller.analyst?.phase === "working";
  const editingDisabled = loading || saving || profileSaving;
  const profileInvalid = mode === "profile" && (!selectedProfile || profilesLoadFailed);
  const saveDisabled =
    callActive || editingDisabled || settingsLoadFailed || profileInvalid || !hasChanges;

  const changeMode = (nextMode: RuntimeConfigurationMode) => {
    setMode(nextMode);
    setSaved("");
    setError("");
    if (nextMode === "custom") {
      setSettings((current) => bindVoiceAnalystProfile(current));
      return;
    }
    setSettings((current) =>
      bindVoiceAnalystProfile(
        current,
        selectedProfile || compatibleProfiles.find((profile) => !isRetiredRuntime(profile.runtime)),
      ),
    );
  };

  const selectProfile = (identity: string) => {
    const profile = compatibleProfiles.find(
      (candidate) => actorProfileIdentityKey(candidate) === identity,
    );
    setSettings((current) => bindVoiceAnalystProfile(current, profile));
    setSaved("");
  };

  const refreshEnvironment = async () => {
    setEnvironmentRefreshing(true);
    const response = await fetchCodexVoiceAnalystSettings(chetId);
    if (response.ok) {
      if (profileSaveRef.current) profileSaveRef.current.copied = false;
      if (settingsLoadFailed) {
        const nextSettings = normalizeVoiceAnalystSettings(response.result.settings);
        setLoadedSettings(nextSettings);
        // Recover the saved baseline without replacing edits made during the failed read.
        if (!dirty.current) {
          setSettings(nextSettings);
          setMode(nextSettings.profile_id ? "profile" : "custom");
          setEnvironmentChangesState(emptyActorSecretChanges());
        }
        setSettingsLoadFailed(false);
      }
      setEnvironmentKeys(response.result.environment_keys);
      setError("");
    } else {
      setError(settingsError(response.error));
    }
    setEnvironmentRefreshing(false);
  };

  const save = async (): Promise<boolean> => {
    if (saveDisabled) return false;
    const nextSettings = {
      ...settings,
      command: voiceCommandOverride(settings.runtime, settings.command),
    };
    const identityCandidates = environmentSaveChanges.clear
      ? environmentKeys
      : [...Object.keys(environmentSaveChanges.setVars), ...environmentSaveChanges.unsetKeys];
    const changesAnalystIdentity = voiceAnalystIdentityChanged(
      nextSettings,
      loadedSettings,
      mode,
      identityCandidates,
      hasEnvironmentChanges,
    );
    setSaving(true);
    setError("");
    setSaved("");
    const discardConfirmation = t("codexVoiceAnalystSettingsDiscardConfirm");
    const outcome = await saveVoiceAnalystSettingsWithConsent({
      request: {
        settings: nextSettings,
        environmentSet: mode === "custom" ? environmentSaveChanges.setVars : {},
        environmentUnset: mode === "custom" ? environmentSaveChanges.unsetKeys : [],
        environmentClear: mode === "custom" && environmentSaveChanges.clear,
        chet: chetId,
      },
      analystBusy,
      identityConfirmationRequired:
        changesAnalystIdentity &&
        Boolean(controller.analyst?.tui_ready || controller.analyst?.structured),
      confirm: (message) => requestConfirmation(message, message === discardConfirmation),
      discardConfirmation,
      identityConfirmation: t("codexVoiceAnalystIdentityChangeConfirm"),
    });
    if (outcome.cancelled) {
      setSaving(false);
      return false;
    }
    const response = outcome.response;
    if (response.ok) {
      // The source changed even if the subsequent reload fails.
      if (profileSaveRef.current) profileSaveRef.current.copied = false;
      setSaved(
        response.result.discarded_work
          ? t("codexVoiceAnalystSettingsDiscarded")
          : response.result.started_new_session
            ? t("codexVoiceAnalystSettingsNewSession")
            : response.result.restarted
              ? t("codexVoiceAnalystSettingsRestarted")
              : t("codexVoiceAnalystSettingsSaved"),
      );
      await load(true);
      await controller.refresh(false);
      setSaving(false);
      return true;
    }
    setError(settingsError(response.error));
    setSaving(false);
    return false;
  };

  const setRuntime = (runtime: string) => {
    if (!managedAnalystRuntimes.has(runtime)) return;
    const runtimeMode = voiceRuntimeMode(runtime);
    setSettings((current) => ({
      runtime,
      ...(runtimeMode ? { runtime_mode: runtimeMode } : {}),
      command: commandAfterRuntimeChange(current),
      profile_id: current.profile_id,
      profile_scope: current.profile_scope,
      profile_owner: current.profile_owner,
    }));
    setSaved("");
    setError("");
  };

  const saveAsProfile = async () => {
    if (mode !== "custom" || editingDisabled || settingsLoadFailed) return;
    const name =
      profileSaveRef.current?.profile.name ||
      window.prompt(tActors("profileNamePrompt"), chet?.name ?? "Chet");
    if (!name?.trim()) return;
    setProfileSaving(true);
    setError("");
    setSaved("");
    try {
      const profile = await saveVoiceRuntimeProfile(
        name,
        settings,
        environmentSaveChanges,
        profileSaveRef,
        (profileId) => copyVoiceAnalystPrivateEnvToProfile(profileId, chetId),
      );
      setProfiles((current) => [
        ...current.filter(
          (candidate) => actorProfileIdentityKey(candidate) !== actorProfileIdentityKey(profile),
        ),
        profile,
      ]);
      profileSaveRef.current = null;
      setMode("profile");
      setSettings((current) => bindVoiceAnalystProfile(current, profile));
      setEnvironmentChangesState(emptyActorSecretChanges());
      setSaved(t("codexVoiceAnalystProfileCreated", { name: profile.name || name.trim() }));
    } catch (error) {
      setError(
        t("codexVoiceAnalystProfileSaveFailed", {
          detail: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setProfileSaving(false);
    }
  };
  const acceptProfile = (profile: ActorProfile) => {
    setProfiles((current) => [
      ...current.filter(
        (candidate) => actorProfileIdentityKey(candidate) !== actorProfileIdentityKey(profile),
      ),
      profile,
    ]);
    setMode("profile");
    setSettings((current) => bindVoiceAnalystProfile(current, profile));
    setSaved("");
    setError("");
  };
  const setEnvironmentChanges = (changes: ActorSecretChanges) => {
    setEnvironmentChangesState(changes);
    setSaved("");
  };

  const discard = () => {
    settlePendingConfirmation(false);
    profileSaveRef.current = null;
    setSettings(loadedSettings);
    setMode(loadedSettings.profile_id ? "profile" : "custom");
    setEnvironmentChangesState(emptyActorSecretChanges());
    setSaved("");
    setError("");
  };

  const confirmPending = useCallback(
    () => settlePendingConfirmation(true),
    [settlePendingConfirmation],
  );
  const cancelPending = useCallback(
    () => settlePendingConfirmation(false),
    [settlePendingConfirmation],
  );

  const saveQuickCommand = useCallback(
    async (
      nextCommand: string,
      options?: { allowDiscardBusy?: boolean },
    ): Promise<{ ok: true } | { ok: false; error?: string; needsBusyConfirm?: boolean }> => {
      if (callActive || editingDisabled || settingsLoadFailed || mode !== "custom") {
        return { ok: false, error: t("codexVoiceAnalystSettingsUnavailable") };
      }
      const allowDiscardBusy = Boolean(options?.allowDiscardBusy);
      if (analystBusy && !allowDiscardBusy) {
        return { ok: false, needsBusyConfirm: true };
      }
      const runtime = loadedSettings.runtime || settings.runtime;
      const nextSettings = {
        ...loadedSettings,
        runtime,
        command: voiceCommandOverride(runtime, nextCommand),
      };
      setSaving(true);
      setError("");
      setSaved("");
      try {
        const response = await updateCodexVoiceAnalystSettings({
          settings: nextSettings,
          environmentSet: {},
          environmentUnset: [],
          environmentClear: false,
          discardCurrentWork: allowDiscardBusy,
          chet: chetId,
        });
        if (!response.ok) {
          if (response.error.code === "codex_voice_settings_busy" && !allowDiscardBusy) {
            return { ok: false, needsBusyConfirm: true };
          }
          const message = settingsError(response.error);
          setError(message);
          return { ok: false, error: message };
        }
        if (profileSaveRef.current) profileSaveRef.current.copied = false;
        await load(true);
        await controller.refresh(false);
        return { ok: true };
      } finally {
        setSaving(false);
      }
    },
    [
      analystBusy,
      callActive,
      chetId,
      controller,
      editingDisabled,
      load,
      loadedSettings,
      mode,
      settings.runtime,
      settingsError,
      settingsLoadFailed,
      t,
    ],
  );

  return {
    hasChanges,
    discard,
    settings,
    mode,
    compatibleProfiles,
    profileIdentity,
    selectedProfile,
    acceptProfile,
    environmentKeys,
    environmentChanges,
    loading,
    environmentRefreshing,
    settingsLoadFailed,
    saving,
    profileSaving,
    error,
    saved,
    pendingConfirmation,
    confirmPending,
    cancelPending,
    callActive,
    analystBusy,
    editingDisabled,
    saveDisabled,
    changeMode,
    selectProfile,
    refreshEnvironment,
    setRuntime,
    ...commandFields,
    setEnvironmentChanges,
    saveAsProfile,
    save,
    saveQuickCommand,
  };
}
