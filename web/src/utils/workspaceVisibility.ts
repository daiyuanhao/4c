// An iOS tab can slide off screen without WebKit changing document.visibilityState.
// This signal is only for display polling. Event streams keep their own lifecycle.
export const WORKSPACE_VISIBILITY = "cccc:workspace-visibility";

export function workspaceCovered(): boolean {
  return (window as Window & { __ccccWorkspaceCovered?: boolean }).__ccccWorkspaceCovered === true;
}
