/**
 * Group only adjacent, already visible updates. A plain row always ends the run.
 * The adapter owns the row shape: a virtual list can keep each member measurable.
 */
export function groupUpdates<Row, Update, Fold>(
  rows: readonly Row[],
  select: (row: Row) => Update | undefined,
  fold: (updates: Update[]) => readonly Fold[],
  sameRun?: (previous: Update, next: Update) => boolean,
): (Row | Fold)[] {
  const result: (Row | Fold)[] = [];
  let run: Update[] = [];
  const flush = (end: number) => {
    if (run.length === 1) result.push(rows[end - 1]);
    if (run.length > 1) {
      for (const row of fold(run)) result.push(row);
    }
    run = [];
  };
  for (const [index, row] of rows.entries()) {
    const update = select(row);
    if (update !== undefined) {
      if (run.length && sameRun && !sameRun(run[run.length - 1], update)) flush(index);
      run.push(update);
    } else {
      if (run.length) flush(index);
      result.push(row);
    }
  }
  if (run.length) flush(rows.length);
  return result;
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
