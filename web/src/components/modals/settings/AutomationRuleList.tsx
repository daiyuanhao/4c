import { ChevronRight } from "lucide-react";
import React, { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { AutomationRule, AutomationRuleStatus } from "../../../types";
import { classNames } from "../../../utils/classNames";
import { Button } from "../../ui/button";
import {
  actionKind,
  formatAutomationLastRun,
  formatAutomationNext,
  formatAutomationRuleTitle,
  formatAutomationSchedule,
  formatAutomationSuppression,
  getActorOperationCopy,
  getGroupStateCopy,
  isAutomationRuleExpired,
} from "./automationUtils";
import { cardClass, dangerButtonClass, secondaryButtonClass } from "./types";

interface AutomationRuleListProps {
  isDark: boolean;
  groupState?: string;
  visibleRules: AutomationRule[];
  status: Record<string, AutomationRuleStatus>;
  /** The daemon's clock when `status` was computed. */
  serverNow?: string;
  rulesBusy: boolean;
  showCompletedRules: boolean;
  completedRuleIds: string[];
  onToggleShowCompleted: (value: boolean) => void;
  onClearCompleted: () => void;
  onToggleRuleEnabled: (ruleId: string, enabled: boolean) => void;
  onEditRule: (ruleId: string, opener: HTMLButtonElement) => void;
  /** Sends a saved notify rule's notification once, outside its schedule. */
  onRunRule?: (ruleId: string) => void;
  /** The outcome of the last run started from this list, shown on that rule. */
  runNotice?: { ruleId: string; text: string; tone: "ok" | "warning" } | null;
  onDeleteRule: (ruleId: string) => void;
}

type RuleBucket = "active" | "attention" | "history";

function classifyRule(
  rule: AutomationRule,
  ruleStatus: AutomationRuleStatus,
  serverNow?: string,
): { bucket: RuleBucket; expired: boolean } {
  const completed = Boolean(ruleStatus.completed);
  const expired = isAutomationRuleExpired(rule, ruleStatus, serverNow);
  const enabled = rule.enabled !== false;
  if (completed || !enabled) return { bucket: "history", expired };
  if (expired || Boolean(ruleStatus.suppressed_reason) || Boolean(ruleStatus.last_error)) {
    return { bucket: "attention", expired };
  }
  return { bucket: "active", expired: false };
}

function isLongMessage(message: string): boolean {
  return message.length > 96 || message.split(/\r?\n/).length > 2;
}

export function AutomationRuleList({
  isDark,
  groupState,
  visibleRules,
  status,
  serverNow,
  rulesBusy,
  showCompletedRules,
  completedRuleIds,
  onToggleShowCompleted,
  onClearCompleted,
  onToggleRuleEnabled,
  onEditRule,
  onRunRule,
  runNotice,
  onDeleteRule,
}: AutomationRuleListProps) {
  const { t } = useTranslation("settings");
  const historyPanelId = useId();
  const [expandedMessages, setExpandedMessages] = useState<ReadonlySet<string>>(new Set());
  const actorOperationCopy = getActorOperationCopy(t);
  const groupStateCopy = getGroupStateCopy(t);

  const toggleMessage = (ruleId: string) => {
    setExpandedMessages((current) => {
      const next = new Set(current);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  };

  const activeRules: AutomationRule[] = [];
  const attentionRules: AutomationRule[] = [];
  const historyRules: AutomationRule[] = [];
  for (const rule of visibleRules) {
    const rid = String(rule.id || "").trim();
    const { bucket } = classifyRule(rule, status[rid] || {}, serverNow);
    if (bucket === "active") activeRules.push(rule);
    else if (bucket === "attention") attentionRules.push(rule);
    else historyRules.push(rule);
  }

  // 全新工作组仅有默认关闭的少量常驻规则时默认展开，避免页面留白；存在大量或可清理历史时默认折叠。
  const autoOpenSmallInitial =
    activeRules.length === 0 &&
    attentionRules.length === 0 &&
    historyRules.length > 0 &&
    historyRules.length <= 4 &&
    completedRuleIds.length === 0;
  const historyExpanded = showCompletedRules || autoOpenSmallInitial;

  const renderRuleCard = (rule: AutomationRule) => {
    const ruleId = String(rule.id || "").trim();
    const ruleStatus = status[ruleId] || {};
    const recipients = Array.isArray(rule.to)
      ? rule.to.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    const triggerKind = String(rule.trigger?.kind || "interval");
    const kind = actionKind(rule.action);
    const snippetRef = String(
      kind === "notify" && rule.action && "snippet_ref" in rule.action
        ? rule.action.snippet_ref || ""
        : "",
    ).trim();
    const message = String(
      kind === "notify" && rule.action && "message" in rule.action ? rule.action.message || "" : "",
    ).trim();
    const enabled = rule.enabled !== false;
    const lastRun = formatAutomationLastRun(ruleStatus, t);
    const runBlocked = groupState === "paused" || groupState === "stopped";
    const scheduleLabel = formatAutomationSchedule(rule.trigger, t);
    const title = formatAutomationRuleTitle(rule, t);
    const showIdTag = Boolean(ruleId) && ruleId !== title;
    const hasError = Boolean(ruleStatus.last_error);
    const completed = Boolean(ruleStatus.completed);
    const expired = isAutomationRuleExpired(rule, ruleStatus, serverNow);
    const suppressionText = formatAutomationSuppression(ruleStatus, t, rule);
    const maxRuns = rule.trigger && rule.trigger.kind !== "at" ? rule.trigger.max_runs : undefined;
    const messageExpanded = expandedMessages.has(ruleId);
    const canExpandMessage = kind === "notify" && Boolean(message) && isLongMessage(message);

    let actionSummary: string | null = null;
    if (kind === "notify") {
      const recipientsLabel =
        recipients.length > 0 ? recipients.join(", ") : t("ruleList.noRecipients");
      const fallbackTag = ruleStatus.fallback_to_foreman
        ? ` (${t("ruleList.fallbackToForeman")})`
        : "";
      const base = `${t("ruleList.remindRecipients", { recipients: recipientsLabel })}${fallbackTag}`;
      actionSummary = snippetRef
        ? `${base} · ${t("ruleList.snippetLabel", { id: snippetRef })}`
        : !message
          ? `${base} · ${t("ruleList.messageNotSet")}`
          : base;
    } else if (kind === "group_state") {
      const stateValue = String(
        rule.action && "state" in rule.action ? rule.action.state || "paused" : "paused",
      );
      const normalizedState = (
        ["active", "idle", "paused", "stopped"].includes(stateValue) ? stateValue : "paused"
      ) as "active" | "idle" | "paused" | "stopped";
      actionSummary = t("ruleList.groupStatusAction", {
        label: groupStateCopy[normalizedState].label,
      });
    } else if (kind === "actor_control") {
      const operation = String(
        rule.action && "operation" in rule.action ? rule.action.operation || "restart" : "restart",
      );
      const targets = Array.isArray(
        rule.action && "targets" in rule.action ? rule.action.targets : [],
      )
        ? (rule.action as { targets?: string[] }).targets
            ?.map((x) => String(x || "").trim())
            .filter(Boolean) || []
        : [];
      const normalizedOperation = (
        ["start", "stop", "restart"].includes(operation) ? operation : "restart"
      ) as "start" | "stop" | "restart";
      actionSummary = t("ruleList.actorControlAction", {
        label: actorOperationCopy[normalizedOperation].label,
        targets: targets.length > 0 ? targets.join(", ") : t("ruleList.noTargets"),
      });
    } else if (kind === "task_upkeep") {
      actionSummary = t("ruleEditor.tidyTasks");
    }

    const stateLabel = completed
      ? t("ruleList.completedLabel")
      : expired
        ? t("ruleList.expiredLabel")
        : enabled
          ? t("ruleList.on")
          : t("ruleList.off");

    const nextText = formatAutomationNext(ruleStatus, t, serverNow, rule);

    return (
      <div
        key={ruleId}
        data-automation-rule={ruleId}
        className={classNames(cardClass(isDark), (completed || !enabled) && "opacity-85")}
      >
        {/* On a phone the controls wrap below the title instead of squeezing it. */}
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-[11rem] flex-1 break-words">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                {title}
              </span>
              {showIdTag ? (
                <span className="font-mono text-[11px] text-[var(--color-text-tertiary)]">
                  {ruleId}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--color-text-muted)]">
              <span>{scheduleLabel}</span>
              <span aria-hidden="true">·</span>
              <span
                className={classNames(
                  expired
                    ? "font-medium text-amber-700 dark:text-amber-300"
                    : completed
                      ? "text-[var(--color-text-tertiary)]"
                      : undefined,
                )}
              >
                {stateLabel}
              </span>
              {maxRuns !== undefined ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t("ruleList.runProgress", { done: ruleStatus.fired_count || 0, max: maxRuns })}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label className="flex items-center gap-1.5 pr-1 text-xs text-[var(--color-text-tertiary)]">
              <input
                type="checkbox"
                checked={enabled}
                disabled={completed && triggerKind !== "at"}
                title={
                  completed && triggerKind !== "at" ? t("ruleList.completedLimitHint") : undefined
                }
                onChange={(e) => onToggleRuleEnabled(ruleId, e.target.checked)}
              />
              {t("ruleList.on")}
            </label>
            {kind === "notify" && onRunRule ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-w-0 whitespace-normal disabled:pointer-events-auto"
                disabled={rulesBusy || runBlocked}
                title={
                  runBlocked
                    ? t(groupState === "paused" ? "automation.runPaused" : "automation.runStopped")
                    : t("ruleList.runNowHint")
                }
                onClick={() => onRunRule(ruleId)}
              >
                {t("ruleList.runNow")}
              </Button>
            ) : null}
            <button
              type="button"
              className={secondaryButtonClass("sm")}
              onClick={(event) => onEditRule(ruleId, event.currentTarget)}
            >
              {t("common:edit")}
            </button>
            <button
              type="button"
              className={dangerButtonClass("sm")}
              onClick={() => onDeleteRule(ruleId)}
              title={t("automation.deleteRuleTitle")}
            >
              {t("common:delete")}
            </button>
          </div>
        </div>

        {actionSummary ? (
          <div className="mt-2 text-xs text-[var(--color-text-secondary)] break-words">
            {actionSummary}
          </div>
        ) : null}

        {kind === "notify" && message ? (
          <div className="mt-1 text-xs text-[var(--color-text-muted)]">
            <p
              data-rule-message={ruleId}
              className={classNames(
                "whitespace-pre-wrap break-words leading-relaxed",
                !messageExpanded && "line-clamp-2",
              )}
            >
              {message}
            </p>
            {canExpandMessage ? (
              <button
                type="button"
                data-rule-message-toggle={ruleId}
                onClick={() => toggleMessage(ruleId)}
                className="mt-0.5 text-[11px] text-[var(--color-text-tertiary)] underline-offset-2 hover:text-[var(--color-text-primary)] hover:underline"
              >
                {messageExpanded ? t("ruleList.collapseMessage") : t("ruleList.expandMessage")}
              </button>
            ) : null}
          </div>
        ) : null}

        {expired ? (
          <div
            data-status-tone="warning"
            className="mt-1.5 text-xs text-amber-700 dark:text-amber-300"
          >
            {suppressionText
              ? t("ruleList.expiredWithReason", { reason: suppressionText })
              : t("ruleList.expiredMissed")}
          </div>
        ) : suppressionText ? (
          <div
            data-status-tone="warning"
            className="mt-1.5 text-xs text-amber-700 dark:text-amber-300"
          >
            {lastRun ? `${t("ruleList.lastShort")}: ${lastRun} · ` : ""}
            {t("ruleList.nextShort")}: {suppressionText}
          </div>
        ) : (
          <div className="mt-1.5 text-xs text-[var(--color-text-muted)]">
            {lastRun ? `${t("ruleList.lastShort")}: ${lastRun} · ` : ""}
            {t("ruleList.nextShort")}: {nextText}
          </div>
        )}

        {expired && lastRun ? (
          <div className="mt-0.5 text-xs text-[var(--color-text-muted)]">
            {t("ruleList.lastShort")}: {lastRun}
          </div>
        ) : null}

        {runNotice && runNotice.ruleId === ruleId ? (
          <div
            data-status-tone={runNotice.tone}
            className={
              runNotice.tone === "ok"
                ? "mt-1 text-xs text-emerald-700 dark:text-emerald-300"
                : "mt-1 text-xs text-amber-700 dark:text-amber-300"
            }
          >
            {runNotice.text}
          </div>
        ) : null}

        {hasError ? (
          <div
            data-status-tone="error"
            className="mt-1 text-xs break-words text-rose-600 dark:text-rose-300"
          >
            {ruleStatus.last_error}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {completedRuleIds.length > 0 ? (
        <div className="flex items-center justify-end gap-2 flex-wrap">
          <button
            type="button"
            className={secondaryButtonClass("sm")}
            onClick={onClearCompleted}
            disabled={rulesBusy || completedRuleIds.length === 0}
            title={t("ruleList.clearHistoryTitle")}
            data-clear-automation-history
          >
            {t("ruleList.clearHistory", { count: completedRuleIds.length })}
          </button>
        </div>
      ) : null}

      {visibleRules.length === 0 ? (
        <div className="text-sm text-[var(--color-text-tertiary)]">{t("ruleList.noRules")}</div>
      ) : null}

      {activeRules.length > 0 ? (
        <section className="space-y-2" data-rule-section="active">
          {attentionRules.length > 0 || historyRules.length > 0 ? (
            <h4 className="text-xs font-medium text-[var(--color-text-secondary)]">
              {t("ruleList.sectionActive", { count: activeRules.length })}
            </h4>
          ) : null}
          {activeRules.map(renderRuleCard)}
        </section>
      ) : null}

      {attentionRules.length > 0 ? (
        <section className="space-y-2" data-rule-section="attention">
          <h4 className="text-xs font-medium text-amber-700 dark:text-amber-300">
            {t("ruleList.sectionAttention", { count: attentionRules.length })}
          </h4>
          {attentionRules.map(renderRuleCard)}
        </section>
      ) : null}

      {historyRules.length > 0 ? (
        <section className="space-y-2" data-rule-section="history">
          <button
            type="button"
            aria-expanded={historyExpanded}
            aria-controls={historyPanelId}
            data-rule-history-toggle
            onClick={() => onToggleShowCompleted(!historyExpanded)}
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)]"
          >
            <ChevronRight
              size={14}
              aria-hidden="true"
              className={classNames(
                "shrink-0 transition-transform motion-reduce:transition-none",
                historyExpanded && "rotate-90",
              )}
            />
            <span>{t("ruleList.sectionHistory", { count: historyRules.length })}</span>
          </button>
          <div id={historyPanelId} hidden={!historyExpanded} className="space-y-2">
            {historyExpanded ? historyRules.map(renderRuleCard) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
