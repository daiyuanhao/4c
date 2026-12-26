import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import {
  actionKind,
  formatAutomationRuleTitle,
  formatAutomationSchedule,
  formatAutomationSuppression,
  isAutomationRuleExpired,
} from "../../components/modals/settings/automationUtils";
import type { AutomationRule, AutomationRuleStatus } from "../../types";
import { classNames } from "../../utils/classNames";
import { TimerRow, type Timer } from "./TimerRow";
import type { useGroupTimers } from "./useGroupTimers";

type Timers = ReturnType<typeof useGroupTimers>;
type Texts = ReturnType<typeof useTranslation>["t"];
type Entry = Timer & { groupId: string; groupTitle?: string; ruleId: string };

function timerAction(rule: AutomationRule, status: AutomationRuleStatus, t: Texts): string {
  const kind = actionKind(rule.action);
  if (kind === "group_state") return t("chat:timers.groupState");
  if (kind === "actor_control") return t("chat:timers.actorControl");
  if (kind === "task_upkeep") return t("chat:timers.taskUpkeep");
  const to = (rule.to ?? []).filter(Boolean).join(", ");
  if (status.fallback_to_foreman) {
    return to
      ? `${t("chat:timers.remind", { to })} · ${t("chat:timers.fallbackToForeman")}`
      : t("chat:timers.fallbackToForeman");
  }
  return to ? t("chat:timers.remind", { to }) : "";
}

function timerHeldLabel(
  rule: AutomationRule,
  status: AutomationRuleStatus,
  expired: boolean,
  t: Texts,
  settings: Texts,
): string | undefined {
  if (expired) return t("chat:timers.expired");
  if (!status.suppressed_reason) return undefined;
  if (status.suppressed_reason === "group_paused") return t("layout:statusPaused");
  if (status.suppressed_reason === "group_stopped") return t("layout:statusStopped");
  if (status.suppressed_reason === "idle_standup") return t("chat:timers.idle");
  if (status.suppressed_reason === "no_recipient") {
    // 存在结构化诊断时直接展示细化原因，旧后端无详情时回退原简短文案。
    if (status.suppressed_detail) {
      return formatAutomationSuppression(status, settings, rule) ?? t("chat:timers.noRecipient");
    }
    return t("chat:timers.noRecipient");
  }
  return undefined;
}

/** Timers that will run first, those held back or off after them; completed and disabled-expired one-shots stay out. */
function listTimers(
  groups: readonly { id: string; title?: string }[],
  byGroup: Timers["byGroup"],
  t: Texts,
): Entry[] {
  const settings = ((key: string, options?: Record<string, unknown>) =>
    t(key.includes(":") ? key : `settings:${key}`, options)) as Texts;
  const entries = groups.flatMap(({ id, title }) => {
    const { automation, clockAhead } = byGroup[id] ?? {};
    const serverNow = automation?.server_now;
    return (automation?.ruleset.rules ?? []).flatMap((rule): Entry[] => {
      const status = automation?.status[rule.id] ?? {};
      const enabled = rule.enabled !== false;
      const expired = isAutomationRuleExpired(rule, status, serverNow);
      // 已完成、以及已过期且已关闭的历史一次性规则不再塞进右侧定时栏。
      if (status.completed || (expired && !enabled)) return [];
      const next = Date.parse(status.next_fire_at ?? "");
      return [
        {
          groupId: id,
          groupTitle: title,
          ruleId: rule.id,
          name: formatAutomationRuleTitle(rule, settings),
          detail: [
            title,
            formatAutomationSchedule(rule.trigger, settings),
            timerAction(rule, status, t),
          ]
            .filter(Boolean)
            .join(" · "),
          enabled,
          nextAt: Number.isNaN(next) || expired ? null : next - (clockAhead ?? 0),
          held: timerHeldLabel(rule, status, expired, t, settings),
          error: status.last_error || undefined,
        },
      ];
    });
  });
  const rank = (entry: Entry) => (!entry.enabled ? 2 : entry.held || entry.nextAt === null ? 1 : 0);
  return entries.sort(
    (left, right) => rank(left) - rank(right) || (left.nextAt ?? 0) - (right.nextAt ?? 0),
  );
}

const entryKey = (entry: Entry) => `${entry.groupId}\n${entry.ruleId}`;

/** The timers of one Group, or of several with each Group's title. Those off are folded away. */
export function GroupTimers({
  groups,
  timers,
  readOnly,
  emptyText,
  onOpen,
}: {
  groups: readonly { id: string; title?: string }[];
  timers: Timers;
  readOnly?: boolean;
  emptyText: string;
  /** Opens the Group's own timer settings. */
  onOpen(groupId: string): void;
}) {
  const { t } = useTranslation(["chat", "settings", "layout", "common"]);
  const offId = useId();
  const [showOff, setShowOff] = useState(false);
  // One switched off here stays in place, so it can be switched back on.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const entries = listTimers(groups, timers.byGroup, t);
  const shown = entries.filter((entry) => entry.enabled || touched.has(entryKey(entry)));
  const off = entries.filter((entry) => !shown.includes(entry));
  const states = groups.map(({ id }) => timers.byGroup[id]);
  const failed = states.some((state) => state?.failed);
  const waiting = states.some((state) => !state);
  const single = groups.length === 1 ? groups[0].id : "";

  const row = (entry: Entry) => (
    <TimerRow
      key={entryKey(entry)}
      timer={entry}
      disabled={readOnly}
      onToggle={(enabled) => {
        if (!enabled) setTouched((current) => new Set(current).add(entryKey(entry)));
        void timers.setEnabled(entry.groupId, entry.ruleId, enabled);
      }}
      onOpen={() => onOpen(entry.groupId)}
    />
  );

  return (
    <div className="space-y-1" data-group-timers>
      {timers.saveFailed ? (
        <p role="alert" className="px-2.5 py-1 text-xs text-rose-600 dark:text-rose-300">
          {t("chat:timers.saveFailed")}
        </p>
      ) : null}
      {shown.length ? <ul className="space-y-0.5">{shown.map(row)}</ul> : null}
      {off.length ? (
        <>
          <button
            type="button"
            aria-expanded={showOff}
            aria-controls={offId}
            onClick={() => setShowOff(!showOff)}
            className="flex w-full items-center gap-1 rounded-lg px-2.5 py-2 text-left text-xs text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-border-focus)]"
            data-timers-off
          >
            {t("chat:timers.offCount", { count: off.length })}
            <ChevronRight
              size={13}
              aria-hidden="true"
              className={classNames(
                "transition-transform motion-reduce:transition-none",
                showOff && "rotate-90",
              )}
            />
          </button>
          <ul id={offId} hidden={!showOff} className="space-y-0.5">
            {showOff ? off.map(row) : null}
          </ul>
        </>
      ) : null}
      {failed ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-xs text-[var(--color-text-tertiary)]">
          <span>{t("chat:timers.loadFailed")}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void timers.refresh()}>
            {t("common:retry")}
          </Button>
        </div>
      ) : waiting ? (
        entries.length ? null : (
          <p className="px-2.5 py-2 text-xs text-[var(--color-text-tertiary)]">
            {t("chat:taskView.loading")}
          </p>
        )
      ) : entries.length ? null : (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-xs text-[var(--color-text-tertiary)]">
          <span>{emptyText}</span>
          {single && !readOnly ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpen(single)}>
              {t("chat:timers.create")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
