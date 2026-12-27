export const PENDING_SUMMARY_CHANGED_EVENT = "cccc:pending-summary-changed";

let catchUpExpected = false;

/**
 * Set while the global stream is opening: its opening publishes a change, so a first read
 * made just before would only be repeated.
 */
export function setPendingSummaryCatchUpExpected(expected: boolean): void {
  catchUpExpected = expected;
}

export function pendingSummaryCatchUpExpected(): boolean {
  return catchUpExpected;
}

/** Notifies mounted pending-summary hooks that a realtime event affected Needs You state. */
export function publishPendingSummaryChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PENDING_SUMMARY_CHANGED_EVENT));
}

export function subscribePendingSummaryChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handle = () => listener();
  window.addEventListener(PENDING_SUMMARY_CHANGED_EVENT, handle);
  return () => window.removeEventListener(PENDING_SUMMARY_CHANGED_EVENT, handle);
}
