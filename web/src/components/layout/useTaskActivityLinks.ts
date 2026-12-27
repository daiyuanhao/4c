import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { explicitInputTask } from "../../features/taskView/taskConversationModel";
import type { GroupTaskIndexEntry } from "../../hooks/chat/useGroupTaskIndex";
import { useGroupStore, useUIStore } from "../../stores";
import type { Actor, HeadlessStreamEvent, LedgerEvent } from "../../types";

export type TaskActivityLink = { actor: Actor; linked: boolean };

// The runtime's active ID names a provider turn. Trace only that turn's input,
// never the newest queued message, a saved focus report or the member's claim.
export function activeInputId(
  groupId: string,
  actor: Actor,
  trace?: readonly HeadlessStreamEvent[],
) {
  const turnId = actor.effective_active_task_id?.trim();
  if (!turnId || !trace) return "";
  for (let i = trace.length - 1; i >= 0; i--) {
    const event = trace[i];
    if (event.actor_id !== actor.id || (event.group_id && event.group_id !== groupId)) continue;
    const type = event.type ?? "";
    if (type === "headless.session.started" || type === "headless.session.stopped") return "";
    const data = event.data;
    if (type === "headless.turn.started" && data?.turn_id !== turnId) return "";
    if (!data || data.turn_id !== turnId) continue;
    if (
      type === "headless.turn.completed" ||
      type === "headless.turn.failed" ||
      type === "headless.turn.cancelled"
    )
      return "";
    // A stream can finish before its turn. Its event_id still names the original
    // message, even if a later input has already changed the task.
    if (type === "headless.message.completed") continue;
    const source = data.active_input_event_id ?? data.event_id;
    if (typeof source === "string") return source.trim();
    if (type === "headless.turn.started") return "";
  }
  return "";
}

export function taskActivityLinks(
  tasks: readonly GroupTaskIndexEntry[],
  actors: readonly Actor[],
  inputs: ReadonlyMap<string, LedgerEvent>,
): Map<string, TaskActivityLink> {
  const members = new Map(actors.map((actor) => [actor.id, actor]));
  const current = new Map<string, string>();
  for (const [actorId, input] of inputs) {
    const id = explicitInputTask(input);
    if (id && tasks.some((task) => task.id === id && task.assignee === actorId))
      current.set(actorId, id);
  }

  const links = new Map<string, TaskActivityLink>();
  for (const task of tasks) {
    if (!task.assignee || task.assignee === "user" || (task.waitingOn && task.waitingOn !== "none"))
      continue;
    const actor = members.get(task.assignee);
    if (!actor || actor.enabled === false || (task.claimedBy && task.claimedBy !== actor.id))
      continue;
    const id = current.get(actor.id);
    if (!id || id === task.id) links.set(task.id, { actor, linked: id === task.id });
  }
  return links;
}

export function useTaskActivityLinks(
  groupId: string,
  tasks: readonly GroupTaskIndexEntry[],
  actors: readonly Actor[],
) {
  const live = useUIStore(
    (state) => state.sseStatus === "connected" && state.headlessReadyGroupId === groupId,
  );
  // Keep the panel stable as text streams. Only a different source ID or message
  // requires recomputing attribution. A missing source just leaves the member busy.
  const sources = useGroupStore(
    useShallow((state) => {
      if (!live || state.selectedGroupId !== groupId) return null;
      const trace = state.chatByGroup[groupId]?.rawHeadlessEventsByActorId;
      const ids = new Map<string, string>();
      for (const actor of actors) {
        const id = activeInputId(groupId, actor, trace?.[actor.id]);
        if (id) ids.set(actor.id, id);
      }
      return ids;
    }),
  );
  const events = useGroupStore((state) => state.chatByGroup[groupId]?.events);
  return useMemo(() => {
    if (!sources) return new Map<string, TaskActivityLink>();
    const inputs = new Map<string, LedgerEvent>();
    for (const [actorId, id] of sources) {
      const event = events?.find((e) => e.id === id && (!e.group_id || e.group_id === groupId));
      if (event) inputs.set(actorId, event);
    }
    return taskActivityLinks(tasks, actors, inputs);
  }, [groupId, tasks, actors, sources, events]);
}
