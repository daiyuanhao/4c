import type { GroupState } from "../../stores/groupStoreTypes";
import {
  isRetiredRuntime,
  RUNTIME_INFO,
  supportsStructuredMode,
  type ActorProfile,
  type RuntimeInfo,
} from "../../types";
import { runtimeVoiceMode } from "../../utils/runtimeCapabilities";
import { runtimeDetectionKey } from "../../utils/runtimeDetection";

// Chet and Runtime Profiles share the managed runtime catalog.
export const structuredVoiceRuntimes = [
  "codex",
  "claude",
  "grok",
  "opencode",
  "kilo",
  "pi",
  "antigravity",
  "copilot",
  "devin",
  "kimi",
  "auggie",
  "kiro",
  "hermes",
  "droid",
  "qoder",
  "vibe",
] as const;

export const secretaryRuntimes = structuredVoiceRuntimes.filter((runtime) => runtime !== "vibe");

export function voiceRuntimeUsesAcp(runtime?: string): boolean {
  return runtimeVoiceMode(runtime) === "acp";
}

/**
 * Chet 与语音秘书共用的结构化会话模式规则：优先读取后端 `/api/v1/runtimes` 下发的
 * `voice_mode` 元数据，未下发时回退静态默认（ACP 家族走 `acp`，Claude / Codex 走 `structured`）。
 */
export function voiceRuntimeMode(runtime?: string): "acp" | "structured" | undefined {
  // An older catalog may report null or "default" for the voice adapter.
  // Chet resolves Claude and Codex to structured chat even for legacy profiles.
  return runtimeVoiceMode(runtime) ?? (supportsStructuredMode(runtime) ? "structured" : undefined);
}

/** Chet or the Voice Secretary. */
export type StructuredVoiceRole = "chet" | "secretary";

/**
 * Chet runs Hermes Agent as a member's default mode does: managed through the Hermes Gateway, with
 * Hermes's native terminal on the same session. Both roles run every other runtime that has an ACP
 * mode in that mode.
 */
export function chetUsesHermesGateway(runtime: string): boolean {
  return runtime === "hermes";
}

/**
 * Chet accepts a Profile of a runtime with an ACP mode only in that mode, except Grok Build and
 * Hermes Agent: Chet runs those the same way whichever mode the Profile was saved in, and
 * Profiles saved before Grok had a mode choice use the default mode.
 * Claude / Codex Profiles are accepted in either default or structured mode.
 */
export function voiceRoleAcceptsProfileMode(
  profile: Pick<ActorProfile, "runtime" | "runtime_mode">,
): boolean {
  const runtime = String(profile.runtime || "")
    .trim()
    .toLowerCase();
  const expectedMode = voiceRuntimeMode(runtime);
  if (expectedMode === "structured") {
    return (
      !profile.runtime_mode ||
      profile.runtime_mode === "default" ||
      profile.runtime_mode === "structured"
    );
  }
  return (
    expectedMode !== "acp" ||
    profile.runtime_mode === "acp" ||
    runtime === "grok" ||
    chetUsesHermesGateway(runtime)
  );
}

export function structuredVoiceRuntimeLabel(runtime: string, role: StructuredVoiceRole): string {
  const label = RUNTIME_INFO[runtime]?.label || runtime;
  if (role === "chet" && chetUsesHermesGateway(runtime)) return label;
  return voiceRuntimeMode(runtime) === "acp"
    ? `${label} (ACP)`
    : runtime === "pi"
      ? `${label} (RPC)`
      : label;
}

/** 计算结构化运行时在检测能力映射中对应的模式键（Hermes 走 default，其余 ACP 走 acp）。 */
export function structuredVoiceDetectionMode(
  runtime: string,
  role: StructuredVoiceRole,
): "default" | "acp" | "structured" {
  if (role === "chet" && chetUsesHermesGateway(runtime)) return "default";
  return voiceRuntimeMode(runtime) ?? "default";
}

/** 判断结构化运行时在本机是否明确未安装（仅在检测完成且明确 missing 时返回 true）。 */
export function isStructuredRuntimeMissing(
  runtime: string,
  runtimes: readonly RuntimeInfo[],
  status: GroupState["runtimeDetectionStatus"],
  role: StructuredVoiceRole,
): boolean {
  if (!runtime || isRetiredRuntime(runtime)) return false;
  const info = runtimes.find((item) => item.name === runtime);
  const mode = structuredVoiceDetectionMode(runtime, role);
  return runtimeDetectionKey(runtime, info, status, mode) === "missing";
}

/** 构造 Chet / 语音秘书共用的运行时下拉选项：已安装排前可选，未安装归入未检测到分组并禁止选择。 */
export function structuredRuntimeSelectorItems({
  availableRuntimes,
  runtimes,
  status,
  role,
  value,
  allowUnconfigured = false,
  selectRuntimeLabel,
  notDetectedGroup,
  retiredOptionLabel,
}: {
  availableRuntimes: readonly string[];
  runtimes: readonly RuntimeInfo[];
  status: GroupState["runtimeDetectionStatus"];
  role: StructuredVoiceRole;
  value?: string;
  allowUnconfigured?: boolean;
  selectRuntimeLabel?: string;
  notDetectedGroup: string;
  retiredOptionLabel: string;
}) {
  const retired = Boolean(value && isRetiredRuntime(value));
  const detected: Array<{
    value: string;
    label: string;
    description?: string;
    group?: string;
    disabled?: boolean;
  }> = [];
  const undetected: typeof detected = [];

  for (const runtime of availableRuntimes) {
    const missing = isStructuredRuntimeMissing(runtime, runtimes, status, role);
    const item = {
      value: runtime,
      label: structuredVoiceRuntimeLabel(runtime, role),
      group: missing ? notDetectedGroup : undefined,
      disabled: missing && value !== runtime,
    };
    if (missing) undetected.push(item);
    else detected.push(item);
  }

  return [
    ...(retired && value
      ? [
          {
            value,
            label: RUNTIME_INFO[value]?.label || value,
            description: retiredOptionLabel,
            disabled: true,
          },
        ]
      : []),
    ...(allowUnconfigured && selectRuntimeLabel ? [{ value: "", label: selectRuntimeLabel }] : []),
    ...detected,
    ...undetected,
  ];
}

/** 在新建 Chet 时挑选默认运行时：优先首选已安装项，其次第一个明确已安装项，最后兜底非缺失项。 */
export function pickDefaultInstalledStructuredRuntime(
  candidates: readonly string[],
  preferred: string | undefined,
  fallback: string,
  runtimes: readonly RuntimeInfo[],
  status: GroupState["runtimeDetectionStatus"],
  role: StructuredVoiceRole,
): string {
  const isDetected = (candidate: string | undefined): candidate is string => {
    if (!candidate || !candidates.includes(candidate)) return false;
    const info = runtimes.find((item) => item.name === candidate);
    return (
      runtimeDetectionKey(
        candidate,
        info,
        status,
        structuredVoiceDetectionMode(candidate, role),
      ) === "detected"
    );
  };
  const isUsable = (candidate: string | undefined): candidate is string =>
    Boolean(candidate) &&
    candidates.includes(candidate!) &&
    !isStructuredRuntimeMissing(candidate!, runtimes, status, role);

  if (isDetected(preferred)) return preferred;
  const firstDetected = candidates.find((candidate) => isDetected(candidate));
  if (firstDetected) return firstDetected;
  if (isUsable(preferred)) return preferred;
  if (isUsable(fallback)) return fallback;
  const installed = candidates.find((candidate) => isUsable(candidate));
  return installed ?? (preferred && candidates.includes(preferred) ? preferred : fallback);
}
