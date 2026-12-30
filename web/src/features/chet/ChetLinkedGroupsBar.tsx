import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowUpRight, Check, Link2, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { useOrderedGroups } from "../../hooks/useOrderedGroups";
import {
  buildChetGroupMentionSuggestions,
  disambiguateGroupLabels,
  getGroupRouteDisplayName,
} from "../../pages/chat/chatMentionSuggestions";
import { CHET_MAX_GROUPS, type ChetGroupContext } from "../../services/api/chet";
import { useGroupStore, useUIStore } from "../../stores";
import { classNames } from "../../utils/classNames";
import type { ChetLinkedGroupsError, ChetLinkedGroupsLoadState } from "./useChetLinkedGroups";

function linkedGroupsErrorMessageKey(error: ChetLinkedGroupsError): string {
  switch (error) {
    case "invalid":
      return "modals:chet.linkedGroups.invalid";
    case "read_only":
      return "modals:chet.linkedGroups.readOnly";
    case "limit_reached":
      return "modals:chet.linkedGroups.limitReached";
    default:
      return "modals:chet.linkedGroups.saveFailed";
  }
}

/**
 * Shared searchable multi-select Popover for pinning Groups to the current Chet.
 * Reuses the exact local Group ordering and duplicate-directory disambiguation from @ mentions.
 */
function ChetLinkedGroupsPopover({
  open,
  onOpenChange,
  linkedGroups,
  loadState = "ready",
  saving,
  error = null,
  disabled = false,
  align = "end",
  onToggle,
  onOpenGroup,
  onRetryLoad,
  onDismissError,
  trigger,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  linkedGroups: readonly ChetGroupContext[];
  loadState?: ChetLinkedGroupsLoadState;
  saving: boolean;
  error?: ChetLinkedGroupsError | null;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  onToggle: (groupId: string) => void;
  onOpenGroup?: (groupId: string) => void;
  onRetryLoad?: () => void;
  onDismissError?: () => void;
  trigger: ReactNode;
  returnFocusRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation(["modals", "common"]);
  const orderedGroups = useOrderedGroups();
  const selectedGroupId = useGroupStore((state) => state.selectedGroupId);
  const webReadOnly = useUIStore((state) => state.webReadOnly);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const linkedSet = useMemo(
    () => new Set(linkedGroups.map((group) => group.group_id)),
    [linkedGroups],
  );
  const atLimit = linkedGroups.length >= CHET_MAX_GROUPS;
  const loadFailed = loadState === "error";
  const toggleDisabled = disabled || webReadOnly || loadState !== "ready";

  const suggestions = useMemo(
    () => buildChetGroupMentionSuggestions(orderedGroups, selectedGroupId, query),
    [orderedGroups, query, selectedGroupId],
  );
  const duplicateQualifiers = useMemo(
    () =>
      disambiguateGroupLabels(
        orderedGroups.map((group) => ({
          groupId: String(group.group_id || "").trim(),
          label: getGroupRouteDisplayName(group),
          scopeUrl: group.active_scope_url,
        })),
        { onlyWhenDuplicateName: true },
      ),
    [orderedGroups],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex((current) => {
      if (!suggestions.length) return 0;
      return Math.min(current, suggestions.length - 1);
    });
  }, [suggestions.length]);

  const handleToggleItem = useCallback(
    (groupId: string) => {
      if (toggleDisabled) return;
      if (!linkedSet.has(groupId) && atLimit) return;
      onToggle(groupId);
    },
    [atLimit, linkedSet, onToggle, toggleDisabled],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      if (!suggestions.length) return;
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      if (!suggestions.length) return;
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === "Enter" && document.activeElement === searchInputRef.current) {
      const target = suggestions[activeIndex];
      if (!target) return;
      event.preventDefault();
      handleToggleItem(target.value);
    }
  };

  const count = linkedGroups.length;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        sideOffset={6}
        collisionPadding={12}
        data-chet-linked-groups-popover
        className="w-[min(19rem,calc(100vw-1.5rem))] p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchInputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusRef.current?.focus();
        }}
        onKeyDown={handleKeyDown}
      >
        <div className="border-b border-[var(--glass-border-subtle)] px-3 py-2">
          <div className="flex items-center gap-2">
            <Search
              size={14}
              aria-hidden="true"
              className="shrink-0 text-[var(--color-text-muted)]"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("modals:chet.linkedGroups.searchPlaceholder")}
              aria-label={t("modals:chet.linkedGroups.searchPlaceholder")}
              data-chet-linked-groups-search
              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                aria-label={t("common:clear")}
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
                className="relative inline-flex h-5 w-5 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] after:absolute after:-inset-2 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
              >
                <X size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {loadFailed ? (
          <div
            role="status"
            data-chet-linked-groups-load-error
            className="flex items-center justify-between gap-2 border-b border-[var(--glass-border-subtle)] bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            <span className="min-w-0 flex-1 break-words">
              {t("modals:chet.linkedGroups.loadFailed")}
            </span>
            {onRetryLoad ? (
              <button
                type="button"
                data-chet-linked-groups-retry
                onClick={onRetryLoad}
                className="shrink-0 !min-h-0 !min-w-0 rounded px-2 py-1 text-[11px] font-medium hover:bg-amber-500/10"
              >
                {t("common:retry")}
              </button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            data-chet-linked-groups-error
            className="flex items-center justify-between gap-2 border-b border-[var(--glass-border-subtle)] bg-rose-500/5 px-3 py-2 text-xs text-rose-600 dark:text-rose-300"
          >
            <span className="min-w-0 flex-1 break-words">
              {t(linkedGroupsErrorMessageKey(error), { max: CHET_MAX_GROUPS })}
            </span>
            {onDismissError ? (
              <button
                type="button"
                onClick={onDismissError}
                className="shrink-0 !min-h-0 !min-w-0 rounded px-2 py-1 text-[11px] font-medium hover:bg-rose-500/10"
              >
                {t("modals:codexVoiceDismissError")}
              </button>
            ) : null}
          </div>
        ) : null}

        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label={t("modals:chet.linkedGroups.title")}
          className="max-h-64 overflow-y-auto p-1.5 scrollbar-subtle"
        >
          {orderedGroups.length === 0 ? (
            <p className="px-2.5 py-5 text-center text-xs text-[var(--color-text-muted)]">
              {t("modals:chet.linkedGroups.empty")}
            </p>
          ) : suggestions.length === 0 ? (
            <p className="px-2.5 py-5 text-center text-xs text-[var(--color-text-muted)]">
              {t("modals:chet.linkedGroups.noMatches")}
            </p>
          ) : (
            suggestions.map((item, index) => {
              const selected = linkedSet.has(item.value);
              const itemDisabled = toggleDisabled || (!selected && atLimit);
              const highlighted = index === activeIndex;
              const qualifier = duplicateQualifiers.get(item.value);
              const accessibleName = qualifier ? `${item.label} (${qualifier})` : item.label;
              return (
                <div
                  key={item.value}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={classNames(
                    "group/row flex items-center gap-1 rounded-lg transition-colors",
                    highlighted && !itemDisabled && "bg-[var(--glass-tab-bg)]",
                  )}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={itemDisabled}
                    data-chet-linked-option={item.value}
                    onClick={() => handleToggleItem(item.value)}
                    className={classNames(
                      "flex min-w-0 flex-1 !min-h-9 !min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-text-secondary)]",
                      selected && "text-[var(--color-text-primary)]",
                      !selected && "text-[var(--color-text-secondary)]",
                      itemDisabled && "cursor-not-allowed opacity-45",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={classNames(
                        "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                        selected
                          ? "border-[var(--color-text-primary)] bg-[var(--color-text-primary)] text-[var(--color-bg-primary)]"
                          : "border-black/20 bg-transparent dark:border-white/25",
                      )}
                    >
                      {selected ? <Check size={11} strokeWidth={2.5} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-[var(--color-text-primary)]">
                        {item.label}
                      </span>
                      {item.meta && item.meta !== item.label ? (
                        <span className="block truncate text-[11px] text-[var(--color-text-muted)]">
                          {item.meta}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {onOpenGroup && selected ? (
                    <button
                      type="button"
                      data-chet-linked-open={item.value}
                      aria-label={t("modals:chet.linkedGroups.open", { name: accessibleName })}
                      title={t("modals:chet.linkedGroups.open", { name: accessibleName })}
                      onClick={() => {
                        onOpenChange(false);
                        onOpenGroup(item.value);
                      }}
                      className="relative mr-1 inline-flex h-6 w-6 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-text-secondary)]"
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        {count > 0 || atLimit || saving ? (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--glass-border-subtle)] px-3 py-1.5 text-[11px] text-[var(--color-text-muted)]">
            <span className="truncate">
              {atLimit
                ? t("modals:chet.linkedGroups.limitReached", { max: CHET_MAX_GROUPS })
                : t("modals:chet.linkedGroups.title")}
            </span>
            <span className="shrink-0 tabular-nums">
              {count}/{CHET_MAX_GROUPS}
            </span>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 顶栏右上角常驻的关联工作组入口：
 * 去掉顶栏下方的独立横条，统一收进轻量图标按钮；已关联时以极克制的计数数字提示，点开弹窗即可勾选/取消或直达工作组。
 */
export function ChetLinkedGroupsPicker({
  open,
  onOpenChange,
  linkedGroups,
  loadState = "ready",
  saving,
  error = null,
  disabled = false,
  compact = false,
  onToggle,
  onOpenGroup,
  onRetryLoad,
  onDismissError,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  linkedGroups: readonly ChetGroupContext[];
  loadState?: ChetLinkedGroupsLoadState;
  saving: boolean;
  error?: ChetLinkedGroupsError | null;
  disabled?: boolean;
  compact?: boolean;
  onToggle: (groupId: string) => void;
  onOpenGroup?: (groupId: string) => void;
  onRetryLoad?: () => void;
  onDismissError?: () => void;
}) {
  const { t } = useTranslation(["modals"]);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const label = t("modals:chet.linkedGroups.button");
  const count = linkedGroups.length;
  const hasAttention = loadState === "error" || error !== null;
  const linkedNames = linkedGroups
    .map((group) => group.group_title?.trim() || group.group_id)
    .join(", ");
  const title = count > 0 ? `${label} · ${linkedNames}` : label;

  return (
    <ChetLinkedGroupsPopover
      open={open}
      onOpenChange={onOpenChange}
      linkedGroups={linkedGroups}
      loadState={loadState}
      saving={saving}
      error={error}
      disabled={disabled}
      align="end"
      onToggle={onToggle}
      onOpenGroup={onOpenGroup}
      onRetryLoad={onRetryLoad}
      onDismissError={onDismissError}
      returnFocusRef={triggerRef}
      trigger={
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled && !hasAttention}
          data-chet-linked-groups-trigger
          data-chet-linked-count={count}
          aria-label={title}
          title={title}
          className={classNames(
            "relative inline-flex !min-h-0 !min-w-0 shrink-0 items-center justify-center text-xs font-medium transition-colors after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-text-secondary)] disabled:pointer-events-none disabled:opacity-45",
            compact
              ? count > 0
                ? "h-7 gap-1 rounded-md px-1.5 after:-inset-1.5"
                : "h-7 w-7 rounded-md px-0 after:-inset-1.5"
              : "h-7 gap-1.5 rounded-full border px-2.5",
            open
              ? compact
                ? "bg-[var(--glass-tab-bg-active)] text-[var(--color-text-primary)]"
                : "border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg-active)] text-[var(--color-text-primary)]"
              : compact
                ? count > 0
                  ? "text-[var(--color-text-secondary)] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-tertiary)] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
                : "border-transparent text-[var(--color-text-secondary)] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]",
          )}
        >
          <Link2
            size={compact ? 15 : 14}
            strokeWidth={1.6}
            aria-hidden="true"
            className="shrink-0"
          />
          {compact && count > 0 ? (
            <span
              data-chet-linked-groups-count
              className="text-[11px] font-medium leading-none tabular-nums"
            >
              {count}
            </span>
          ) : null}
          {!compact ? <span className="whitespace-nowrap">{label}</span> : null}
          {hasAttention && !open ? (
            <span
              aria-hidden="true"
              data-status-dot="attention"
              className="absolute top-1.5 right-1 h-1.5 w-1.5 rounded-full bg-amber-500"
            />
          ) : null}
        </button>
      }
    />
  );
}
