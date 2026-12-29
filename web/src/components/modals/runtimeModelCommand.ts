// A member's model and reasoning effort live in its launch command, which stays the
// single source of truth:
// - Codex: `-m <model>` and `-c model_reasoning_effort=<effort>`
// - Claude: `--model <model>` and `--effort <effort>`
// - Antigravity: `--model <model>`; a reasoning level is part of the model ID.

import { RUNTIME_INFO, type Actor } from "../../types";
import type { RuntimeModel } from "../../services/api/system";
import { formatRuntimeCommand } from "./runtimeProfileControlsModel";

export type ModelRuntime = "codex" | "claude" | "antigravity";

export const CLAUDE_EFFORT_OPTIONS = ["low", "medium", "high", "xhigh", "max"].map((value) => ({
  value,
}));

/**
 * Claude Code has no listing command. Its aliases follow the newest model of each
 * family, so this list does not go stale when a model is released.
 */
export const CLAUDE_PRESET_MODELS: RuntimeModel[] = [
  { id: "fable", label: "Fable", is_default: false, efforts: CLAUDE_EFFORT_OPTIONS },
  { id: "opus", label: "Opus", is_default: false, efforts: CLAUDE_EFFORT_OPTIONS },
  { id: "sonnet", label: "Sonnet", is_default: false, efforts: CLAUDE_EFFORT_OPTIONS },
  { id: "haiku", label: "Haiku", is_default: false, efforts: [] },
];

export function isModelRuntime(runtime: string): runtime is ModelRuntime {
  return runtime === "codex" || runtime === "claude" || runtime === "antigravity";
}

/** Whether the Runtime takes a reasoning effort apart from its model. */
export function hasSeparateEffort(runtime: ModelRuntime): boolean {
  return runtime !== "antigravity";
}

/** The flag a user would type to choose a model by hand. */
export function modelFlag(runtime: ModelRuntime): string {
  return runtime === "codex" ? "-m" : "--model";
}

const MODEL_ARG = /(?:^|\s)(?:-m|--model)(?:\s+|=)(["']?)([^\s"']+)\1(?=\s|$)/;
const MODEL_ARGS = /\s+(?:-m|--model)(?:\s+|=)(["']?)[^\s"']+\1(?=\s|$)/g;
const CODEX_EFFORT_ARG =
  /(?:^|\s)(?:-c|--config)\s+(["']?)model_reasoning_effort=(["']?)([A-Za-z_-]+)\2\1(?=\s|$)/;
const CODEX_EFFORT_ARGS =
  /\s+(?:-c|--config)\s+(["']?)model_reasoning_effort=(["']?)[A-Za-z_-]+\2\1(?=\s|$)/g;
const CLAUDE_EFFORT_ARG = /(?:^|\s)--effort(?:\s+|=)(["']?)([A-Za-z_-]+)\1(?=\s|$)/;
const CLAUDE_EFFORT_ARGS = /\s+--effort(?:\s+|=)(["']?)[A-Za-z_-]+\1(?=\s|$)/g;

export function readModel(command: string): string {
  return MODEL_ARG.exec(command)?.[2] || "";
}

export function readEffort(runtime: ModelRuntime, command: string): string {
  if (runtime === "codex") return CODEX_EFFORT_ARG.exec(command)?.[3] || "";
  if (runtime === "claude") return CLAUDE_EFFORT_ARG.exec(command)?.[2] || "";
  return "";
}

/** Replace the command's model and effort; an empty value leaves the choice to the Runtime. */
export function withModelSelection(
  runtime: ModelRuntime,
  command: string,
  selection: { model: string; effort: string },
): string {
  let next = command.replace(MODEL_ARGS, "");
  if (runtime === "codex") next = next.replace(CODEX_EFFORT_ARGS, "");
  if (runtime === "claude") next = next.replace(CLAUDE_EFFORT_ARGS, "");
  next = next.trim();
  const model = selection.model.trim();
  const effort = hasSeparateEffort(runtime) ? selection.effort.trim() : "";
  if (model && /^[^\s"']+$/.test(model)) next += ` ${modelFlag(runtime)} ${model}`;
  if (effort && /^[A-Za-z_-]+$/.test(effort)) {
    next += runtime === "codex" ? ` -c model_reasoning_effort=${effort}` : ` --effort ${effort}`;
  }
  return next;
}

/** Whether the member's model can be switched from its toolbar. */
export function canSwitchActorModel(actor: Actor): boolean {
  const runtime = String(actor.runtime || "");
  const mode = actor.runtime_mode || "default";
  return (
    isModelRuntime(runtime) &&
    (runtime === "antigravity" || mode !== "acp") &&
    // A linked Runtime Profile owns the command; it is changed in the Profile.
    !String(actor.profile_id || "").trim()
  );
}

export type ComposerRuntimeDisplay = {
  runtimeLabel: string;
  model: string;
  effort: string;
  /** 胶囊主文字：有模型名时优先展示模型，否则展示简洁引擎名。 */
  primaryText: string;
  /** 胶囊次文字：存在独立思考强度时紧跟在主文字右侧。 */
  secondaryText: string;
  /** 完整摘要：`引擎 · 模型 · 思考强度`（用于悬停提示与无障碍标签）。 */
  summary: string;
};

/** 格式化思考强度展示文案（如 high -> High，xhigh -> XHigh）。 */
export function formatEffortDisplay(effort: string): string {
  const normalized = effort.trim().toLowerCase();
  if (!normalized) return "";
  if (normalized === "xhigh") return "XHigh";
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/**
 * 解析输入栏右下角统一的运行时展示字段（不含 CLI / ACP 后缀）。
 * Chet 与 Group 共用，优先从有效启动命令提取模型与思考强度。
 */
export function parseComposerRuntimeDisplay(args: {
  runtime: string;
  command?: string | string[] | null;
  modelLabel?: string | null;
}): ComposerRuntimeDisplay {
  const runtime = String(args.runtime || "").trim();
  if (!runtime) {
    return {
      runtimeLabel: "",
      model: "",
      effort: "",
      primaryText: "",
      secondaryText: "",
      summary: "",
    };
  }
  const runtimeLabel = (RUNTIME_INFO[runtime]?.label || runtime).replace(/\s+CLI$/i, "");
  const commandStr = formatRuntimeCommand(args.command);
  const model = readModel(commandStr);
  const effort = isModelRuntime(runtime) ? readEffort(runtime, commandStr) : "";
  const fallbackModel = !model
    ? String(args.modelLabel || "")
        .trim()
        .replace(/\s+CLI$/i, "")
    : "";
  const effectiveModel =
    model ||
    (fallbackModel && fallbackModel.toLowerCase() !== runtimeLabel.toLowerCase()
      ? fallbackModel
      : "");
  const summary = [runtimeLabel, effectiveModel, effort].filter(Boolean).join(" · ");
  return {
    runtimeLabel,
    model: effectiveModel,
    effort,
    primaryText: effectiveModel || runtimeLabel,
    secondaryText: formatEffortDisplay(effort),
    summary,
  };
}

/**
 * 格式化输入栏右下角统一的运行时摘要：`引擎 · 模型 · 思考强度`（不含 CLI / ACP 后缀）。
 * Chet 与 Group 共用，优先从有效启动命令提取模型与思考强度。
 */
export function formatComposerRuntimeSummary(args: {
  runtime: string;
  command?: string | string[] | null;
  modelLabel?: string | null;
}): string {
  return parseComposerRuntimeDisplay(args).summary;
}
