import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PauseIcon } from "../../components/Icons";
import { resumeChetMembers } from "../../services/api/actors";
import { useGroupStore, useUIStore } from "../../stores";
import type { Actor } from "../../types";
import { formatDaemonError } from "../../utils/daemonErrorText";

/** Chets that got many messages in a row without a person, with a way to go on. */
export function ChetWaitingNotice({ groupId, actors }: { groupId: string; actors: Actor[] }) {
  const { t } = useTranslation("chat");
  const [busy, setBusy] = useState(false);
  const refreshActors = useGroupStore((state) => state.refreshActors);
  const showError = useUIStore((state) => state.showError);
  const canResume = useUIStore((state) => state.isWebAdmin === true && !state.webReadOnly);
  const waiting = actors.filter((actor) => actor.chet?.waiting);
  if (waiting.length === 0) return null;
  const resume = async () => {
    setBusy(true);
    const response = await resumeChetMembers(groupId);
    if (!response.ok) showError(formatDaemonError(response.error));
    await refreshActors(groupId);
    setBusy(false);
  };
  return (
    <div
      role="status"
      data-chet-waiting
      className="mb-1 flex min-h-8 items-center gap-1.5 px-2.5 text-xs"
    >
      <PauseIcon
        size={12}
        aria-hidden="true"
        className="shrink-0 text-[var(--color-text-tertiary)]"
      />
      <span className="min-w-0 flex-1 text-[var(--color-text-secondary)]">
        {t("chetWaiting.text", {
          name: waiting.map((actor) => actor.title || actor.id).join(t("chetWaiting.separator")),
        })}
      </span>
      {canResume ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void resume()}
          className="relative shrink-0 !min-h-0 !min-w-0 rounded-md px-2 py-1 font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] disabled:opacity-50 after:absolute after:-inset-x-1 after:-inset-y-2 after:content-['']"
        >
          {t("chetWaiting.resume")}
        </button>
      ) : null}
    </div>
  );
}
