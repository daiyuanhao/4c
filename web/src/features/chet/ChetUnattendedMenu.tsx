import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Moon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import type { ChetGroupContext } from "../../services/api/chet";
import { useUnattendedStore } from "../../stores/useUnattendedStore";
import { classNames } from "../../utils/classNames";

export function ChetUnattendedMenu({
  groups,
  readOnly,
  linksBusy,
  linksFailed,
  onRefresh,
  onLink,
}: {
  groups: readonly ChetGroupContext[];
  readOnly: boolean;
  linksBusy: boolean;
  linksFailed: boolean;
  onRefresh: () => void;
  onLink: () => void;
}) {
  const { t } = useTranslation("modals");
  const [open, setOpen] = useState(false);
  const openingLinks = useRef(false);
  const { unattended, saving, error, setEnabled } = useUnattendedStore();
  const periods = unattended?.group_since;
  const enabled = (id: string) =>
    Boolean(periods && Object.prototype.hasOwnProperty.call(periods, id));
  const total = groups.length;
  const count = groups.filter((group) => enabled(group.group_id)).length;
  const countText = linksFailed || !periods ? "—" : `${count}/${total}`;
  const disabled = readOnly || saving || linksBusy || linksFailed || !periods;
  const label = t("modals:chet.unattended");
  const toggleAll = (next: boolean) => {
    // Send the visible set explicitly. A link added elsewhere after the
    // menu opened must never be silently enabled by a bulk action.
    void setEnabled(
      next,
      groups.map((group) => group.group_id),
    );
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onRefresh();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-unattended={count ? "on" : "off"}
          aria-label={`${label} ${countText}`}
          title={label}
          className={classNames(
            "relative inline-flex h-7 !min-h-0 !min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-xs font-medium transition-colors hover:bg-[var(--glass-tab-bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)] after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']",
            count ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-tertiary)]",
          )}
        >
          <Moon size={14} aria-hidden="true" className="hidden @max-[355px]/chet-header:block" />
          <span className="@max-[355px]/chet-header:hidden">{label}</span>
          <span className="tabular-nums">{countText}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={12}
        aria-label={label}
        data-chet-unattended-menu
        onCloseAutoFocus={(event) => {
          // Returning focus here would immediately dismiss the linked Groups picker.
          if (!openingLinks.current) return;
          openingLinks.current = false;
          event.preventDefault();
          onLink();
        }}
        className="flex max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-[min(20rem,calc(100vw-1.5rem))] flex-col p-0"
      >
        <div className="shrink-0 px-4 pb-2 pt-3">
          <h3 className="text-sm font-semibold">{label}</h3>
          <p className="mt-1 text-xs leading-5 text-[var(--color-text-secondary)]">
            {t("modals:chet.unattendedHint")}
          </p>
        </div>
        {error || linksFailed ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 px-4 pb-2 text-xs text-rose-600 dark:text-rose-400"
          >
            <span>{t("modals:chet.unattendedSyncFailed")}</span>
            <button type="button" className="shrink-0 underline" onClick={onRefresh}>
              {t("common:retry")}
            </button>
          </div>
        ) : null}
        {!unattended || linksFailed ? (
          !error && !linksFailed ? (
            <p className="px-4 pb-4 text-sm">{t("common:loading")}</p>
          ) : null
        ) : !periods ? (
          <div className="px-4 pb-4 text-sm">
            {t("modals:chet.unattendedLegacy")}
            {unattended.enabled && !readOnly && (
              <button
                type="button"
                className="block underline"
                disabled={saving}
                onClick={() => void setEnabled(false)}
              >
                {t("modals:chet.unattendedDisableAll")}
              </button>
            )}
          </div>
        ) : total === 0 ? (
          <div className="px-4 py-3 text-sm text-[var(--color-text-secondary)]">
            {linksBusy ? t("common:loading") : t("modals:chet.unattendedEmpty")}
            {!readOnly && !linksBusy ? (
              <button
                type="button"
                className="ml-2 font-medium text-[var(--color-text-primary)] underline underline-offset-2"
                onClick={() => {
                  openingLinks.current = true;
                  setOpen(false);
                }}
              >
                {t("modals:chet.linkedGroups.button")}
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              aria-busy={saving || linksBusy}
              className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-1"
            >
              {groups.map(({ group_id: id, group_title: title }) => (
                <label
                  key={id}
                  className={classNames(
                    "flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-[var(--color-border-focus)]",
                    !disabled && "cursor-pointer hover:bg-[var(--glass-tab-bg-hover)]",
                  )}
                >
                  <span className="min-w-0 truncate" title={title}>
                    {title}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="peer sr-only"
                    checked={enabled(id)}
                    disabled={disabled}
                    data-unattended-group={id}
                    onChange={(event) => void setEnabled(event.currentTarget.checked, [id])}
                  />
                  <span
                    aria-hidden="true"
                    data-unattended-track=""
                    className="inline-flex h-[15px] w-[26px] shrink-0 items-center rounded-full bg-black/15 transition-colors peer-checked:bg-[var(--color-text-primary)] peer-disabled:opacity-50 dark:bg-white/20 dark:peer-checked:bg-[var(--color-text-primary)]"
                  >
                    <span
                      className={classNames(
                        "h-[11px] w-[11px] rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none",
                        enabled(id)
                          ? "translate-x-[13px] bg-[var(--color-bg-primary)]"
                          : "translate-x-[2px] bg-white shadow-sm dark:bg-white/80",
                      )}
                    />
                  </span>
                </label>
              ))}
            </div>
            {!readOnly && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--glass-border-subtle)] px-2 py-1">
                {[true, false].map((next) => (
                  <button
                    type="button"
                    key={String(next)}
                    data-unattended-all={next ? "on" : "off"}
                    className="min-h-9 rounded-md px-2 text-xs font-medium hover:bg-[var(--glass-tab-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={disabled || (next ? count === total : count === 0)}
                    onClick={() => toggleAll(next)}
                  >
                    {t(
                      next ? "modals:chet.unattendedEnableAll" : "modals:chet.unattendedDisableAll",
                    )}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
