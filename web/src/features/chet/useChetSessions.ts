import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { workspaceCovered } from "../../utils/workspaceVisibility";
import {
  createChetSession,
  fetchChetSessions,
  isChetOpenedSessionEnded,
  isChetSessionWorking,
  MAIN_CHET_SESSION_ID,
  stopChetOpenedSession,
  updateChetSession,
  type ChetOpenedSession,
  type ChetSessionBranchRef,
  type ChetSessionModelChoice,
  type ChetSessionRuntimeChoice,
  type ChetSessionSummary,
} from "../../services/api/chetSessions";
import { newClientId } from "../../utils/clientId";
import { loadChetSessionSeenResults, saveChetSessionSeenResult } from "./chetDraft";

const SESSIONS_BUSY_POLL_MS = 1_500;
const SESSIONS_IDLE_POLL_MS = 5_000;

export type ChetSessionsActionResult =
  | { ok: true; session: ChetSessionSummary }
  | { ok: false; code: string; message: string };

/**
 * 管理单个 Chet 下的多并发 Session Tab 列表：
 * - 单次 GET /chet/sessions 轮询（有任意会话干活 1.5s，全部空闲 5s），避免逐 Tab 轮询；
 * - 若旧版后端返回 404，自动静默降级为单 main 会话模式（supported = false）；
 * - 使用 latest_result_id 本地对比维护各非活跃 Tab 的未读状态。
 */
export function useChetSessions({
  chet,
  enabled,
  open,
}: {
  chet?: string;
  enabled: boolean;
  open: boolean;
}) {
  const [supported, setSupported] = useState(false);
  const [sessions, setSessions] = useState<ChetSessionSummary[]>([]);
  const [opened, setOpened] = useState<ChetOpenedSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(MAIN_CHET_SESSION_ID);
  const [seenResults, setSeenResults] = useState<Record<string, string>>(() =>
    loadChetSessionSeenResults(chet),
  );
  const [busyAction, setBusyAction] = useState(false);
  const mountedRef = useRef(true);
  const unsupportedRef = useRef(false);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const anyWorkingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setSeenResults(loadChetSessionSeenResults(chet));
    setActiveSessionId(MAIN_CHET_SESSION_ID);
    unsupportedRef.current = false;
    setSupported(false);
    setSessions([]);
    setOpened([]);
  }, [chet]);

  const markSessionSeen = useCallback(
    (sessionId: string, resultId: string | null) => {
      if (!sessionId || !resultId) return;
      setSeenResults((current) => {
        if (current[sessionId] === resultId) return current;
        return saveChetSessionSeenResult(sessionId, resultId, chet);
      });
    },
    [chet],
  );

  const applySessions = useCallback(
    (list: ChetSessionSummary[]) => {
      const cards = list.flatMap((item) => item.opened ?? []);
      setSupported(true);
      setSessions(list);
      setOpened(cards);
      anyWorkingRef.current =
        list.some((item) => !item.archived && isChetSessionWorking(item)) ||
        cards.some((item) => !isChetOpenedSessionEnded(item));
      const activeId = activeSessionIdRef.current;
      const activeEntry = list.find((item) => item.id === activeId && !item.archived);
      if (activeEntry) {
        if (open && activeEntry.latest_result_id) {
          markSessionSeen(activeEntry.id, activeEntry.latest_result_id);
        }
      } else if (activeId !== MAIN_CHET_SESSION_ID) {
        setActiveSessionId(MAIN_CHET_SESSION_ID);
      }
    },
    [markSessionSeen, open],
  );

  const refresh = useCallback(async () => {
    if (!enabled || unsupportedRef.current) return;
    const response = await fetchChetSessions(chet);
    if (!mountedRef.current) return;
    if (response.ok) {
      applySessions(response.result);
      return;
    }
    if (
      response.error.code !== "chet_not_found" &&
      (response.error.httpStatus === 404 || response.error.code === "not_found")
    ) {
      unsupportedRef.current = true;
      setSupported(false);
    }
  }, [applySessions, chet, enabled]);

  useEffect(() => {
    if (!enabled || !open || unsupportedRef.current) return undefined;
    let cancelled = false;
    let timer = 0;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, delay);
    };
    const run = async () => {
      if (
        document.visibilityState === "visible" &&
        (!workspaceCovered() || anyWorkingRef.current)
      ) {
        await refresh();
      }
      if (cancelled || unsupportedRef.current) return;
      schedule(anyWorkingRef.current ? SESSIONS_BUSY_POLL_MS : SESSIONS_IDLE_POLL_MS);
    };
    schedule(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, open, refresh]);

  const selectSession = useCallback(
    (sessionId: string) => {
      setActiveSessionId(sessionId);
      const target = sessions.find((item) => item.id === sessionId);
      if (target?.latest_result_id) markSessionSeen(sessionId, target.latest_result_id);
    },
    [markSessionSeen, sessions],
  );

  const createSession = useCallback(
    async (options?: {
      title?: string;
      branchFrom?: ChetSessionBranchRef;
    }): Promise<ChetSessionsActionResult> => {
      setBusyAction(true);
      try {
        const response = await createChetSession(
          {
            id: newClientId(),
            ...(options?.title !== undefined ? { title: options.title } : {}),
            ...(options?.branchFrom ? { branch_from: options.branchFrom } : {}),
          },
          chet,
        );
        if (!mountedRef.current) {
          return { ok: false, code: "unmounted", message: "Component unmounted" };
        }
        if (!response.ok) {
          return { ok: false, code: response.error.code, message: response.error.message };
        }
        const created = response.result;
        setSupported(true);
        setSessions((current) => {
          const exists = current.some((item) => item.id === created.id);
          return exists
            ? current.map((item) => (item.id === created.id ? created : item))
            : [...current, created];
        });
        setActiveSessionId(created.id);
        if (created.latest_result_id) markSessionSeen(created.id, created.latest_result_id);
        return { ok: true, session: created };
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [chet, markSessionSeen],
  );

  const renameSession = useCallback(
    async (sessionId: string, title: string): Promise<ChetSessionsActionResult> => {
      const trimmed = title.trim();
      const response = await updateChetSession(sessionId, { title: trimmed }, chet);
      if (!mountedRef.current) {
        return { ok: false, code: "unmounted", message: "Component unmounted" };
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message };
      }
      const updated = response.result;
      setSessions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      return { ok: true, session: updated };
    },
    [chet],
  );

  const setSessionModel = useCallback(
    async (
      sessionId: string,
      model: ChetSessionModelChoice | null,
      discardCurrentWork = false,
    ): Promise<ChetSessionsActionResult> => {
      const response = await updateChetSession(sessionId, { model, discardCurrentWork }, chet);
      if (!mountedRef.current) {
        return { ok: false, code: "unmounted", message: "Component unmounted" };
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message };
      }
      const updated = response.result;
      setSessions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      return { ok: true, session: updated };
    },
    [chet],
  );

  const setSessionRuntime = useCallback(
    async (
      sessionId: string,
      runtime: ChetSessionRuntimeChoice | null,
      options?: { model?: ChetSessionModelChoice | null; discardCurrentWork?: boolean },
    ): Promise<ChetSessionsActionResult> => {
      const response = await updateChetSession(
        sessionId,
        {
          runtime,
          ...(options?.model !== undefined ? { model: options.model } : {}),
          discardCurrentWork: options?.discardCurrentWork,
        },
        chet,
      );
      if (!mountedRef.current) {
        return { ok: false, code: "unmounted", message: "Component unmounted" };
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message };
      }
      const updated = response.result;
      setSessions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      return { ok: true, session: updated };
    },
    [chet],
  );

  const archiveSession = useCallback(
    async (sessionId: string): Promise<ChetSessionsActionResult> => {
      if (sessionId === MAIN_CHET_SESSION_ID) {
        return { ok: false, code: "invalid_request", message: "Main session cannot be archived" };
      }
      const response = await updateChetSession(sessionId, { archived: true }, chet);
      if (!mountedRef.current) {
        return { ok: false, code: "unmounted", message: "Component unmounted" };
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message };
      }
      const updated = response.result;
      setSessions((current) => {
        const next = current.map((item) => (item.id === updated.id ? updated : item));
        if (activeSessionIdRef.current === sessionId) {
          const remaining = next.filter((item) => !item.archived);
          const idx = current.filter((item) => !item.archived).findIndex((i) => i.id === sessionId);
          const fallback = remaining[Math.max(0, idx - 1)]?.id ?? MAIN_CHET_SESSION_ID;
          setActiveSessionId(fallback);
        }
        return next;
      });
      return { ok: true, session: updated };
    },
    [chet],
  );

  const restoreSession = useCallback(
    async (sessionId: string): Promise<ChetSessionsActionResult> => {
      const response = await updateChetSession(sessionId, { archived: false }, chet);
      if (!mountedRef.current) {
        return { ok: false, code: "unmounted", message: "Component unmounted" };
      }
      if (!response.ok) {
        return { ok: false, code: response.error.code, message: response.error.message };
      }
      const updated = response.result;
      setSessions((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setActiveSessionId(updated.id);
      if (updated.latest_result_id) markSessionSeen(updated.id, updated.latest_result_id);
      return { ok: true, session: updated };
    },
    [chet, markSessionSeen],
  );

  const stopOpened = useCallback(
    async (id: string): Promise<boolean> => {
      const response = await stopChetOpenedSession(id);
      if (!mountedRef.current) return true;
      if (!response.ok) return false;
      const stopped = response.result;
      setOpened((current) => current.map((item) => (item.id === stopped.id ? stopped : item)));
      void refresh();
      return true;
    },
    [refresh],
  );

  const openSessions = useMemo(() => sessions.filter((item) => !item.archived), [sessions]);
  const archivedSessions = useMemo(() => sessions.filter((item) => item.archived), [sessions]);
  const unreadSessionIds = useMemo(() => {
    const unread = new Set<string>();
    for (const item of openSessions) {
      if (item.id === activeSessionId) continue;
      if (item.latest_result_id && seenResults[item.id] !== item.latest_result_id) {
        unread.add(item.id);
      }
    }
    return unread;
  }, [activeSessionId, openSessions, seenResults]);

  const activeSession = useMemo(
    () => sessions.find((item) => item.id === activeSessionId) ?? null,
    [activeSessionId, sessions],
  );

  return {
    supported,
    sessions,
    openSessions,
    archivedSessions,
    activeSessionId,
    activeSession,
    unreadSessionIds,
    opened,
    stopOpened,
    busyAction,
    refresh,
    selectSession,
    createSession,
    renameSession,
    setSessionModel,
    setSessionRuntime,
    archiveSession,
    restoreSession,
  };
}
