import { createContext } from "react";
import { beginPendingPageWork } from "../../stores/usePendingPageWork";

// WebKit remembers a failed module URL for the document's lifetime. Only
// the pane the user retries may select a second entry from the same build.
export const TerminalRetry = createContext(false);

// The explicit retry should not cause Vite's global preload handler to
// reload the rest of the page when the second request also fails.
export async function retryTerminalImport<T>(load: () => Promise<T>): Promise<T> {
  await Promise.resolve();
  const done = beginPendingPageWork();
  try {
    return await load();
  } finally {
    done();
  }
}
