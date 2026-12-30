import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { buttonVariants } from "../../components/ui/button-variants";
import {
  hasWorkAtRiskOnReload,
  reloadForNewBuild,
  reloadPage,
} from "../../features/connect/reloadPage";
import { useUIStore } from "../../stores/useUIStore";
import { TerminalRetry } from "./terminalRetry";

type Pane = { groupId: string; visible: boolean };

// A rejected lazy import caught by React can miss the window-level error
// handlers. Retained panes must never initiate a reload while out of sight.
function TerminalImportError({ groupId, visible, retry }: Pane & { retry?: () => void }) {
  const { t } = useTranslation("layout");
  const [blocked, setBlocked] = useState(hasWorkAtRiskOnReload);
  const firstFailure = retry !== undefined;
  useEffect(() => {
    if (!visible) return;
    setBlocked(hasWorkAtRiskOnReload());
    if (firstFailure) reloadForNewBuild();
  }, [visible, firstFailure]);

  const refresh = () => {
    if (hasWorkAtRiskOnReload()) {
      setBlocked(true);
      return;
    }
    reloadPage();
  };
  return (
    <div
      role="alert"
      className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 px-5 text-center"
    >
      <h2 className="text-base font-semibold text-[var(--color-text-primary)]">
        {t("terminalLoadFailed")}
      </h2>
      <p className="max-w-sm text-sm leading-relaxed text-[var(--color-text-secondary)]">
        {t(blocked ? "terminalKeepDraft" : retry ? "terminalLoadHint" : "terminalReloadHint")}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {retry ? (
          <button type="button" className={buttonVariants({ variant: "outline" })} onClick={retry}>
            {t("terminalRetryPane")}
          </button>
        ) : null}
        {blocked ? (
          <button
            type="button"
            className={buttonVariants()}
            onClick={() => useUIStore.getState().selectGroupMessagesTab(groupId)}
          >
            {t("terminalBackToMessages")}
          </button>
        ) : (
          <button type="button" className={buttonVariants()} onClick={refresh}>
            {t("refreshPage")}
          </button>
        )}
      </div>
    </div>
  );
}

export function TerminalPaneBoundary({ children, ...pane }: Pane & { children: ReactNode }) {
  const [retried, setRetried] = useState(false);
  return (
    <ErrorBoundary
      renderImportError={(reset) => (
        <TerminalImportError
          {...pane}
          retry={
            retried
              ? undefined
              : () => {
                  setRetried(true);
                  reset();
                }
          }
        />
      )}
    >
      <TerminalRetry.Provider value={retried}>{children}</TerminalRetry.Provider>
    </ErrorBoundary>
  );
}
