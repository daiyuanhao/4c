import type { Actor } from "../../types";
import { manualStartHintShown } from "../../utils/manualStartHint";
import { runtimeConfirmationKeys } from "../../utils/runtimeConfirmationKeys";
import {
  getTerminalProgramReport,
  terminalProgramStatusLabelKey,
} from "../../utils/terminalProgramStatus";
import { isRuntimeUnobservable } from "../../utils/terminalWorkingState";
import { webModelDeliveryAttention } from "../../utils/webModelDeliveryStatus";

export interface ActorAttentionIssue {
  actorId: string;
  actorLabel: string;
  tone: "error" | "attention";
  /** 面向人类的单行精简原因（供聊天警示条与右侧成员栏副行直接展示）。 */
  summary: string;
  /** 完整原因（供悬停 tooltip 查看全文）。 */
  detail: string;
  /** 唯一指纹：原因发生变化或恢复后再出错时自动重新浮现。 */
  fingerprint: string;
}

const MACHINE_REASON_PATTERN = /^[a-z0-9_.:/-]+$/i;

function cleanReadableReason(raw: unknown): string {
  const text = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  if (MACHINE_REASON_PATTERN.test(text)) return "";
  return text;
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/**
 * 统一解析本机成员处于「Needs you / 报错 / 卡住 / 等待授权 / 恢复失败」时的具体人类可读原因，
 * 供聊天页底部警示条与右侧 Members 成员栏共用，避免只亮黄圈却看不到原因。
 */
export function resolveActorAttentionIssue(
  actor: Actor,
  t: TranslateFn,
): ActorAttentionIssue | null {
  if (!actor || actor.internal_kind || actor.enabled === false) return null;
  const actorId = String(actor.id || "").trim();
  if (!actorId) return null;
  const actorLabel = String(actor.title || "").trim() || actorId;
  const isRunning = actor.running === true;
  const workingState = String(actor.effective_working_state || "")
    .trim()
    .toLowerCase();
  const readableWorkingReason = cleanReadableReason(actor.effective_working_reason);
  const confirmationKeys = runtimeConfirmationKeys(
    actor.runtime,
    actor.runtime_confirmation_pause_reason,
  );

  const build = (
    tone: "error" | "attention",
    summary: string,
    detail = summary,
  ): ActorAttentionIssue => ({
    actorId,
    actorLabel,
    tone,
    summary,
    detail,
    fingerprint: `${actorId}:${tone}:${detail}`,
  });

  if (actor.runtime_confirmation_required === true) {
    const label = t(`actors:${confirmationKeys.pending}`);
    const hint = t(`actors:${confirmationKeys.hint}`);
    return build("attention", label, hint && hint !== label ? `${label} · ${hint}` : label);
  }

  if (actor.runtime_confirmation_paused === true) {
    const label = t(`actors:${confirmationKeys.paused}`);
    const hint = t(`actors:${confirmationKeys.pausedHint}`);
    return build("attention", label, hint && hint !== label ? `${label} · ${hint}` : label);
  }

  const fallbackError = String(actor.fallback_auto_error || "")
    .replace(/\s+/g, " ")
    .trim();
  if (fallbackError) {
    return build("error", fallbackError);
  }

  const observationError = String(actor.runtime_observation_error || "")
    .replace(/\s+/g, " ")
    .trim();
  if (observationError || isRuntimeUnobservable(actor)) {
    const fallbackLabel = t("actors:runtimeOwnerUnavailable", {
      defaultValue: "Runtime status unavailable",
    });
    const text = observationError || fallbackLabel;
    return build("attention", text);
  }

  const resumeError = String(actor.runtime_session_last_resume_error || "")
    .replace(/\s+/g, " ")
    .trim();
  if (resumeError && (!isRunning || workingState === "error" || workingState === "stuck")) {
    return build("error", resumeError);
  }

  if (
    isRunning &&
    workingState === "error" &&
    /\bECONNREFUSED\b/i.test(String(actor.effective_working_reason))
  ) {
    const summary = t("actors:connectionRefused", {
      defaultValue: "Connection refused. Check the service address and proxy.",
    });
    return build("error", summary, readableWorkingReason || "ECONNREFUSED");
  }

  const terminalReport = getTerminalProgramReport(actor);
  if (terminalReport && (terminalReport.state === "blocked" || terminalReport.state === "error")) {
    const baseLabel = t(`actors:${terminalProgramStatusLabelKey(terminalReport)}`);
    const combined =
      readableWorkingReason && readableWorkingReason !== baseLabel
        ? `${baseLabel} · ${readableWorkingReason}`
        : baseLabel;
    return build(terminalReport.state === "error" ? "error" : "attention", combined);
  }

  if (isRunning && (workingState === "error" || workingState === "stuck")) {
    const fallbackLabel =
      workingState === "error"
        ? t("common:error", { defaultValue: "Error" })
        : t("actors:stuck", { defaultValue: "Stuck" });
    const text = readableWorkingReason || fallbackLabel;
    return build(workingState === "error" ? "error" : "attention", text);
  }

  const deliveryAttention = webModelDeliveryAttention(actor, isRunning);
  if (deliveryAttention) {
    const label = t(`chat:webModelDelivery.activity.${deliveryAttention}`);
    return build(deliveryAttention === "failed" ? "error" : "attention", label);
  }

  if (manualStartHintShown(actor, isRunning)) {
    const label = t("actors:runtimeManualStartRequired");
    return build("attention", label);
  }

  return null;
}
