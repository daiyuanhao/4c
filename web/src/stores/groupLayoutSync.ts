import i18n from "i18next";
import * as api from "../services/api";
import type { GroupLayout } from "../services/api/groupLayout";
import type { GroupMeta } from "../types";
import type { GroupStoreGet } from "./groupStoreTypes";
import { useUIStore } from "./useUIStore";

// The sidebar order and archived set belong to the CCCC instance, so every device shows the
// same one. localStorage keeps a copy for the first paint.

/** "local": this access may not share an arrangement. "unset": nothing is saved there yet. */
let owner: "local" | "unset" | "shared" = "local";
// Moves whenever a save starts or ends; a list read across that moment may be out of date.
let epoch = 0;
let pendingSaves = 0;
let saveQueue: Promise<void> = Promise.resolve();
/** What to show again when no pending save succeeds. */
let confirmed: GroupLayout = { order: [], archived: [] };

const shownLayout = (get: GroupStoreGet): GroupLayout => ({
  order: get().groupOrder,
  archived: get().archivedGroupIds,
});

/** Call before reading the Group list, then apply what the answer says about the sidebar. */
export function beginGroupLayoutRead(get: GroupStoreGet) {
  const startedAt = epoch;
  return (groups: GroupMeta[], layout: GroupLayout | null | undefined) => {
    if (pendingSaves > 0 || startedAt !== epoch) {
      get().setGroups(groups);
      return;
    }
    owner = layout ? "shared" : layout === null ? "unset" : "local";
    get().setGroups(groups, layout ?? undefined);
    if (owner === "unset" && isArranged(get, groups)) carryOverLocalLayout(get);
  };
}

/** A browser still in the default order has nothing worth sharing. */
function isArranged(get: GroupStoreGet, groups: GroupMeta[]): boolean {
  const { order, archived } = shownLayout(get);
  return archived.length > 0 || groups.some((group, index) => group.group_id !== order[index]);
}

function carryOverLocalLayout(get: GroupStoreGet): void {
  confirmed = shownLayout(get);
  save(get, { ...confirmed, only_if_unset: true }, false);
}

/** Saves a change already shown; `before` returns if it cannot be saved. */
export function saveGroupLayoutChange(
  get: GroupStoreGet,
  before: GroupLayout,
  change: Partial<GroupLayout>,
): void {
  if (owner === "local") return;
  if (pendingSaves === 0) confirmed = before;
  save(get, owner === "unset" ? shownLayout(get) : change, true);
}

function save(
  get: GroupStoreGet,
  update: Partial<GroupLayout> & { only_if_unset?: boolean },
  reportFailure: boolean,
): void {
  pendingSaves += 1;
  epoch += 1;
  saveQueue = saveQueue.then(async () => {
    const resp = await api.saveGroupLayout(update).catch(() => null);
    pendingSaves -= 1;
    epoch += 1;
    if (resp?.ok) {
      owner = "shared";
      confirmed = resp.result.group_layout;
    } else if (reportFailure) {
      useUIStore.getState().showError(i18n.t("layout:groupLayoutSaveFailed"));
    }
    // A later change is already shown and still being saved.
    if (pendingSaves === 0) get().setGroups(get().groups, confirmed);
  });
}
