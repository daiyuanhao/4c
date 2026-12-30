import { createContext, useContext } from "react";
import type { ActorAvatarBadge } from "../../types";
import { MAIN_CHET_SESSION_ID, type FurtherChet } from "../../services/api/chets";

/** The Chet a panel shows, when it is one the user added; null for the first. */
export const ChetScopeContext = createContext<FurtherChet | null>(null);

export const useChetScope = () => useContext(ChetScopeContext);

export const useChetName = () => useContext(ChetScopeContext)?.name ?? "Chet";

/** Active session ID within the current Chet (`"main"` for the primary conversation). */
export const ChetSessionContext = createContext<string>(MAIN_CHET_SESSION_ID);

export const useChetSessionId = () => useContext(ChetSessionContext);

/**
 * 覆盖对话流中助手的头像呈现（用于工作组独立分身复用 Chet 对话面板时展示源成员头像，
 * 而非 Chet 毛绒球）；为 null 时保持默认 ChetHead。
 */
export type ChetAssistantAvatarSpec = {
  avatarUrl?: string | null;
  avatarBadge?: ActorAvatarBadge | null;
  chetId?: string | null;
  runtime?: string | null;
  title?: string | null;
  isDark: boolean;
  /** 空状态副文案覆盖（不传时沿用默认 chet.emptyHint）。 */
  emptyHint?: string;
};

export const ChetAssistantAvatarContext = createContext<ChetAssistantAvatarSpec | null>(null);

export const useChetAssistantAvatar = () => useContext(ChetAssistantAvatarContext);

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
