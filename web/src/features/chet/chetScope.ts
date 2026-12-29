import { createContext, useContext } from "react";
import { MAIN_CHET_SESSION_ID, type FurtherChet } from "../../services/api/chets";

/** The Chet a panel shows, when it is one the user added; null for the first. */
export const ChetScopeContext = createContext<FurtherChet | null>(null);

export const useChetScope = () => useContext(ChetScopeContext);

export const useChetName = () => useContext(ChetScopeContext)?.name ?? "Chet";

/** Active session ID within the current Chet (`"main"` for the primary conversation). */
export const ChetSessionContext = createContext<string>(MAIN_CHET_SESSION_ID);

export const useChetSessionId = () => useContext(ChetSessionContext);

/** Returns undefined for the legacy `main` session so existing API calls and tests keep exact args. */
export function scopedChetSessionId(sessionId?: string): string | undefined {
  const normalized = String(sessionId || "").trim();
  return normalized && normalized !== MAIN_CHET_SESSION_ID ? normalized : undefined;
}

/** Every Chet's panel stays mounted, so an added one's element IDs carry its own. */
export function useChetDomId(): (id: string) => string {
  const further = useContext(ChetScopeContext)?.id;
  return (id) => (further ? `${id}-${further}` : id);
}
