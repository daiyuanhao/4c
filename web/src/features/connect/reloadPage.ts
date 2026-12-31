import { useComposerStore } from "../../stores/useComposerStore";
import { useModalStore } from "../../stores/useModalStore";
import { usePendingPageWork } from "../../stores/usePendingPageWork";
import { useWorkspaceNavigation } from "../../stores/workspaceNavigation";
import { claimVitePreloadReload } from "../../utils/vitePreloadRecovery";
import { CONNECT_CHANNEL, readFrameProof } from "./protocol";
import { hasUnsentComposerWork } from "./composerWork";

const DETECTED_BUILD_RELOAD_KEY = "cccc_web_build_reload_key";

/** Work a reload would discard: unsaved workspace edits, other pending page work or an unsent draft. */
export function hasUnsavedPageWork(): boolean {
  return (
    useWorkspaceNavigation.getState().owners.size > 0 ||
    usePendingPageWork.getState().owners.size > 0 ||
    hasUnsentComposerWork(useComposerStore.getState())
  );
}

export function hasWorkAtRiskOnReload(): boolean {
  return hasUnsavedPageWork() || !!usePendingPageWork.getState().hasUnsentReply?.();
}

function hasOpenModal(): boolean {
  const state = useModalStore.getState();
  return (
    Object.values(state.modals).some(Boolean) ||
    state.editingActor !== null ||
    state.recipientsEventId !== null ||
    state.relayEventId !== null ||
    state.groupConnectionsId !== null ||
    state.existingSessionsGroupId !== null ||
    state.capabilityCenterGroupId !== null ||
    state.presentationViewer !== null ||
    state.presentationPin !== null
  );
}

/**
 * The reload CCCC starts by itself to load a newer build after one of its modules failed to load,
 * at most once per cooldown. It waits while the page holds work a reload would discard: the part
 * that failed shows its own error, and the user reloads after saving. Returns whether it reloads.
 */
export function reloadForNewBuild(storage?: Storage, now: number = Date.now()): boolean {
  if (hasWorkAtRiskOnReload() || !claimVitePreloadReload(storage, now)) return false;
  reloadPage();
  return true;
}

/**
 * Automatically reloads an idle page once per detected server Web build (`entry|assetsId`).
 * Skips when any unsaved work or modal is active, and records the attempted build key so an
 * aggressive cache/proxy can never trap the tab in a reload loop.
 */
export function reloadForDetectedBuild(
  buildKey: string,
  storage?: Storage,
  now: number = Date.now(),
): boolean {
  const key = buildKey.trim();
  if (!key || hasWorkAtRiskOnReload() || hasOpenModal()) return false;
  try {
    const store = storage ?? window.sessionStorage;
    if (store.getItem(DETECTED_BUILD_RELOAD_KEY) === key) return false;
    if (!claimVitePreloadReload(store, now)) return false;
    store.setItem(DETECTED_BUILD_RELOAD_KEY, key);
  } catch {
    return false;
  }
  reloadPage();
  return true;
}

// React's dirty-reporting effect may not have run when a lazy import fails in
// the same turn as an edit. Report the current stores before requesting reload.
export function reloadPage() {
  const proof = readFrameProof(window.location);
  if (!proof || window.parent === window) {
    window.location.reload();
    return;
  }
  const dirty = hasUnsavedPageWork();
  const send = (message: Record<string, unknown>) =>
    window.parent.postMessage(
      { ...message, channel: CONNECT_CHANNEL, frame_id: proof.frame_id },
      proof.parent_origin,
    );
  send({ type: "workspace_dirty", dirty });
  send({ type: "reload" });
}
