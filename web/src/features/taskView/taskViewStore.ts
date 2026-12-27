import { useEffect } from "react";
import { create } from "zustand";
import { clearOpenedMessageFromUrl } from "../../hooks/chat/chatTabBasics";
import { useGroupStore } from "../../stores/useGroupStore";
import { useObservabilityStore } from "../../stores/useObservabilityStore";
import { isRuntimeSurfaceActorVisible } from "../../utils/runtimeVisibility";
import { useResourcePanelStore } from "../../stores/useResourcePanelStore";
import { getChatSession, groupMessagesVisible, useUIStore } from "../../stores/useUIStore";

export type TaskView = { groupId: string; taskId: string; title: string; memberId?: string };

/**
 * The task whose conversation the chat shows instead of the full one. It is a view, not a
 * preference: it is not stored, and it applies only to the Group it was opened in.
 */
interface TaskViewState {
  view: TaskView | null;
  open: (groupId: string, taskId: string, title?: string, memberId?: string) => void;
  close: () => void;
}

export const useTaskViewStore = create<TaskViewState>((set) => ({
  view: null,
  open: (groupId, taskId, title = "", memberId) => {
    const group = String(groupId || "").trim();
    const task = String(taskId || "").trim();
    if (group && task)
      set({
        view: { groupId: group, taskId: task, title: title.trim(), ...(memberId && { memberId }) },
      });
  },
  close: () => set({ view: null }),
}));

/** The task view open in this Group, or null. */
export function useTaskView(groupId: string): TaskView | null {
  return useTaskViewStore((state) => (state.view?.groupId === groupId ? state.view : null));
}

export function getTaskView(groupId: string): TaskView | null {
  const view = useTaskViewStore.getState().view;
  return view?.groupId === groupId ? view : null;
}

// A removed assignee falls back to Messages without losing the task filter.
function matchesTab(view: TaskView | null, memberId: string | null): boolean {
  return memberId === null || view?.memberId === memberId;
}

/** The composer only inherits the task while its conversation is on screen. */
export function getDisplayedTaskView(groupId: string): TaskView | null {
  const groups = useGroupStore.getState();
  const ui = useUIStore.getState();
  const view = getTaskView(groupId);
  if (
    groups.selectedGroupId !== groupId ||
    ui.webReadOnly ||
    groups.chatByGroup[groupId]?.chatWindow?.groupId === groupId ||
    !groupMessagesVisible(groupId, ui) ||
    !matchesTab(view, getChatSession(groupId, ui.chatSessions).activeMemberId)
  ) {
    return null;
  }
  return view;
}

/**
 * The task view while its conversation is on screen, as `getDisplayedTaskView` decides, kept up
 * to date: a message's context window, an unrelated member tab, or another surface over the chat hides it.
 */
export function useDisplayedTaskView(groupId: string): TaskView | null {
  const view = useTaskView(groupId);
  const shown = useGroupStore(
    (state) =>
      state.selectedGroupId === groupId &&
      state.chatByGroup[groupId]?.chatWindow?.groupId !== groupId,
  );
  const visible = useUIStore(
    (state) =>
      !state.webReadOnly &&
      groupMessagesVisible(groupId, state) &&
      matchesTab(view, getChatSession(groupId, state.chatSessions).activeMemberId),
  );
  return view && shown && visible ? view : null;
}

/** Open the full task history under its assignee's tab, when that tab exists. */
export function openTaskConversation(
  groupId: string,
  taskId: string,
  title = "",
  assignee?: string | null,
) {
  const groups = useGroupStore.getState();
  const ui = useUIStore.getState();
  if (!groupId || !taskId.trim() || groups.selectedGroupId !== groupId || ui.webReadOnly) return;

  groups.closeChatWindow(groupId);
  clearOpenedMessageFromUrl();
  const resources = useResourcePanelStore.getState();
  const panel = resources.groups[groupId];
  if (
    panel?.open &&
    (ui.isSmallScreen || panel.maximized || (panel.tabs.length > 0 && resources.dock === "left"))
  ) {
    resources.setOpen(groupId, false);
  }
  const actor =
    assignee && assignee !== "user"
      ? groups.actors.find((actor) => actor.id === assignee)
      : undefined;
  const memberId =
    actor && isRuntimeSurfaceActorVisible(actor, useObservabilityStore.getState())
      ? actor.id
      : undefined;
  if (memberId) ui.selectGroupMemberChat(groupId, memberId);
  else ui.selectGroupMessagesTab(groupId);
  ui.setChatMobileSurface(groupId, "messages");
  ui.setActiveTab("chat");
  useTaskViewStore.getState().open(groupId, taskId, title, memberId);
}

/**
 * Ends a task view when switching to another Group or entering an unrelated member tab,
 * so returning to the group messages tab shows the full conversation instead of a stale task view.
 */
export function useEndTaskViewOnGroupChange(groupId: string): void {
  const activeMemberId = useUIStore(
    (state) => getChatSession(groupId, state.chatSessions).activeMemberId,
  );
  useEffect(() => {
    const view = useTaskViewStore.getState().view;
    if (!view) return;
    if (view.groupId !== groupId || !matchesTab(view, activeMemberId)) {
      useTaskViewStore.getState().close();
    }
  }, [activeMemberId, groupId]);
}
