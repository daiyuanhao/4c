import { useTranslation } from "react-i18next";
import { EditIcon, PlayIcon, PlusIcon, RefreshIcon, StopIcon } from "../../components/Icons";
import { HeaderStatusMenu } from "../../components/layout/HeaderStatusMenu";
import type { GroupMenuActionItem } from "../../components/layout/useGroupMenu";
import { useUnattendedStore } from "../../stores/useUnattendedStore";
import { classNames } from "../../utils/classNames";
import { GROUP_STATUS_LABEL_KEYS, type GroupStatus } from "../../utils/groupStatus";
import type { CodexVoiceSessionController } from "../codexVoice/useCodexVoiceSessionController";
import { chetLifecycleHeld, type ChetLifecycle } from "./chetLifecycle";
import { useChetName, useChetScope } from "./chetScope";
import { useChetRestart } from "./useChetRestart";
import type { ChetConversation } from "./useChetConversation";

type Props = { controller: CodexVoiceSessionController; chet: ChetConversation };

export function ChetUnattendedSwitch() {
  const { t } = useTranslation("modals");
  const unattended = useUnattendedStore((state) => state.unattended);
  const unattendedSaving = useUnattendedStore((state) => state.saving);
  const unattendedError = useUnattendedStore((state) => state.error);
  const setUnattended = useUnattendedStore((state) => state.setEnabled);
  const enabled = Boolean(unattended?.enabled);
  const disabled = !unattended || unattendedSaving;

  return (
    <label
      title={
        unattendedError
          ? t("modals:chet.unattendedFailed", { error: unattendedError })
          : t("modals:chet.unattendedHint")
      }
      data-unattended={enabled ? "on" : "off"}
      className={classNames(
        // 顶栏专用 26×15 纯黑白迷你无描边滑块，保留原生 checkbox[role=switch] 与触屏伪元素热区。
        "relative inline-flex h-7 !min-h-0 !min-w-0 shrink-0 cursor-pointer select-none items-center gap-2 whitespace-nowrap rounded-md px-1.5 text-xs font-medium transition-colors after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-[var(--color-text-secondary)]",
        disabled && "pointer-events-none opacity-45",
        unattendedError
          ? "text-rose-500"
          : enabled
            ? "text-[var(--color-text-primary)]"
            : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]",
      )}
    >
      <input
        type="checkbox"
        role="switch"
        checked={enabled}
        disabled={disabled}
        onChange={(event) => void setUnattended(event.target.checked)}
        aria-label={t("modals:chet.unattended")}
        className="sr-only"
      />
      <span>{t("modals:chet.unattended")}</span>
      <span
        aria-hidden="true"
        data-unattended-track=""
        className={classNames(
          "relative inline-flex h-[15px] w-[26px] shrink-0 items-center rounded-full transition-colors duration-150",
          enabled ? "bg-[var(--color-text-primary)]" : "bg-black/15 dark:bg-white/15",
        )}
      >
        <span
          className={classNames(
            "h-[11px] w-[11px] rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none",
            enabled
              ? "translate-x-[13px] bg-[var(--color-bg-primary)]"
              : "translate-x-[2px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] dark:bg-white/75",
          )}
        />
      </span>
    </label>
  );
}

function chetLifecycleToGroupStatus(
  lifecycle: ChetLifecycle,
  settledLifecycle: ChetLifecycle | null,
): GroupStatus {
  const shown = chetLifecycleHeld(lifecycle) ? (settledLifecycle ?? lifecycle) : lifecycle;
  switch (shown) {
    case "running":
      return { key: "run" };
    case "stopped":
      return { key: "stop" };
    case "not_started":
      return { key: "offline" };
    case "stop_pending":
    case "paused_busy":
      return { key: "paused" };
    default:
      return { key: "unknown" };
  }
}

/**
 * Chet header status pill and run-control menu, reusing the exact same HeaderStatusMenu
 * primitive as Group headers so both surfaces share status indicators, menu layout, and
 * keyboard interactions.
 */
export function ChetHeadActions({ controller, chet, onEdit }: Props & { onEdit?: () => void }) {
  const name = useChetName();
  const further = useChetScope();
  const { t } = useTranslation(["layout", "modals", "actors"]);
  const restart = useChetRestart(controller, chet);

  const held = chetLifecycleHeld(chet.lifecycle);
  const shown = held ? (chet.settledLifecycle ?? chet.lifecycle) : chet.lifecycle;
  const startingNew = Boolean(controller.startingNewAnalyst);
  const inFlight = chet.lifecycleAction !== null || startingNew;
  const busy = inFlight || held;

  const status = chetLifecycleToGroupStatus(chet.lifecycle, chet.settledLifecycle);
  const transitionLabel =
    chet.lifecycleAction === "start"
      ? t("actors:launching")
      : chet.lifecycleAction === "stop"
        ? t("modals:codexVoicePhase.stopping")
        : chet.lifecycleAction === "restart"
          ? t("modals:chet.restarting")
          : startingNew
            ? t("modals:chet.startingNewSession")
            : undefined;
  const stateWord = transitionLabel ?? t(`layout:${GROUP_STATUS_LABEL_KEYS[status.key]}`);
  const controlLabel = t("layout:groupRun.control", { group: name, state: stateWord });

  const callHint = controller.isEngaged ? t("modals:chet.callHoldsChet") : undefined;
  const newHint = chet.status?.restart_required
    ? t("modals:chet.edit.restartRequired")
    : (callHint ?? (controller.analystWorking ? t("modals:chet.newSessionWorking") : undefined));

  const actions: GroupMenuActionItem[] = [];
  if (onEdit) {
    actions.push({
      label: t("modals:chet.edit.menu"),
      itemKey: "edit",
      icon: <EditIcon size={15} />,
      section: "run",
      onClick: onEdit,
    });
  }
  if (shown === "stopped" || shown === "not_started") {
    actions.push({
      label: t("actors:launch"),
      itemKey: "start",
      icon: <PlayIcon size={15} />,
      disabled: busy,
      section: "run",
      onClick: () => void chet.startChet(),
    });
  } else if (shown === "stop_pending") {
    actions.push({
      label: t("modals:chet.lifecycle.retryStop"),
      itemKey: "stop",
      icon: <StopIcon size={15} />,
      disabled: busy,
      tone: "danger",
      section: "stop",
      onClick: () => void chet.stopChet(),
    });
  } else if (shown === "running") {
    if (controller.analyst) {
      actions.push({
        label: t("actors:newSession"),
        itemKey: "new-session",
        icon: <PlusIcon size={15} />,
        disabled:
          busy ||
          controller.isEngaged ||
          controller.analystWorking ||
          Boolean(chet.status?.restart_required),
        title: newHint,
        section: "run",
        onClick: () => {
          if (window.confirm(t("modals:codexVoiceNewAnalystConfirm"))) {
            void controller.startNewAnalyst();
          }
        },
      });
    }
    if (chet.status?.generation) {
      actions.push({
        label: t("actors:relaunch"),
        itemKey: "restart",
        icon: <RefreshIcon size={15} />,
        disabled: busy || controller.isEngaged,
        title: callHint,
        section: "run",
        onClick: restart,
      });
    }
    actions.push({
      label: t("modals:chet.lifecycle.stop", { name }),
      itemKey: "stop",
      icon: <StopIcon size={15} />,
      disabled: busy,
      tone: "danger",
      section: "stop",
      onClick: () => void chet.stopChet(),
    });
  }

  return (
    <HeaderStatusMenu
      controlId={further ? `chet:${further.id}` : "chet:default"}
      status={status}
      menuLabel={controlLabel}
      triggerLabel={controlLabel}
      labelOverride={transitionLabel}
      busy={busy}
      actions={actions}
    />
  );
}
