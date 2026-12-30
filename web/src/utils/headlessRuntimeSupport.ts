import { isWebModelRuntime } from "../types";

export type ActorRunner = "pty" | "headless";

type RunnerSource =
  | {
      runner?: unknown;
      runner_effective?: unknown;
      runtime?: unknown;
      runtime_mode?: unknown;
      effective_runtime_mode?: unknown;
      runtime_state_source?: unknown;
      external_session_id?: unknown;
    }
  | null
  | undefined;

export function normalizeActorRunner(runner: unknown): ActorRunner {
  return String(runner || "")
    .trim()
    .toLowerCase() === "headless"
    ? "headless"
    : "pty";
}

export function getEffectiveActorRunner(actor: RunnerSource): ActorRunner {
  if (!actor) return "pty";
  return normalizeActorRunner(actor.runner_effective || actor.runner || "pty");
}

export function isHeadlessActorRunner(actor: RunnerSource): boolean {
  return getEffectiveActorRunner(actor) === "headless";
}

/**
 * 纯对话驱动的结构化 / ACP 成员：
 * 执行步骤、权限审批与停止操作已全部内联到聊天流与顶栏，不再拥有独立的「结构化输出 / Tool Activity」终端页。
 * WebModel（需连接/登录面板）与外部本机原生会话（external_session）仍保留各自专属面板。
 */
export function isStructuredChatActor(actor: RunnerSource): boolean {
  if (!actor) return false;
  if (isWebModelRuntime(String(actor.runtime || ""))) return false;
  if (String(actor.external_session_id || "").trim()) return false;
  const source = String(actor.runtime_state_source || "")
    .trim()
    .toLowerCase();
  if (source === "external_session") return false;
  const mode = String(actor.effective_runtime_mode ?? actor.runtime_mode ?? "")
    .trim()
    .toLowerCase();
  if (mode === "structured" || mode === "acp") return true;
  return isHeadlessActorRunner(actor);
}

/** 仅真正的 PTY 终端、WebModel 连接面板与外部原生会话参与工作区终端网格与成员 TUI 切换。 */
export function actorHasTerminalPane(actor: RunnerSource): boolean {
  return Boolean(actor) && !isStructuredChatActor(actor);
}

export function hasManagedRuntimeOutput(actor: RunnerSource): boolean {
  if (!actor) return false;
  const source = String(actor.runtime_state_source || "")
    .trim()
    .toLowerCase();
  if (source === "external_session") return false;
  return isHeadlessActorRunner(actor) || source === "managed_session" || source === "app_server";
}

export function hasManagedRuntimeControls(actor: RunnerSource): boolean {
  return (
    isHeadlessActorRunner(actor) &&
    ["managed_session", "app_server"].includes(
      String(actor?.runtime_state_source || "")
        .trim()
        .toLowerCase(),
    )
  );
}
