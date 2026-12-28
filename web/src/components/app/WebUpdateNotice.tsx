import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ReleaseNotice } from "../../services/api/update";
import { Button } from "../ui/button";
import { useNoticeFocusRestore } from "./useNoticeFocusRestore";

const LEAVE_MS = 140;
const quietClass =
  "rounded-md text-xs text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-border-focus)] max-sm:min-h-10";

type CardActions = {
  /** Hide this update; a later one is still shown. */
  onDismiss: () => void | Promise<void>;
  /** Stop showing update cards on this device. */
  onTurnOff: () => void;
};

function UpdateCard({
  kind,
  title,
  detail,
  onDismiss,
  onTurnOff,
  children,
}: CardActions & {
  kind: "page" | "release";
  title: string;
  detail: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation("layout");
  const { rootRef, onFocusCapture } = useNoticeFocusRestore();
  const [leaving, setLeaving] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const leave = (then: () => void | Promise<void>) => {
    if (leaving) return;
    setLeaving(true);
    // A dismissal the host refused leaves the update in place, so its card comes back.
    timer.current = window.setTimeout(async () => {
      await then();
      setLeaving(false);
    }, LEAVE_MS);
  };

  return (
    <aside
      ref={rootRef}
      onFocusCapture={onFocusCapture}
      data-update-card={kind}
      data-leaving={leaving ? "" : undefined}
      className="update-card"
    >
      <div className="glass-modal px-4 py-3.5 text-[13px] leading-5 text-[var(--color-text-primary)]">
        <div role="status">
          <p className="font-medium">{title}</p>
          <p className="mt-0.5 text-xs leading-5 text-[var(--color-text-secondary)]">{detail}</p>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button type="button" className={quietClass} onClick={() => leave(onTurnOff)}>
            {t("updateNoticesTurnOff")}
          </button>
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="sm" onClick={() => leave(onDismiss)}>
            {t("webUpdateLater")}
          </Button>
          {children}
        </div>
      </div>
    </aside>
  );
}

export function WebUpdateNotice({ onReload, ...actions }: CardActions & { onReload: () => void }) {
  const { t } = useTranslation("layout");
  return (
    <UpdateCard
      kind="page"
      title={t("webUpdateAvailable")}
      detail={t("webUpdateDetail")}
      {...actions}
    >
      <Button type="button" size="sm" onClick={onReload}>
        {t("webUpdateReload")}
      </Button>
    </UpdateCard>
  );
}

export function ReleaseUpdateNotice({
  notice,
  onOpenUpdate,
  ...actions
}: CardActions & { notice: ReleaseNotice; onOpenUpdate: () => void }) {
  const { t } = useTranslation(["layout", "settings"]);
  return (
    <UpdateCard
      kind="release"
      title={t("releaseUpdateAvailable", { version: notice.version })}
      detail={
        <a
          href={notice.release_notes_url}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
        >
          {t("settings:update.releaseNotes")}
        </a>
      }
      {...actions}
    >
      <Button type="button" size="sm" onClick={onOpenUpdate}>
        {t("releaseUpdateView")}
      </Button>
    </UpdateCard>
  );
}
