import { useTranslation } from "react-i18next";
import { useOptimisticDeviceCount } from "../../features/sharedGroups/useGroupDelivery";
import type { LedgerEvent } from "../../types";
import { classNames } from "../../utils/classNames";
import { CheckIcon, ClockIcon } from "../Icons";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/** 共享群聊中本人发出消息的成员设备送达摘要（仅反映设备接收，不推断真人阅读）。 */
export interface SharedDeliverySummary {
  received: readonly string[];
  pending: readonly string[];
}

// Size the slot from both localized labels, including the widest count. Only the
// actual status becomes visible, selectable or available to assistive technology.
function DeliveryLabel({ received, total }: { received?: number; total: number }) {
  const { t } = useTranslation("chat");
  const waiting = t("sharedDelivery.unconfirmed");
  const delivered = (count: number) =>
    total === 1
      ? t("sharedDelivery.deliveredOne")
      : t("sharedDelivery.deliveredCount", { delivered: count, total });
  const Mark = received === total ? CheckIcon : ClockIcon;
  return (
    <>
      <Mark size={13} aria-hidden="true" className="shrink-0" />
      <span
        className="grid min-w-0 grid-cols-1 text-start whitespace-nowrap tabular-nums before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-waiting)] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-delivered)]"
        data-waiting={waiting}
        data-delivered={delivered(total)}
      >
        <span className="col-start-1 row-start-1 truncate">
          {received == null ? null : received === 0 ? waiting : delivered(received)}
        </span>
      </span>
    </>
  );
}

export function SharedDeliverySpace({
  event,
  footer = false,
}: {
  event: LedgerEvent;
  footer?: boolean;
}) {
  const total = useOptimisticDeviceCount(event);
  if (!total) return null;
  const slot = (
    <span
      aria-hidden="true"
      className={classNames(
        "invisible flex min-w-0 max-w-full items-center gap-1 px-1 py-0.5 text-xs leading-4",
        footer && "touch-target-sm",
      )}
    >
      <DeliveryLabel total={total} />
    </span>
  );
  return footer ? <div className="mt-1 flex justify-end px-1">{slot}</div> : slot;
}

export function SharedDeliveryStatus({
  delivery,
  readOnly,
  align = "end",
}: {
  delivery?: SharedDeliverySummary | null;
  readOnly?: boolean;
  align?: "start" | "end";
}) {
  const { t } = useTranslation("chat");
  if (!delivery) return null;

  const receivedCount = delivery.received.length;
  const pendingCount = delivery.pending.length;
  const total = receivedCount + pendingCount;
  if (total === 0) return null;

  const allReceived = pendingCount === 0;
  const tone = allReceived ? "ok" : "muted";
  const detailAriaLabel = t("sharedDelivery.showDetails", { delivered: receivedCount, total });
  const label = <DeliveryLabel received={receivedCount} total={total} />;

  if (readOnly) {
    return (
      <span
        className={classNames(
          "inline-flex min-w-0 max-w-full items-center gap-1 px-1 py-0.5 text-xs font-medium tracking-tight",
          allReceived ? "text-[var(--color-text-secondary)]" : "text-[var(--color-text-tertiary)]",
        )}
        data-status-tone={tone}
        data-shared-delivery={allReceived ? "all" : "partial"}
      >
        {label}
      </span>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={classNames(
            "touch-target-sm relative inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1 py-0.5 text-xs leading-4 transition-colors",
            "hover:bg-[var(--glass-tab-bg-hover)] data-[state=open]:bg-[var(--glass-tab-bg-hover)]",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-1",
            "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]",
          )}
          data-status-tone={tone}
          data-shared-delivery={allReceived ? "all" : "partial"}
          aria-label={detailAriaLabel}
          title={detailAriaLabel}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align={align}
        sideOffset={6}
        collisionPadding={12}
        data-shared-delivery-popover
        aria-label={detailAriaLabel}
        className="w-64 max-w-[calc(100vw-2rem)] p-3 text-xs"
      >
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-[var(--color-text-primary)]">
            {t("sharedDelivery.title")}
            <span className="tabular-nums text-[var(--color-text-secondary)]">
              {receivedCount}/{total}
            </span>
          </div>
          {delivery.received.length > 0 ? (
            <div data-shared-delivery-group="received" className="space-y-1">
              <div className="text-[11px] font-medium text-[var(--color-text-tertiary)]">
                {t("sharedDelivery.receivedHeading", { count: delivery.received.length })}
              </div>
              <ul className="space-y-1">
                {delivery.received.map((name, index) => (
                  <li
                    key={`received-${index}-${name}`}
                    className="flex items-center justify-between gap-2 text-[var(--color-text-primary)]"
                  >
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]" title={name}>
                      {name}
                    </span>
                    <span
                      aria-hidden="true"
                      className="shrink-0 text-[11px] font-semibold text-[var(--color-text-secondary)]"
                    >
                      ✓
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {delivery.received.length > 0 && delivery.pending.length > 0 ? (
            <div className="border-t border-[var(--glass-border-subtle)]" />
          ) : null}
          {delivery.pending.length > 0 ? (
            <div data-shared-delivery-group="pending" className="space-y-1">
              <div className="text-[11px] font-medium text-[var(--color-text-tertiary)]">
                {t("sharedDelivery.pendingHeading", { count: delivery.pending.length })}
              </div>
              <ul className="space-y-1">
                {delivery.pending.map((name, index) => (
                  <li
                    key={`pending-${index}-${name}`}
                    className="flex items-center justify-between gap-2 text-[var(--color-text-secondary)]"
                  >
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]" title={name}>
                      {name}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="border-t border-[var(--glass-border-subtle)] pt-2 leading-5 text-balance text-[var(--color-text-secondary)]">
            {t("sharedDelivery.explanation")}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
