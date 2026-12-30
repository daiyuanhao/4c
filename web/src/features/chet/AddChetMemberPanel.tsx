import { type ComponentProps, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorWorkingDirectory } from "../../components/modals/ActorWorkingDirectory";
import { SettingsNotice, SettingsSwitch } from "../../components/modals/settings/SettingsKit";
import { inputClass, labelClass } from "../../components/modals/settings/types";
import { SelectCombobox } from "../../components/SelectCombobox";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { addChetMember, type ChetMemberFile } from "../../services/api/actors";
import { useGroupStore, useUIStore } from "../../stores";
import { useChetsStore } from "../../stores/useChetsStore";
import type { GroupDoc } from "../../types";
import { formatDaemonError } from "../../utils/daemonErrorText";
import { CHET_NAME_MAX } from "./chetErrors";
import { ChetHead } from "./ChetHead";

const FIRST_CHET = "";

/** Why a file did not come along whole. */
const FILE_NOTICES: Partial<Record<ChetMemberFile["state"], string>> = {
  cut: "actors:chetMember.fileCut",
  too_long: "actors:chetMember.fileTooLong",
  unreadable: "actors:chetMember.fileUnreadable",
  withheld: "actors:chetMember.fileWithheld",
};

/** Brings one of the user's Chets into the Group as a member with a session of its own. */
export function AddChetMemberPanel({
  groupId,
  handle,
  scopes,
  activeScopeKey,
  onScopeAttached,
  onBusyChange,
  onClose,
}: {
  groupId: string;
  /** This instance's name in a shared Group, so colleagues can tell the Chets apart. */
  handle?: string;
  scopes: NonNullable<GroupDoc["scopes"]>;
  activeScopeKey?: string;
  onScopeAttached?: ComponentProps<typeof ActorWorkingDirectory>["onScopeAttached"];
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["actors", "common"]);
  const nameId = useId();
  const memoryId = useId();
  const chets = useChetsStore((state) => state.chets);
  const refreshChets = useChetsStore((state) => state.refresh);
  const refreshActors = useGroupStore((state) => state.refreshActors);
  const showError = useUIStore((state) => state.showError);
  useEffect(() => {
    void refreshChets();
  }, [refreshChets]);
  const [picked, setPicked] = useState(FIRST_CHET);
  const [typed, setTyped] = useState<string | null>(null);
  const [scopeKey, setScopeKey] = useState("");
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [memory, setMemory] = useState(false);
  // The first one may manage the rest.
  const leads = useGroupStore((state) => state.actors.length === 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const chet = chets.find((item) => item.id === picked);
  // Deleted elsewhere while picked here: the user picks again, nothing is chosen for them.
  const gone = picked !== FIRST_CHET && !chet;
  const firstName = handle
    ? t("actors:chetMember.nameOf", { handle })
    : t("actors:chetMember.defaultName");
  const suggested = gone ? "" : (chet?.name ?? firstName);
  const name = typed ?? suggested;
  // `@chet` already means the user's own Chet.
  const reserved = /^@?chet$/i.test(name.trim());
  const scopeGone = Boolean(scopeKey) && !scopes.some((scope) => scope.scope_key === scopeKey);
  const ready =
    !saving && !gone && !reserved && !scopeGone && !directoryBusy && Boolean(name.trim());

  const add = async () => {
    if (!ready) return;
    setSaving(true);
    onBusyChange(true);
    setError("");
    const response = await addChetMember(groupId, {
      chet: picked,
      title: name.trim(),
      default_scope_key: scopeKey,
      memory_when_shared: memory,
    });
    setSaving(false);
    onBusyChange(false);
    if (!response.ok) {
      setError(formatDaemonError(response.error));
      return;
    }
    onClose();
    await refreshActors(groupId);
    const notices = response.result.files.flatMap(({ file, state }) => {
      const notice = FILE_NOTICES[state];
      return notice ? [t(notice, { file })] : [];
    });
    if (notices.length) {
      showError([t("actors:chetMember.joined", { name: name.trim() }), ...notices].join(" "));
    }
  };

  return (
    <form
      data-add-chet-member
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
        <div>
          <span className={labelClass()}>{t("actors:chetMember.pick")}</span>
          <SelectCombobox
            className={inputClass()}
            ariaLabel={t("actors:chetMember.pick")}
            value={picked}
            disabled={saving}
            onChange={(next) => {
              setPicked(next);
              setTyped(null);
              setError("");
            }}
            items={[
              {
                value: FIRST_CHET,
                label: "Chet",
                icon: <ChetHead chetId={FIRST_CHET} size={18} />,
              },
              ...chets.map((item) => ({
                value: item.id,
                label: item.name,
                icon: <ChetHead chetId={item.id} size={18} />,
              })),
            ]}
          />
          {gone ? (
            <SettingsNotice tone="warning" role="status" className="mt-2">
              {t("actors:chetMember.gone")}
            </SettingsNotice>
          ) : null}
        </div>
        <div>
          <label htmlFor={nameId} className={labelClass()}>
            {t("actors:chetMember.name")}
          </label>
          <Input
            id={nameId}
            value={name}
            maxLength={CHET_NAME_MAX}
            autoComplete="off"
            disabled={saving}
            aria-invalid={reserved || undefined}
            onChange={(event) => {
              setTyped(event.target.value);
              setError("");
            }}
          />
          {reserved ? (
            <SettingsNotice tone="warning" role="status" className="mt-2">
              {t("actors:chetMember.nameReserved")}
            </SettingsNotice>
          ) : null}
        </div>
        <ActorWorkingDirectory
          collapsible
          groupId={groupId}
          scopes={scopes}
          activeScopeKey={activeScopeKey}
          value={scopeKey}
          onChange={setScopeKey}
          onScopeAttached={onScopeAttached}
          onBusyChange={setDirectoryBusy}
          disabled={saving}
        />
        {handle ? (
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div id={memoryId} className="text-sm text-[var(--color-text-primary)]">
                {t("actors:chetMember.memory")}
              </div>
              <p className="text-xs leading-5 text-[var(--color-text-muted)]">
                {t("actors:chetMember.memoryHint")}
              </p>
            </div>
            <SettingsSwitch
              labelledBy={memoryId}
              checked={memory}
              disabled={saving}
              onChange={setMemory}
            />
          </div>
        ) : null}
        <p className="text-xs leading-5 text-[var(--color-text-muted)]">
          {t(handle ? "actors:chetMember.hintShared" : "actors:chetMember.hint")}
          {leads ? ` ${t("actors:chetMember.leads")}` : null}
        </p>
        {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
      </div>
      <div className="flex flex-col-reverse gap-2.5 border-t border-[var(--glass-border-subtle)] px-4 py-3 sm:flex-row sm:justify-end sm:px-5">
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common:cancel")}
        </Button>
        <Button type="submit" disabled={!ready}>
          {saving ? t("actors:adding") : t("actors:chetMember.submit")}
        </Button>
      </div>
    </form>
  );
}
