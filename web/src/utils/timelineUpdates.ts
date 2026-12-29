import { extractMessageTaskCandidateIds } from "./mentionHighlight";

export type UpdateKind = "send" | "mail" | "progress";

/**
 * Group only adjacent, already visible updates with the same key. A plain row
 * always ends the run. Compute each key once, including when a new run starts.
 * The adapter owns the row shape: a virtual list can keep each member measurable.
 */
export function groupUpdates<Row, Update, Fold>(
  rows: readonly Row[],
  select: (row: Row) => Update | undefined,
  fold: (updates: Update[]) => readonly Fold[],
  keyOf: (update: Update) => string | undefined,
  minRun = 2,
): (Row | Fold)[] {
  const result: (Row | Fold)[] = [];
  let run: Update[] = [];
  let key: string | undefined;
  const flush = (end: number) => {
    if (run.length >= minRun) {
      for (const row of fold(run)) result.push(row);
    } else if (run.length > 0) {
      for (let i = end - run.length; i < end; i++) result.push(rows[i]);
    }
    run = [];
  };
  for (const [index, row] of rows.entries()) {
    const update = select(row);
    const next = update === undefined ? undefined : keyOf(update);
    if (update !== undefined && next !== undefined) {
      if (run.length && key !== next) flush(index);
      key = next;
      run.push(update);
    } else {
      if (run.length) flush(index);
      result.push(row);
    }
  }
  if (run.length) flush(rows.length);
  return result;
}

/** Task IDs are local to their Group. Match the complete set, regardless of
 * reference order. Untagged updates share only their own category and scope. */
export function updateGroupKey(
  kind: UpdateKind,
  scope: readonly (string | undefined)[],
  taskIds: readonly string[],
  text: string,
): string {
  // An ID mentioned in plain text may split unlinked messages, but never
  // establishes a task link or overrides an explicit reference.
  const linked = taskIds.length > 0;
  const tasks = linked
    ? [...new Set(taskIds.map((id) => id.trim().toUpperCase()))]
    : extractMessageTaskCandidateIds(text);
  return JSON.stringify([kind, scope, linked, tasks.sort()]);
}

/** The first ID stays stable on append. A prepend can retain a reader's earlier choice. */
export function updateFoldKey(
  ids: readonly string[],
  choices: ReadonlyMap<string, boolean>,
): string {
  const chosen = choices.size && ids.find((id) => choices.has(`chatter:${id}`));
  return `chatter:${chosen || ids[0]}`;
}

export function updateDetailKey(id: string): string {
  return `detail:${id}`;
}

/** Most recent distinct senders, with the latest on top. */
export function recentSenders<T>(items: readonly T[], label: (item: T) => string): string[] {
  const names = new Set<string>();
  for (let i = items.length - 1; i >= 0 && names.size < 3; i--) {
    const name = label(items[i]);
    if (name) names.add(name);
  }
  return [...names].reverse();
}
