type WorkspaceReadyHandler = { postMessage: (payload: { ready: true }) => void };

type WindowWithWorkspaceReady = Window & {
  webkit?: { messageHandlers?: { ccccWorkspaceReady?: WorkspaceReadyHandler } };
};

let workspaceReadyScheduled = false;
let workspaceReadyNotified = false;

function getWorkspaceReadyHandler(): WorkspaceReadyHandler | null {
  if (typeof window === "undefined") return null;
  const handler = (window as WindowWithWorkspaceReady).webkit?.messageHandlers?.ccccWorkspaceReady;
  return handler && typeof handler.postMessage === "function" ? handler : null;
}

/** A live iOS workspace can take a chat link without reloading the document.
 * Receipt means the normal navigation queue owns it, including any edit prompt. */
export function onHostChatLink(open: (groupId: string, eventId: string) => void) {
  if (!getWorkspaceReadyHandler() || window.top !== window) return;
  const receive = (event: Event) => {
    if (!(event instanceof CustomEvent) || !event.cancelable) return;
    const { groupId, eventId } = event.detail ?? {};
    if (typeof groupId !== "string" || typeof eventId !== "string" || !groupId.trim()) return;
    if (groupId.length > 256 || eventId.length > 256) return;
    if (Array.from(groupId + eventId).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
      return;
    open(groupId.trim(), eventId.trim());
    event.preventDefault();
  };
  window.addEventListener("cccc:open-chat", receive);
  return () => window.removeEventListener("cccc:open-chat", receive);
}

function dispatchHostWorkspaceReady(): void {
  if (workspaceReadyNotified) return;
  workspaceReadyNotified = true;
  try {
    getWorkspaceReadyHandler()?.postMessage({ ready: true });
  } catch {
    // 宿主桥不可用或已卸载时静默降级，不影响网页正常渲染。
  }
}

/**
 * 通知 iOS WKWebView 宿主「首帧已绘制完成」：
 * - 通过双重 requestAnimationFrame 确保浏览器已完成至少一帧真实绘制后再移除原生快照；
 * - 严格幂等（全页面生命周期仅通知一次）；
 * - 普通浏览器无 webkit.messageHandlers.ccccWorkspaceReady 时静默无副作用。
 */
export function notifyHostWorkspaceReady(): boolean {
  if (!getWorkspaceReadyHandler()) return false;
  if (workspaceReadyScheduled || workspaceReadyNotified) return false;

  workspaceReadyScheduled = true;
  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(dispatchHostWorkspaceReady);
    });
  } else {
    window.setTimeout(dispatchHostWorkspaceReady, 0);
  }
  return true;
}

/** 仅用于单测重置模块内幂等状态。 */
export function resetHostWorkspaceReadyForTest(): void {
  workspaceReadyScheduled = false;
  workspaceReadyNotified = false;
}
