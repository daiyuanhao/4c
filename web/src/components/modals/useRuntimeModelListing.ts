import { useSyncExternalStore } from "react";
import { onAuthChange } from "../../services/api/base";
import {
  fetchRuntimeModels,
  isRuntimeModel,
  type ListedModelRuntime,
  type RuntimeModel,
} from "../../services/api/system";
import { useUIStore } from "../../stores/useUIStore";
import { CLAUDE_PRESET_MODELS, type ModelRuntime } from "./runtimeModelCommand";

// The host lists installed CLI models by runtime, independently of the member.
// Match its TTL. Revalidate on open without clearing the last usable choices.
const TTL = 15 * 60_000;
const RETRY = 30_000;
type Listing = {
  identity: string | null;
  models: RuntimeModel[];
  refreshAt: number;
  loading?: boolean;
  error?: "missing" | "unavailable";
};
const empty: Listing = { identity: null, models: [], refreshAt: 0 };
const claudePresets: Listing = { ...empty, models: CLAUDE_PRESET_MODELS };
const fallbackModels = (runtime: ListedModelRuntime): RuntimeModel[] =>
  runtime === "claude" ? CLAUDE_PRESET_MODELS : [];
const listings = new Map<ListedModelRuntime, Listing>();
const listeners = new Set<() => void>();
const key = (runtime: ListedModelRuntime) => `cccc.runtime-models.v1.${runtime}`;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  for (const listener of listeners) listener();
}

function removeSaved(runtime: ListedModelRuntime) {
  try {
    sessionStorage.removeItem(key(runtime));
  } catch {
    // Private WebViews may offer memory only.
  }
}

export function resetComposerModelListingCache() {
  listings.clear();
  removeSaved("codex");
  removeSaved("claude");
  removeSaved("antigravity");
  notify();
}
onAuthChange(resetComposerModelListingCache);

function getListing(runtime: ListedModelRuntime, identity: string | null): Listing {
  const known = listings.get(runtime);
  if (known?.identity === identity) return known;
  let listing: Listing = { ...empty, identity, models: fallbackModels(runtime) };
  if (identity) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key(runtime)) || "null");
      if (
        saved?.identity === identity &&
        Array.isArray(saved.models) &&
        saved.models.length &&
        saved.models.every(isRuntimeModel) &&
        Number.isFinite(saved.refreshAt) &&
        saved.refreshAt <= Date.now() + TTL
      ) {
        listing = { identity, models: saved.models, refreshAt: saved.refreshAt };
      }
    } catch {
      // An absent or corrupt snapshot should not prevent the first read.
    }
  }
  listings.set(runtime, listing);
  return listing;
}

async function load(runtime: ListedModelRuntime, identity: string | null, refresh: boolean) {
  const previous = getListing(runtime, identity);
  if (previous.loading || (!refresh && Date.now() < previous.refreshAt)) return;
  const pending = { ...previous, loading: true, error: undefined };
  listings.set(runtime, pending);
  notify();
  const response = await Promise.resolve(fetchRuntimeModels(runtime, { refresh })).catch(
    () => null,
  );
  if (listings.get(runtime) !== pending) return; // Session changed during the read.
  if (response?.ok && response.result.models.length) {
    const { models, complete } = response.result;
    const listing = { identity, models, refreshAt: Date.now() + (complete ? TTL : RETRY) };
    listings.set(runtime, listing);
    if (identity && complete) {
      try {
        // Only the display catalog is needed across reloads. Never store command or account settings.
        const choices = models.map(
          ({ id, label, resolved_model, is_default, default_effort, efforts }) => ({
            id,
            label,
            ...(resolved_model ? { resolved_model } : {}),
            is_default,
            default_effort,
            efforts: efforts.map(({ value }) => ({ value })),
          }),
        );
        sessionStorage.setItem(key(runtime), JSON.stringify({ ...listing, models: choices }));
      } catch {
        // Continue with the in-memory list.
      }
    }
  } else {
    const error = response && !response.ok ? response.error : null;
    const missing = error?.code === "runtime_not_installed";
    const discard =
      missing ||
      error?.httpStatus === 401 ||
      error?.httpStatus === 403 ||
      error?.code === "forbidden";
    if (discard) removeSaved(runtime);
    listings.set(runtime, {
      identity,
      models: discard ? [] : previous.models.length ? previous.models : fallbackModels(runtime),
      error: missing ? "missing" : "unavailable",
      refreshAt: Date.now() + RETRY,
    });
  }
  notify();
}

export function useRuntimeModelListing(runtime: ModelRuntime | null) {
  const listed: ListedModelRuntime | null = runtime;
  const identity = useUIStore((s) => (s.isWebAdmin ? s.webIdentityKey : null));
  const listing = useSyncExternalStore(
    subscribe,
    () => (listed ? getListing(listed, identity) : empty),
    () => (listed === "claude" ? claudePresets : empty),
  );
  return { listed, listing, load: (refresh: boolean) => listed && load(listed, identity, refresh) };
}
