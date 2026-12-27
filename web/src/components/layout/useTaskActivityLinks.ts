import { useMemo } from "react";
import type { GroupTaskIndexEntry } from "../../hooks/chat/useGroupTaskIndex";
import { useGroupStore } from "../../stores";
import type { Actor, AgentState } from "../../types";

export type TaskActivityLink = { actor: Actor; linked: boolean };

/** Resolve against the entire active list, so filtering never changes which task is current. */
export function taskActivityLinks(
  tasks: readonly GroupTaskIndexEntry[],
  actors: readonly Actor[],
  reports: readonly AgentState[],
): Map<string, TaskActivityLink> {
  const members = new Map(actors.map((actor) => [actor.id, actor]));
  const current = new Map<string, string | null>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    const owner = task.claimedBy;
    if (owner && owner === task.assignee) {
      // A claim can outlive a turn. Several claims alone cannot identify one task.
      current.set(owner, current.has(owner) ? null : task.id);
    }
  }
  for (const report of reports) {
    // effective_active_task_id is often a provider turn ID, not a board task.
    const id = report.hot?.active_task_id?.trim().toUpperCase();
    if (id && byId.get(id)?.assignee === report.id) current.set(report.id, id);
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
  const reports = useGroupStore((state) =>
    state.selectedGroupId === groupId ? (state.groupContext?.agent_states ?? null) : undefined,
  );
  return useMemo(
    () =>
      reports === undefined
        ? new Map<string, TaskActivityLink>()
        : taskActivityLinks(tasks, actors, reports ?? []),
    [tasks, actors, reports],
  );
}
