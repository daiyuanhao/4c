import { create } from "zustand";

import {
  fetchChetUnattended,
  updateChetUnattended,
  type ChetUnattended,
} from "../services/api/chet";

interface UnattendedState {
  /** Unknown until the first read; then the instance's current setting. */
  unattended: ChetUnattended | null;
  saving: boolean;
  error: string;
  refresh: () => Promise<void>;
  setEnabled: (enabled: boolean, groupIds?: readonly string[]) => Promise<void>;
}

// Each change bumps the version. A read started before a change, or answered while one is in
// flight, may carry the old setting, so it never replaces what the change stored.
let version = 0;
let refreshAfterSave = false;

/** The first Chet's header and sidebar share the last confirmed selection. */
export const useUnattendedStore = create<UnattendedState>((set, get) => ({
  unattended: null,
  saving: false,
  error: "",
  refresh: async () => {
    if (get().saving) {
      refreshAfterSave = true;
      return;
    }
    const started = ++version;
    const response = await fetchChetUnattended();
    if (started === version) {
      set(
        response.ok
          ? { unattended: response.result, error: "" }
          : { error: response.error.message },
      );
    }
  },
  setEnabled: async (enabled, groupIds) => {
    if (get().saving || groupIds?.length === 0) return;
    version += 1;
    set({ saving: true, error: "" });
    try {
      const response = groupIds
        ? await updateChetUnattended(enabled, groupIds)
        : await updateChetUnattended(enabled);
      set(response.ok ? { unattended: response.result } : { error: response.error.message });
    } finally {
      version += 1;
      set({ saving: false });
      if (refreshAfterSave) {
        refreshAfterSave = false;
        await get().refresh();
      }
    }
  },
}));
