import { apiJson } from "./base";
import type { ActorUsageLimits } from "../../types";

export type GlobalUsageProviderPayload = {
  runtime: string;
  display_name?: string | null;
  usage?: ActorUsageLimits | null;
  error?: string | null;
  refreshable?: boolean;
};

export type GlobalUsageLimitsPayload = {
  providers?: GlobalUsageProviderPayload[];
  refreshing?: boolean;
};

export function fetchGlobalUsageLimits(refresh = false, init?: RequestInit) {
  const path = refresh ? "/api/v1/usage-limits?refresh=true" : "/api/v1/usage-limits";
  return apiJson<GlobalUsageLimitsPayload>(path, { ...init, cache: "no-store" });
}

/** Only the open administrator popover requests a login. Never cache it with actor usage. */
export function fetchUsageAccount(runtime: string, signal: AbortSignal) {
  return apiJson<{ account_email: string; reported_at: string } | null>(
    `/api/v1/usage-limits?account=${encodeURIComponent(runtime)}`,
    { signal, cache: "no-store" },
  );
}
