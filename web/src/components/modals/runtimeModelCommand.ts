// A member's model and reasoning effort live in its launch command, which stays the
// single source of truth:
// - Codex: `-m <model>` and `-c model_reasoning_effort=<effort>`
// - Claude: `--model <model>` and `--effort <effort>`
// - Antigravity: `--model <model>`; a reasoning level is part of the model ID.

import { RUNTIME_INFO, type Actor } from "../../types";
import {
  fetchRuntimeModels,
  type ListedModelRuntime,
  type RuntimeModel,
} from "../../services/api/system";
import { formatRuntimeCommand } from "./runtimeProfileControlsModel";
import { runtimeModelArguments } from "./runtimeModelArguments";

export type ModelRuntime = "codex" | "claude" | "antigravity";

export const CLAUDE_EFFORT_OPTIONS = ["low", "medium", "high", "xhigh", "max"].map((value) => ({
  value,
}));

const STANDARD_EFFORT_VALUES = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
const EFFORT_SORT_ORDER = ["none", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

/**
 * 将 Antigravity 的展示名（如 `Gemini Neon (High)`）拆分为模型系列名与标准思考强度。
 * 非思考强度后缀（如 `Orchestrator (Neon)`）保持原样不误拆。
 */
export function splitAntigravityModelLabel(label: string): { family: string; effort: string } {
  const trimmed = label.trim();
  const parenMatch = /^(.*)\s+\(([^()]+)\)$/.exec(trimmed);
  if (parenMatch) {
    const candidateEffort = parenMatch[2].trim().toLowerCase();
    if (STANDARD_EFFORT_VALUES.has(candidateEffort)) {
      return { family: parenMatch[1].trim(), effort: candidateEffort };
    }
    return { family: trimmed, effort: "" };
  }
  // 未拉取模型列表时，直接从 slug（如 gemini-4-neon-high / claude-opus-5-5-xhigh）拆出思考强度后缀。
  const slugMatch = /^([A-Za-z0-9._-]+)-(low|medium|high|xhigh|max)$/i.exec(trimmed);
  if (slugMatch) {
    return { family: slugMatch[1], effort: slugMatch[2].toLowerCase() };
  }
  return { family: trimmed, effort: "" };
}

export type AntigravityModelFamily = {
  /** 系列名（如 `Gemini Neon`），也是列表中的展示名称。 */
  family: string;
  /** 按思考强度排序后的档位与对应真实 `--model` ID。 */
  variants: Array<{ effort: string; id: string; label: string }>;
  /** 若该系列仅包含单一无标准思考强度的条目（如 `Orchestrator (Neon)`），直接指向其 ID。 */
  directId?: string;
};

/**
 * 同时兼容 `model`（如命令中的 `gemini-4-neon-high`）和 `model` + `effort`
 * （真实 `agy` 握手回报的 `gemini-4-neon` + `high`）两种写法匹配模型列表项。
 */
export function matchAntigravityModel(
  models: readonly RuntimeModel[],
  rawModel?: string | null,
  rawEffort?: string | null,
): RuntimeModel | undefined {
  const model = String(rawModel || "").trim();
  const effort = String(rawEffort || "")
    .trim()
    .toLowerCase();
  if (!model) return undefined;
  const lowerModel = model.toLowerCase();
  const candidates = effort ? [`${lowerModel}-${effort}`, lowerModel] : [lowerModel];
  for (const candidate of candidates) {
    const exact = models.find(
      (item) => item.id.toLowerCase() === candidate || item.label.toLowerCase() === candidate,
    );
    if (exact) return exact;
  }
  return undefined;
}

/** 将 Antigravity 扁平模型列表按模型系列聚合成「系列 + 思考强度档位」，供滑块与简洁列表复用。 */
export function groupAntigravityModelFamilies(
  models: readonly RuntimeModel[],
): AntigravityModelFamily[] {
  const byFamily = new Map<string, AntigravityModelFamily>();
  for (const model of models) {
    const { family, effort } = splitAntigravityModelLabel(model.label || model.id);
    if (!effort) {
      byFamily.set(`direct:${model.id}`, {
        family: model.label || model.id,
        variants: [],
        directId: model.id,
      });
      continue;
    }
    const existing = byFamily.get(family);
    const variant = { effort, id: model.id, label: model.label || model.id };
    if (existing) {
      if (!existing.variants.some((item) => item.effort === effort)) {
        existing.variants.push(variant);
      }
    } else {
      byFamily.set(family, { family, variants: [variant] });
    }
  }
  const rank = (value: string) => {
    const idx = EFFORT_SORT_ORDER.indexOf(value.toLowerCase());
    return idx >= 0 ? idx : 99;
  };
  return [...byFamily.values()].map((entry) => ({
    ...entry,
    variants: [...entry.variants].sort((a, b) => rank(a.effort) - rank(b.effort)),
  }));
}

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

export function readModel(command: string): string {
  return runtimeModelArguments(command)?.model?.value ?? "";
}

export function readEffort(runtime: ModelRuntime, command: string): string {
  return runtimeModelArguments(command, runtime)?.effort?.value ?? "";
}

/** Keep untouched options in place so older receipts can verify the original command. */
export function withModelSelection(
  runtime: ModelRuntime,
  command: string,
  selection: { model: string; effort: string },
): string {
  const parsed = runtimeModelArguments(command, runtime);
  if (!parsed) return command;
  const model = selection.model.trim();
  const effort = hasSeparateEffort(runtime) ? selection.effort.trim() : "";
  const flag = parsed.model?.flag === "--model" ? "--model" : modelFlag(runtime);
  const modelArg =
    model && /^[^-\s"'][^\s"']*$/.test(model)
      ? (parsed.model?.inline ? "--model=" : flag + " ") + formatRuntimeCommand([model])
      : "";
  const effortArg =
    effort && /^[A-Za-z_-]+$/.test(effort)
      ? (runtime === "codex" ? "-c model_reasoning_effort=" : "--effort ") + effort
      : "";
  const next: string[] = [];
  for (const part of parsed.parts) {
    if (typeof part === "string") next.push(part);
    else if (parsed[part.kind] === part) {
      if (part.value === selection[part.kind].trim()) next.push(part.raw);
      else next.push(part.kind === "model" ? modelArg : effortArg);
    }
  }
  if (!parsed.model) next.push(modelArg);
  if (!parsed.effort) next.push(effortArg);
  return [...next, parsed.tail].filter(Boolean).join(" ");
}

/** A refused restart can leave the previous runtime running on a different command. */
export function actorCommandIsCurrent(actor: Actor): boolean {
  return (
    !actor.fallback_active &&
    (!actor.effective_runtime || actor.effective_runtime === actor.runtime) &&
    (!actor.effective_runtime_mode ||
      !actor.runtime_mode ||
      actor.effective_runtime_mode === actor.runtime_mode)
  );
}

/** Whether the member's model can be switched from its toolbar. */
export function canSwitchActorModel(actor: Actor): boolean {
  const runtime = String(actor.runtime || "");
  const mode = actor.runtime_mode || "default";
  return (
    actorCommandIsCurrent(actor) &&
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
 * Chet 与 Group 共用：优先展示运行中会话真实上报的 effectiveModel / effectiveEffort，
 * 缺省时再从有效启动命令或模型列表默认项回退。
 */
export function parseComposerRuntimeDisplay(args: {
  runtime: string;
  /** null means the running command is unknown. An empty command uses defaults. */
  command?: string | string[] | null;
  modelLabel?: string | null;
  effectiveModel?: string | null;
  effectiveEffort?: string | null;
  models?: readonly RuntimeModel[];
  defaultText?: string;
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
  const liveModel = String(args.effectiveModel || "").trim();
  const liveEffort = String(args.effectiveEffort || "").trim();
  if (args.command === null && !liveModel && !liveEffort) {
    return {
      runtimeLabel,
      model: "",
      effort: "",
      primaryText: runtimeLabel,
      secondaryText: "",
      summary: runtimeLabel,
    };
  }
  const commandStr = args.command === null ? "" : formatRuntimeCommand(args.command);
  const cmdModel = readModel(commandStr);
  const cmdEffort = isModelRuntime(runtime) ? readEffort(runtime, commandStr) : "";
  const rawModel = liveModel || cmdModel;
  const rawEffort = liveEffort || cmdEffort;
  const models = args.models ?? (runtime === "claude" ? CLAUDE_PRESET_MODELS : []);
  const defaultModelEntry = models.find((item) => item.is_default);
  const matchedEntry =
    runtime === "antigravity"
      ? rawModel
        ? matchAntigravityModel(models, rawModel, rawEffort)
        : defaultModelEntry
      : rawModel
        ? models.find(
            (item) =>
              item.id.toLowerCase() === rawModel.toLowerCase() ||
              item.label.toLowerCase() === rawModel.toLowerCase(),
          )
        : defaultModelEntry;

  const fallbackModel = !rawModel
    ? String(args.modelLabel || "")
        .trim()
        .replace(/\s+CLI$/i, "")
    : "";
  const distinctFallback =
    fallbackModel && fallbackModel.toLowerCase() !== runtimeLabel.toLowerCase()
      ? fallbackModel
      : "";

  let displayModel = "";
  let displayEffort = rawEffort;

  if (runtime === "antigravity") {
    const labelSource = matchedEntry?.label || rawModel || distinctFallback;
    if (labelSource) {
      const split = splitAntigravityModelLabel(labelSource);
      displayModel = split.family;
      displayEffort = split.effort || rawEffort;
    }
  } else {
    displayModel = matchedEntry?.label || rawModel || distinctFallback;
    if (!displayEffort && matchedEntry?.default_effort) {
      displayEffort = matchedEntry.default_effort;
    }
  }

  const formattedEffort = formatEffortDisplay(displayEffort);
  const primaryText = displayModel || runtimeLabel;
  // 对于支持模型/思考强度的引擎，未显式解析出思考强度（且当前模型支持独立思考强度或未显式指定模型）时，
  // 展示次级「默认」标签，避免只剩孤立引擎名。
  const showDefaultEffortFallback =
    !formattedEffort &&
    Boolean(args.defaultText) &&
    isModelRuntime(runtime) &&
    (hasSeparateEffort(runtime) ? !matchedEntry || matchedEntry.efforts.length > 0 : !displayModel);
  const secondaryText =
    formattedEffort || (showDefaultEffortFallback ? args.defaultText || "" : "");
  const summary = [
    runtimeLabel,
    displayModel,
    displayEffort || (showDefaultEffortFallback ? args.defaultText : ""),
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    runtimeLabel,
    model: displayModel,
    effort: displayEffort,
    primaryText,
    secondaryText,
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

const LISTING_CACHE_TTL_MS = 15 * 60 * 1000;
const listingCache = new Map<ListedModelRuntime, { models: RuntimeModel[]; fetchedAt: number }>();
const listingInFlight = new Map<
  ListedModelRuntime,
  Promise<{ ok: true; models: RuntimeModel[] } | { ok: false; notInstalled: boolean }>
>();

/** 仅供测试清理模块级模型列表缓存，避免用例间串味。 */
export function resetComposerModelListingCache(): void {
  listingCache.clear();
  listingInFlight.clear();
}

export function readCachedRuntimeModels(runtime: ListedModelRuntime): RuntimeModel[] | null {
  const hit = listingCache.get(runtime);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > LISTING_CACHE_TTL_MS) {
    listingCache.delete(runtime);
    return null;
  }
  return hit.models;
}

export async function fetchCachedRuntimeModels(
  runtime: ListedModelRuntime,
  refresh: boolean,
): Promise<{ ok: true; models: RuntimeModel[] } | { ok: false; notInstalled: boolean }> {
  if (!refresh) {
    const cached = readCachedRuntimeModels(runtime);
    if (cached) return { ok: true, models: cached };
    const existing = listingInFlight.get(runtime);
    if (existing) return existing;
  }
  const request = (async () => {
    try {
      const response = await fetchRuntimeModels(runtime, { refresh });
      if (response.ok) {
        listingCache.set(runtime, { models: response.result.models, fetchedAt: Date.now() });
        return { ok: true as const, models: response.result.models };
      }
      return { ok: false as const, notInstalled: response.error.code === "runtime_not_installed" };
    } catch {
      return { ok: false as const, notInstalled: false };
    } finally {
      listingInFlight.delete(runtime);
    }
  })();
  listingInFlight.set(runtime, request);
  return request;
}
