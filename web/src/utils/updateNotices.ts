import { useSyncExternalStore } from "react";

const KEY = "cccc-update-notices";
const listeners = new Set<() => void>();
let current: boolean | null = null;

function read(): boolean {
  if (current === null) {
    try {
      current = window.localStorage.getItem(KEY) !== "off";
    } catch {
      current = true;
    }
  }
  return current;
}

/** Whether this device shows update cards. Checking by hand in Settings always works. */
export function setUpdateNotices(enabled: boolean) {
  current = enabled;
  try {
    if (enabled) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, "off");
  } catch {
    // Without storage, the choice lasts until this page reloads.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== null) return;
    current = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useUpdateNotices(): boolean {
  return useSyncExternalStore(subscribe, read, () => true);
}
