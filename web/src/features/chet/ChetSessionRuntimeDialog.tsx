import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "../../components/ActorAvatar";
import { MODE_CHOICE_GROUP_CLASS, modeChoiceProps } from "../../components/modals/modeChoice";
import { SettingsNotice } from "../../components/modals/settings/SettingsKit";
import { inputClass, labelClass } from "../../components/modals/settings/types";
import { SelectCombobox } from "../../components/SelectCombobox";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { listActorProfiles } from "../../services/api";
import type { ChetSessionRuntimeChoice, ChetSessionSummary } from "../../services/api/chetSessions";
import { useGroupStore } from "../../stores";
import { isRetiredRuntime, type ActorProfile } from "../../types";
import { actorProfileIdentityKey, actorProfileMatchesRef } from "../../utils/actorProfiles";
import {
  emptyVoiceAnalystSettings,
  managedAnalystRuntimes,
} from "../codexVoice/codexVoiceAnalystSettingsModel";
import {
  pickDefaultInstalledStructuredRuntime,
  structuredRuntimeSelectorItems,
  structuredVoiceRuntimeLabel,
  voiceRoleAcceptsProfileMode,
} from "../voice/voiceRuntimeOptions";
import type { ChetSessionsActionResult } from "./useChetSessions";

type RuntimeOverrideMode = "follow" | "runtime" | "profile";
const EMPTY_PROFILES: readonly ActorProfile[] = [];

function formatSessionRuntimeError(
  t: (key: string, options?: Record<string, unknown>) => string,
  code: string,
  message: string,
): string {
  switch (code) {
    case "chet_session_runtime_invalid":
      return t("chat:chetSessions.runtimeInvalid");
    case "chet_session_runtime_main":
      return t("chat:chetSessions.runtimeMainUnsupported");
    case "chet_session_profile_missing":
      return t("chat:chetSessions.runtimeProfileMissing");
    case "chet_profile_busy":
      return t("chat:chetSessions.runtimeProfileBusy");
    case "chet_session_runtime_unavailable":
      return t("chat:chetSessions.runtimeUnavailable");
    case "chet_stop_failed":
      return t("chat:chetSessions.runtimeStopFailed");
    default:
      return message || t("chat:chetSessions.actionFailed");
  }
}

function sameRuntimeChoice(
  a: ChetSessionRuntimeChoice | null | undefined,
  b: ChetSessionRuntimeChoice | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if ("runtime" in a && "runtime" in b) return a.runtime === b.runtime;
  if ("profile_id" in a && "profile_id" in b) {
    return (
      a.profile_id === b.profile_id &&
      a.profile_scope === b.profile_scope &&
      a.profile_owner === b.profile_owner
    );
  }
  return false;
}

export interface ChetSessionRuntimeDialogProps {
  isOpen: boolean;
  isDark: boolean;
  chetName: string;
  chetDefaultRuntime: string;
  session: ChetSessionSummary | null;
  profiles?: readonly ActorProfile[];
  onSubmit: (
    sessionId: string,
    runtime: ChetSessionRuntimeChoice | null,
    discardCurrentWork?: boolean,
  ) => Promise<ChetSessionsActionResult>;
  onClose: () => void;
}

/**
 * 单个 Chet 分身独立切换 Runtime 的轻量弹窗：
 * 支持「跟随所属 Chet 默认」「选择 Runtime」「使用已有 Runtime Profile」，
 * 空闲时立即切换（下条消息生效），进行中遇 409 时内联二次确认。
 */
export function ChetSessionRuntimeDialog({
  isOpen,
  isDark,
  chetName,
  chetDefaultRuntime,
  session,
  profiles = EMPTY_PROFILES,
  onSubmit,
  onClose,
}: ChetSessionRuntimeDialogProps) {
  const { t } = useTranslation(["chat", "actors", "common"]);
  const runtimes = useGroupStore((state) => state.runtimes);
  const detectionStatus = useGroupStore((state) => state.runtimeDetectionStatus);
  const refreshRuntimes = useGroupStore((state) => state.refreshRuntimes);

  const [loadedProfiles, setLoadedProfiles] = useState<readonly ActorProfile[] | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (detectionStatus === "idle") {
      void refreshRuntimes();
    }
    if (profiles.length > 0) {
      setLoadedProfiles(null);
      return;
    }
    let cancelled = false;
    void listActorProfiles().then((resp) => {
      if (cancelled || !resp.ok) return;
      setLoadedProfiles(resp.result.profiles ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [detectionStatus, isOpen, profiles.length, refreshRuntimes]);

  // 仅保留 Chet 分身支持的 Runtime Profile，避免选到后端会拒绝的条目。
  const eligibleProfiles = useMemo(() => {
    const source = profiles.length > 0 ? profiles : (loadedProfiles ?? []);
    return source.filter(
      (profile) =>
        !isRetiredRuntime(profile.runtime) &&
        managedAnalystRuntimes.has(String(profile.runtime).trim().toLowerCase()) &&
        voiceRoleAcceptsProfileMode(profile),
    );
  }, [loadedProfiles, profiles]);

  const candidates = useMemo(() => [...managedAnalystRuntimes], []);
  const fallbackRuntime = useMemo(
    () =>
      pickDefaultInstalledStructuredRuntime(
        candidates,
        chetDefaultRuntime,
        emptyVoiceAnalystSettings.runtime,
        runtimes,
        detectionStatus,
        "chet",
      ),
    [candidates, chetDefaultRuntime, detectionStatus, runtimes],
  );

  const [mode, setMode] = useState<RuntimeOverrideMode>("follow");
  const [selectedRuntime, setSelectedRuntime] = useState<string>("");
  const [selectedProfileKey, setSelectedProfileKey] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [busyConfirmPending, setBusyConfirmPending] = useState(false);
  const [error, setError] = useState("");

  // 会话列表会定时刷新、Profile 会稍后到达：用户动过之后，不再用它们重置弹窗。
  const touched = useRef(false);
  const sessionId = session?.id;
  useEffect(() => {
    touched.current = false;
  }, [isOpen, sessionId]);

  useEffect(() => {
    if (!isOpen || !session || touched.current) return;
    setSaving(false);
    setBusyConfirmPending(false);
    setError("");
    const current = session.runtime ?? null;
    if (!current) {
      setMode("follow");
      setSelectedRuntime(fallbackRuntime);
      setSelectedProfileKey(
        eligibleProfiles[0] ? actorProfileIdentityKey(eligibleProfiles[0]) : "",
      );
      return;
    }
    if ("profile_id" in current) {
      const matched = eligibleProfiles.find((profile) =>
        actorProfileMatchesRef(profile, {
          profileId: current.profile_id,
          profileScope: current.profile_scope,
          profileOwner: current.profile_owner,
        }),
      );
      if (matched) {
        setMode("profile");
        setSelectedProfileKey(actorProfileIdentityKey(matched));
      } else {
        setMode(eligibleProfiles.length > 0 ? "profile" : "follow");
        setSelectedProfileKey(
          eligibleProfiles[0] ? actorProfileIdentityKey(eligibleProfiles[0]) : "",
        );
      }
      setSelectedRuntime(fallbackRuntime);
      return;
    }
    setMode("runtime");
    setSelectedRuntime(current.runtime);
    setSelectedProfileKey(eligibleProfiles[0] ? actorProfileIdentityKey(eligibleProfiles[0]) : "");
  }, [eligibleProfiles, fallbackRuntime, isOpen, session]);

  const activeRuntimeValue = selectedRuntime || fallbackRuntime;
  const runtimeItems = useMemo(
    () =>
      structuredRuntimeSelectorItems({
        availableRuntimes: candidates,
        runtimes,
        status: detectionStatus,
        role: "chet",
        value: activeRuntimeValue,
        notDetectedGroup: t("actors:runtimeSwitch.notDetected"),
        retiredOptionLabel: t("actors:runtimeDetection.retiredOption"),
      }),
    [activeRuntimeValue, candidates, detectionStatus, runtimes, t],
  );

  const profileItems = useMemo(
    () =>
      eligibleProfiles.map((profile) => ({
        value: actorProfileIdentityKey(profile),
        label: profile.name || profile.id,
        description: structuredVoiceRuntimeLabel(profile.runtime, "chet"),
        icon: (
          <ActorAvatar
            runtime={profile.runtime}
            title={profile.name || profile.id}
            isDark={isDark}
            sizeClassName="h-4 w-4"
            textClassName="text-[9px]"
          />
        ),
      })),
    [eligibleProfiles, isDark],
  );

  const selectedProfile = useMemo(
    () =>
      eligibleProfiles.find((profile) => actorProfileIdentityKey(profile) === selectedProfileKey) ??
      null,
    [eligibleProfiles, selectedProfileKey],
  );

  const nextChoice: ChetSessionRuntimeChoice | null =
    mode === "follow"
      ? null
      : mode === "runtime"
        ? { runtime: activeRuntimeValue }
        : selectedProfile
          ? {
              profile_id: selectedProfile.id,
              profile_scope: selectedProfile.scope || "global",
              profile_owner: selectedProfile.owner_id || "",
            }
          : null;

  const profileBroken = Boolean(
    session?.runtime && "profile_id" in session.runtime && session.effective_runtime === null,
  );
  const unchanged = Boolean(
    session && !profileBroken && sameRuntimeChoice(session.runtime ?? null, nextChoice),
  );
  const canSubmit =
    Boolean(session) &&
    !saving &&
    (mode === "follow" ||
      (mode === "runtime" && Boolean(activeRuntimeValue)) ||
      (mode === "profile" && Boolean(selectedProfile)));

  const chetDefaultLabel = chetDefaultRuntime
    ? structuredVoiceRuntimeLabel(chetDefaultRuntime, "chet")
    : "";
  const sessionTitle = session?.title.trim() || t("chat:chetSessions.untitled");

  const handleSave = async (discardCurrentWork = false) => {
    if (!session || !canSubmit) return;
    touched.current = true;
    if (unchanged && !discardCurrentWork) {
      onClose();
      return;
    }
    setSaving(true);
    setError("");
    const result = await onSubmit(session.id, nextChoice, discardCurrentWork);
    setSaving(false);
    if (result.ok) {
      setBusyConfirmPending(false);
      onClose();
      return;
    }
    if (result.code === "codex_voice_settings_busy" && !discardCurrentWork) {
      setBusyConfirmPending(true);
      return;
    }
    setBusyConfirmPending(false);
    setError(formatSessionRuntimeError(t, result.code, result.message));
  };

  const modeOptions: { id: RuntimeOverrideMode; label: string }[] = [
    { id: "follow", label: t("chat:chetSessions.runtimeModeFollow") },
    { id: "runtime", label: t("chat:chetSessions.runtimeModeRuntime") },
    ...(eligibleProfiles.length > 0
      ? [{ id: "profile" as const, label: t("chat:chetSessions.runtimeModeProfile") }]
      : []),
  ];

  return (
    <Dialog
      open={isOpen && Boolean(session)}
      onOpenChange={(open) => !open && !saving && onClose()}
    >
      <DialogContent
        data-chet-session-runtime-dialog=""
        className="w-[min(calc(100vw-1.5rem),28rem)] gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="px-5 pt-5 pb-3 pr-12">
          <DialogTitle className="text-base font-semibold text-[var(--color-text-primary)]">
            {t("chat:chetSessions.runtimeDialogTitle")} · {sessionTitle}
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs leading-5 text-[var(--color-text-secondary)]">
            {t("chat:chetSessions.runtimeDialogHint", { name: chetName })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-5 pb-5">
          {profileBroken ? (
            <SettingsNotice tone="warning" role="status">
              {t("chat:chetSessions.runtimeProfileMissing")}
            </SettingsNotice>
          ) : null}

          <div
            role="group"
            aria-label={t("chat:chetSessions.runtimeDialogTitle")}
            className={`${MODE_CHOICE_GROUP_CLASS} ${modeOptions.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}
          >
            {modeOptions.map((option) => {
              const choice = modeChoiceProps(mode === option.id);
              return (
                <Button
                  key={option.id}
                  type="button"
                  variant="outline"
                  aria-pressed={choice["aria-pressed"]}
                  data-mode-choice={choice["data-mode-choice"]}
                  data-chet-session-runtime-mode={option.id}
                  className={choice.className}
                  disabled={saving}
                  onClick={() => {
                    touched.current = true;
                    setMode(option.id);
                    setBusyConfirmPending(false);
                    setError("");
                  }}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>

          {mode === "follow" ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)]/55 px-3 py-2.5">
              {chetDefaultRuntime ? (
                <ActorAvatar
                  runtime={chetDefaultRuntime}
                  title={chetDefaultLabel}
                  isDark={isDark}
                  sizeClassName="h-5 w-5"
                  textClassName="text-[10px]"
                />
              ) : null}
              <div className="min-w-0 flex-1 text-xs text-[var(--color-text-primary)]">
                {chetDefaultLabel
                  ? t("chat:chetSessions.followsChetWithRuntime", {
                      name: chetName,
                      runtime: chetDefaultLabel,
                    })
                  : t("chat:chetSessions.followsChet", { name: chetName })}
              </div>
            </div>
          ) : mode === "runtime" ? (
            <div>
              <span className={labelClass()}>{t("actors:runtime")}</span>
              <SelectCombobox
                className={inputClass()}
                ariaLabel={t("actors:runtime")}
                value={activeRuntimeValue}
                disabled={saving}
                searchable
                onChange={(next) => {
                  touched.current = true;
                  setSelectedRuntime(next);
                  setBusyConfirmPending(false);
                  setError("");
                }}
                items={runtimeItems}
              />
            </div>
          ) : (
            <div>
              <span className={labelClass()}>{t("chat:chetSessions.runtimeProfileLabel")}</span>
              <SelectCombobox
                className={inputClass()}
                ariaLabel={t("chat:chetSessions.runtimeProfileLabel")}
                value={selectedProfileKey}
                disabled={saving}
                searchable
                onChange={(next) => {
                  touched.current = true;
                  setSelectedProfileKey(next);
                  setBusyConfirmPending(false);
                  setError("");
                }}
                items={profileItems}
              />
            </div>
          )}

          {busyConfirmPending ? (
            <div data-chet-session-runtime-busy="">
              <SettingsNotice tone="warning" role="alert">
                {t("chat:chetSessions.runtimeBusyWarning")}
              </SettingsNotice>
            </div>
          ) : null}

          {error ? (
            <div data-chet-session-runtime-error="">
              <SettingsNotice tone="error" role="alert">
                {error}
              </SettingsNotice>
            </div>
          ) : null}
        </div>

        <DialogFooter className="border-t border-[var(--glass-border-subtle)] px-5 py-3">
          <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
            {t("common:cancel")}
          </Button>
          {busyConfirmPending ? (
            <Button
              type="button"
              variant="destructive"
              disabled={!canSubmit}
              data-chet-session-runtime-confirm-discard=""
              onClick={() => void handleSave(true)}
            >
              {saving ? t("common:saving") : t("chat:chetSessions.runtimeBusyConfirm")}
            </Button>
          ) : (
            <Button
              type="button"
              disabled={!canSubmit}
              data-chet-session-runtime-save=""
              onClick={() => void handleSave(false)}
            >
              {saving ? t("common:saving") : t("common:save")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
