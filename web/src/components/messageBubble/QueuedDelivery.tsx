import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../../types";
import { prioritizeMessage } from "../../services/api/context";
import { InterruptNext } from "../../features/turnActivity/InterruptNext";

type Priority = "steer" | "next";

export function QueuedDelivery({
  groupId,
  eventId,
  actorId,
  actor,
  name,
  priority,
  onShowRecipients,
}: {
  groupId?: string;
  eventId?: string;
  actorId: string;
  actor?: Actor;
  name?: string;
  priority?: Priority;
  onShowRecipients?: () => void;
}) {
  const { t } = useTranslation("chat");
  const [result, setResult] = useState<Priority | "requesting" | "changed" | "unconfirmed">();
  const state = priority ?? result;
  const runtime = actor?.effective_runtime ?? actor?.runtime;
  const structured = (actor?.effective_runtime_mode ?? actor?.runtime_mode) === "structured";
  const insert = runtime === "pi" || (structured && (runtime === "codex" || runtime === "claude"));
  const action = t(insert ? "priorityDelivery.insert" : "priorityDelivery.prioritize");
  const label = state
    ? [name, t(`priorityDelivery.${state}`)].filter(Boolean).join(" · ")
    : name
      ? t("deliveryQueuedBusyFor", { names: name })
      : t("deliveryQueuedBusy");

  async function promote() {
    if (state || !groupId || !eventId) return;
    setResult("requesting");
    try {
      const response = await prioritizeMessage(groupId, eventId, actorId);
      if (response.ok) setResult(response.result.priority ?? "unconfirmed");
      else setResult(response.error.code === "delivery_not_queued" ? "changed" : "unconfirmed");
    } catch {
      setResult("unconfirmed");
    }
  }

  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 text-[0.6875rem] leading-4">
      <button
        type="button"
        className="touch-target-sm min-w-0 truncate text-left text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-secondary)]"
        data-delivery-queued-busy
        onClick={onShowRecipients}
        aria-live="polite"
        title={label}
      >
        {label}
      </button>
      {groupId && eventId && !state && (
        <button
          type="button"
          className="touch-target-sm shrink-0 rounded font-medium text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-text-primary)] hover:underline focus-visible:underline"
          data-delivery-prioritize={actorId}
          title={t("priorityDelivery.hint")}
          aria-label={name ? t("priorityDelivery.forActor", { name }) : action}
          onClick={(event) => {
            event.stopPropagation();
            void promote();
          }}
        >
          {action}
        </button>
      )}
      {groupId && eventId && (!state || state === "next") ? (
        <InterruptNext groupId={groupId} eventId={eventId} actorId={actorId} />
      ) : null}
    </span>
  );
}
