import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRightIcon } from "../Icons";
import { classNames } from "../../utils/classNames";
import type { UpdateKind } from "../../utils/timelineUpdates";

export type ToggleUpdate = (key: string, open: boolean) => void;

export type ShowMoreUpdates = (groupId: string, nextCount: number) => void;

export type UpdateSenderItem = string | { key: string; name: string; avatar?: ReactNode };

type Head = { count: number; senders: readonly UpdateSenderItem[]; preview: string };

const HEAD_INTERVAL = 1500;

function senderItemKey(item: UpdateSenderItem): string {
  return typeof item === "string" ? item : item.key;
}

function senderItemName(item: UpdateSenderItem): string {
  return typeof item === "string" ? item : item.name;
}

/** Hold a fixed deadline during bursts. Only the heading waits, never the open list. */
function useUpdateHead(next: Head) {
  const [head, setHead] = useState(next);
  const lastChange = useRef<number | undefined>(undefined);
  useEffect(() => {
    const now = Date.now();
    lastChange.current ??= now;
    if (
      next.count === head.count &&
      next.preview === head.preview &&
      head.senders.length === next.senders.length &&
      head.senders.every(
        (item, i) =>
          senderItemKey(item) === senderItemKey(next.senders[i]) &&
          senderItemName(item) === senderItemName(next.senders[i]),
      )
    )
      return;
    const show = () => {
      lastChange.current = Date.now();
      setHead(next);
    };
    const delay = lastChange.current + HEAD_INTERVAL - now;
    if (delay <= 0) {
      show();
      return;
    }
    const timer = window.setTimeout(show, delay);
    return () => window.clearTimeout(timer);
  }, [head, next]);
  return head;
}

const rowClass =
  "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[0.8125rem] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)] motion-reduce:transition-none";

/** Top-level fold rows outdent their 4px hover padding so avatars align flush with x=0 normal messages. */
const flushRowClass = "-mx-1 w-[calc(100%+0.5rem)]";

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      size={14}
      className={classNames(
        "ml-auto shrink-0 text-[var(--color-text-tertiary)] transition-transform duration-150 motion-reduce:transition-none",
        open && "rotate-90",
      )}
    />
  );
}

function SenderTile({ name, avatar }: { name: string; avatar?: ReactNode }) {
  if (avatar) {
    return (
      <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center">
        {avatar}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="lcd-tile inline-flex size-[1.125rem] shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-tertiary)] text-[0.625rem] font-semibold text-[var(--color-text-secondary)] ring-1 ring-[var(--color-bg-primary)]"
    >
      {Array.from(name.trim())[0]?.toUpperCase() || "·"}
    </span>
  );
}

export function UpdateFoldHeader({
  activity,
  foldKey,
  kind = "send",
  count,
  open,
  onToggle,
  senders,
  preview,
  title,
}: Head & {
  activity?: ReactNode;
  foldKey: string;
  kind?: UpdateKind;
  open: boolean;
  onToggle: ToggleUpdate;
  title?: string;
}) {
  const { t } = useTranslation("chat");
  const head = useUpdateHead({ count, preview, senders });
  const liveAvatarByKey = new Map<string, ReactNode>();
  for (const item of senders) {
    if (typeof item !== "string" && item.avatar !== undefined) {
      liveAvatarByKey.set(item.key, item.avatar);
    }
  }
  const countLabel = t(`timelineUpdates.${kind}`, { count: head.count });
  return (
    <button
      type="button"
      data-update-fold={foldKey}
      onClick={() => onToggle(foldKey, !open)}
      className={classNames(rowClass, flushRowClass)}
      aria-expanded={open}
      aria-label={activity ? undefined : `${countLabel} · ${head.preview}`}
      title={activity ? undefined : title}
    >
      <span className="flex shrink-0 -space-x-1.5" aria-hidden="true">
        {head.senders.map((item) => {
          const key = senderItemKey(item);
          const avatar =
            liveAvatarByKey.get(key) ?? (typeof item === "string" ? undefined : item.avatar);
          return <SenderTile key={key} name={senderItemName(item)} avatar={avatar} />;
        })}
      </span>
      <span
        key={`count:${head.count}`}
        className="shrink-0 font-medium tabular-nums text-[var(--color-text-primary)] motion-safe:animate-[fade-in_160ms_ease-out]"
      >
        {countLabel}
      </span>
      {activity ?? (
        <span
          key={`line:${head.preview}`}
          data-update-preview=""
          className="truncate text-[var(--color-text-secondary)] motion-safe:animate-[fade-in_160ms_ease-out]"
        >
          {head.preview}
        </span>
      )}
      <Chevron open={open} />
    </button>
  );
}

export function UpdateMember({
  activity,
  detailKey,
  sender,
  avatar,
  route,
  context,
  preview,
  title,
  open,
  onToggle,
  detailIncludesSender = false,
  standalone = false,
  children,
}: {
  detailKey: string;
  activity?: ReactNode;
  sender: string;
  avatar?: ReactNode;
  route?: string;
  context?: string;
  preview: string;
  title?: string;
  open: boolean;
  onToggle?: ToggleUpdate;
  detailIncludesSender?: boolean;
  standalone?: boolean;
  children?: ReactNode;
}) {
  const compact = open && detailIncludesSender;
  const label = (
    <>
      <SenderTile name={sender} avatar={avatar} />
      {activity ?? (
        <>
          <span
            className={classNames(
              "truncate font-medium text-[var(--color-text-primary)]",
              !open && "max-w-[40%] shrink-0",
            )}
          >
            {sender}
            {context ? (
              <span className={open ? undefined : "sr-only @sm/update:not-sr-only"}>
                {" "}
                · {context}
              </span>
            ) : null}
          </span>
          {route ? (
            <span className="max-w-[35%] shrink-0 truncate font-normal text-[var(--color-text-tertiary)]">
              {route}
            </span>
          ) : null}
          <span
            className={open ? "sr-only" : "min-w-0 truncate text-[var(--color-text-secondary)]"}
          >
            {preview}
          </span>
        </>
      )}
    </>
  );
  return (
    <div
      data-update-member={detailKey}
      className={classNames(
        "@container/update relative min-w-0",
        !standalone && "ml-3 border-l border-[var(--glass-border-subtle)] pl-2 sm:pl-3",
      )}
    >
      <div className="relative min-w-0">
        {onToggle ? (
          <button
            type="button"
            className={classNames(
              rowClass,
              standalone && !compact && flushRowClass,
              compact &&
                (standalone
                  ? "absolute -inset-x-1 top-0 z-10 h-8 w-[calc(100%+0.5rem)] cursor-pointer justify-end"
                  : "absolute inset-x-0 top-0 z-10 h-8 cursor-pointer justify-end"),
            )}
            title={activity ? undefined : title}
            aria-label={
              activity && !compact
                ? undefined
                : [sender, route, context, preview].filter(Boolean).join(" · ")
            }
            aria-expanded={open}
            onClick={() => onToggle(detailKey, !open)}
          >
            {!compact && label}
            <Chevron open={open} />
          </button>
        ) : (
          <div
            className={classNames(
              "flex min-h-8 min-w-0 items-center gap-2 text-[0.8125rem] text-[var(--color-text-secondary)]",
              !standalone && "px-1",
            )}
          >
            {label}
          </div>
        )}
        {open ? (
          <div
            className={classNames(
              "min-w-0 motion-safe:animate-[fade-in_160ms_ease-out]",
              compact
                ? standalone
                  ? "pr-8"
                  : "px-1 pr-8"
                : standalone
                  ? "py-1.5"
                  : "pl-1 py-1.5 sm:pl-7",
            )}
          >
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Progressive reveal bar inside large expanded folds so hundreds of items never flood the stream at once. */
export function UpdateFoldMore({
  groupId,
  hiddenCount,
  stepCount,
  nextVisibleCount,
  totalCount,
  onShowMore,
}: {
  groupId: string;
  hiddenCount: number;
  stepCount: number;
  nextVisibleCount: number;
  totalCount: number;
  onShowMore?: ShowMoreUpdates;
}) {
  const { t } = useTranslation("chat");
  const showAllAvailable = hiddenCount > stepCount;
  const label = showAllAvailable
    ? t("internalChatter.showEarlier", {
        count: stepCount,
        remaining: hiddenCount,
        defaultValue: `Show ${stepCount} earlier (${hiddenCount} hidden)`,
      })
    : t("internalChatter.showEarlierRemaining", {
        count: hiddenCount,
        defaultValue: `Show ${hiddenCount} earlier`,
      });
  return (
    <div
      data-update-fold-more={groupId}
      className="ml-3 flex min-h-8 min-w-0 items-center gap-2 border-l border-[var(--glass-border-subtle)] pl-2 sm:pl-3"
    >
      <button
        type="button"
        data-update-fold-more-step={groupId}
        disabled={!onShowMore}
        onClick={() => onShowMore?.(groupId, nextVisibleCount)}
        className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left text-[0.8125rem] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)] motion-reduce:transition-none"
      >
        <span className="truncate tabular-nums">{label}</span>
      </button>
      {showAllAvailable ? (
        <button
          type="button"
          data-update-fold-more-all={groupId}
          disabled={!onShowMore}
          onClick={() => onShowMore?.(groupId, totalCount)}
          className="shrink-0 rounded-md px-2 py-1 text-[0.75rem] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)] motion-reduce:transition-none"
        >
          {t("internalChatter.showAll", { defaultValue: "Show all" })}
        </button>
      ) : null}
    </div>
  );
}
