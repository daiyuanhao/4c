import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";

/**
 * Takes the place of the message filters while the chat shows one task's conversation: which
 * task, how much of it is shown, and the way back to the full conversation.
 */
export function TaskViewBanner({
  taskId,
  title,
  count,
  loading,
  error,
  truncated,
  contextIncomplete,
  onDetails,
  onRetry,
  onExit,
}: {
  taskId: string;
  title: string;
  count: number;
  loading: boolean;
  error: boolean;
  truncated: boolean;
  contextIncomplete: boolean;
  onDetails: () => void;
  onRetry: () => void;
  onExit: () => void;
}) {
  const { t } = useTranslation("chat");
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      // Escape inside a field, a dialog or a menu belongs to that control.
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]',
        )
      )
        return;
      onExit();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onExit]);

  const note = error
    ? t("taskView.error")
    : truncated
      ? t("taskView.truncated")
      : contextIncomplete
        ? t("taskView.contextIncomplete")
        : "";
  const noteToneClass = error
    ? "bg-rose-500/10 text-rose-700 dark:text-rose-300"
    : "bg-amber-500/10 text-amber-700 dark:text-amber-300";

  return (
    <div
      className="flex min-h-[40px] min-w-0 flex-1 items-center justify-between gap-3 py-1 text-sm md:min-h-9"
      role="status"
      data-task-view={taskId}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="sr-only">{t("taskView.viewing")}</span>
        <span className="inline-flex h-5 shrink-0 items-center rounded border border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)] px-1.5 font-mono text-[11px] font-semibold tracking-tight text-[var(--color-text-primary)]">
          {taskId}
        </span>
        {title ? (
          <span
            className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--color-text-primary)]"
            title={title}
          >
            {title}
          </span>
        ) : null}
        <span
          className="shrink-0 text-xs tabular-nums text-[var(--color-text-tertiary)]"
          data-task-view-count
        >
          {loading ? t("taskView.loading") : t("taskView.count", { count })}
        </span>
        {note ? (
          <span
            className={`hidden max-w-[13rem] shrink-0 truncate rounded-full px-2 py-0.5 text-[11px] sm:inline-flex ${noteToneClass}`}
            title={note}
            data-task-view-note={error ? "error" : truncated ? "truncated" : "incomplete"}
          >
            {note}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {error ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            data-lcd-key
            onClick={onRetry}
          >
            {t("taskView.retry")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          data-lcd-key
          onClick={onDetails}
        >
          {t("taskView.details")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          data-lcd-key
          onClick={onExit}
        >
          {t("taskView.exit")}
        </Button>
      </div>
    </div>
  );
}
