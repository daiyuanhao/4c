import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClientSessionId } from "../codexVoice/codexVoiceMedia";
import type { ChetSessionModelChoice } from "../../services/api/chetSessions";
import {
  createGroupClone,
  deleteGroupClone,
  fetchGroupClones,
  isGroupClonesRouteMissing,
  isGroupCloneWorking,
  updateGroupClone,
  type GroupCloneSummary,
} from "../../services/api/groupClones";
import { WORKSPACE_VISIBILITY, workspaceCovered } from "../../utils/workspaceVisibility";

const BUSY_POLL_MS = 2_000;
const IDLE_POLL_MS = 6_000;
const SEEN_KEY_PREFIX = "cccc.groupClones.seen.v1";

function seenStorageKey(groupId: string): string {
  return `${SEEN_KEY_PREFIX}:${groupId}`;
}

function loadSeenResults(groupId: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(seenStorageKey(groupId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function saveSeenResults(groupId: string, map: Record<string, string>): void {
  try {
    window.localStorage.setItem(seenStorageKey(groupId), JSON.stringify(map));
  } catch {
    // 忽略隐私模式等存储受限场景
  }
}

export type GroupCloneActionResult<T = void> = T extends void
  ? { ok: true } | { ok: false; code: string; message: string }
  : { ok: true; data: T } | { ok: false; code: string; message: string };

/**
 * 管理单个工作组下的独立分身（Clones）列表、轮询同步、未读追踪、创建、改名、切模型与彻底销毁。
 */
export function useGroupClones({ groupId, enabled }: { groupId: string; enabled: boolean }) {
  const [supported, setSupported] = useState(true);
  const [clones, setClones] = useState<GroupCloneSummary[]>([]);
  const [activeCloneId, setActiveCloneId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [seenResults, setSeenResults] = useState<Record<string, string>>(() =>
    groupId ? loadSeenResults(groupId) : {},
  );

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const activeCloneIdRef = useRef<string | null>(activeCloneId);
  activeCloneIdRef.current = activeCloneId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切换工作组时重置本组分身列表与当前选中态。
  useEffect(() => {
    setSupported(true);
    setClones([]);
    setActiveCloneId(null);
    setSeenResults(groupId ? loadSeenResults(groupId) : {});
  }, [groupId]);

  const markSeen = useCallback(
    (cloneId: string, resultId: string | null) => {
      if (!groupId || !resultId) return;
      setSeenResults((prev) => {
        if (prev[cloneId] === resultId) return prev;
        const next = { ...prev, [cloneId]: resultId };
        saveSeenResults(groupId, next);
        return next;
      });
    },
    [groupId],
  );

  const applyClones = useCallback(
    (nextClones: GroupCloneSummary[]) => {
      setClones(nextClones);
      const currentId = activeCloneIdRef.current;
      if (currentId) {
        const current = nextClones.find((item) => item.id === currentId);
        if (!current) {
          setActiveCloneId(null);
        } else if (current.latest_result_id) {
          markSeen(current.id, current.latest_result_id);
        }
      }
      // 首次见到既有分身时默认把当前最新结果记为已读，只对后续新结果亮未读点。
      setSeenResults((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const item of nextClones) {
          if (item.latest_result_id && !(item.id in next)) {
            next[item.id] = item.latest_result_id;
            changed = true;
          }
        }
        if (changed && groupId) saveSeenResults(groupId, next);
        return changed ? next : prev;
      });
    },
    [groupId, markSeen],
  );

  const refresh = useCallback(async () => {
    if (!enabled || !groupId || !supported || inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const response = await fetchGroupClones(groupId);
      if (!mountedRef.current) return;
      if (!response.ok) {
        if (isGroupClonesRouteMissing(response.error)) {
          setSupported(false);
          setClones([]);
          setActiveCloneId(null);
        }
        return;
      }
      applyClones(response.result.clones);
    } finally {
      inFlightRef.current = false;
    }
  }, [applyClones, enabled, groupId, supported]);

  const anyWorking = useMemo(() => clones.some(isGroupCloneWorking), [clones]);
  const hasClones = clones.length > 0;

  useEffect(() => {
    if (!enabled || !groupId || !supported) return undefined;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible" && !workspaceCovered()) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(WORKSPACE_VISIBILITY, onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(WORKSPACE_VISIBILITY, onVisible);
    };
  }, [enabled, groupId, refresh, supported]);

  useEffect(() => {
    if (!enabled || !groupId || !supported || !hasClones) return undefined;
    const interval = anyWorking ? BUSY_POLL_MS : IDLE_POLL_MS;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !workspaceCovered()) void refresh();
    }, interval);
    return () => window.clearInterval(timer);
  }, [anyWorking, enabled, groupId, hasClones, refresh, supported]);

  const selectClone = useCallback(
    (cloneId: string | null) => {
      setActiveCloneId(cloneId);
      if (!cloneId) return;
      const target = clones.find((item) => item.id === cloneId);
      if (target?.latest_result_id) markSeen(cloneId, target.latest_result_id);
    },
    [clones, markSeen],
  );

  const createCloneFromEvent = useCallback(
    async (
      sourceEventId: string,
      title?: string,
    ): Promise<GroupCloneActionResult<GroupCloneSummary>> => {
      if (!groupId || !supported) {
        return { ok: false, code: "unsupported", message: "Group clones are not supported." };
      }
      setBusyAction(true);
      try {
        const id = createClientSessionId();
        const response = await createGroupClone(groupId, {
          id,
          source_event_id: sourceEventId,
          ...(title ? { title } : {}),
        });
        if (!mountedRef.current) {
          return { ok: false, code: "unmounted", message: "" };
        }
        if (!response.ok) {
          if (isGroupClonesRouteMissing(response.error)) setSupported(false);
          return { ok: false, code: response.error.code, message: response.error.message };
        }
        const created = response.result.clone;
        setClones((prev) => [...prev.filter((item) => item.id !== created.id), created]);
        setActiveCloneId(created.id);
        if (created.latest_result_id) markSeen(created.id, created.latest_result_id);
        return { ok: true, data: created };
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [groupId, markSeen, supported],
  );

  const renameClone = useCallback(
    async (cloneId: string, title: string): Promise<GroupCloneActionResult> => {
      if (!groupId || !supported) return { ok: false, code: "unsupported", message: "" };
      setBusyAction(true);
      try {
        const response = await updateGroupClone(groupId, cloneId, { title });
        if (!mountedRef.current) return { ok: false, code: "unmounted", message: "" };
        if (!response.ok) {
          return { ok: false, code: response.error.code, message: response.error.message };
        }
        const updated = response.result.clone;
        setClones((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        return { ok: true };
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [groupId, supported],
  );

  const setCloneModel = useCallback(
    async (
      cloneId: string,
      model: ChetSessionModelChoice | null,
      discardCurrentWork = false,
    ): Promise<GroupCloneActionResult> => {
      if (!groupId || !supported) return { ok: false, code: "unsupported", message: "" };
      setBusyAction(true);
      try {
        const response = await updateGroupClone(groupId, cloneId, { model, discardCurrentWork });
        if (!mountedRef.current) return { ok: false, code: "unmounted", message: "" };
        if (!response.ok) {
          return { ok: false, code: response.error.code, message: response.error.message };
        }
        const updated = response.result.clone;
        setClones((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        return { ok: true };
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [groupId, supported],
  );

  const destroyClone = useCallback(
    async (cloneId: string): Promise<GroupCloneActionResult> => {
      if (!groupId || !supported) return { ok: false, code: "unsupported", message: "" };
      setBusyAction(true);
      try {
        const response = await deleteGroupClone(groupId, cloneId);
        if (!mountedRef.current) return { ok: false, code: "unmounted", message: "" };
        if (!response.ok) {
          return { ok: false, code: response.error.code, message: response.error.message };
        }
        setClones((prev) => prev.filter((item) => item.id !== cloneId));
        if (activeCloneIdRef.current === cloneId) setActiveCloneId(null);
        setSeenResults((prev) => {
          if (!(cloneId in prev)) return prev;
          const next = { ...prev };
          delete next[cloneId];
          saveSeenResults(groupId, next);
          return next;
        });
        return { ok: true };
      } finally {
        if (mountedRef.current) setBusyAction(false);
      }
    },
    [groupId, supported],
  );

  const unreadCloneIds = useMemo(() => {
    const unread = new Set<string>();
    for (const clone of clones) {
      if (clone.id === activeCloneId) continue;
      if (clone.latest_result_id && seenResults[clone.id] !== clone.latest_result_id) {
        unread.add(clone.id);
      }
    }
    return unread;
  }, [activeCloneId, clones, seenResults]);

  const activeClone = useMemo(
    () => (activeCloneId ? (clones.find((item) => item.id === activeCloneId) ?? null) : null),
    [activeCloneId, clones],
  );

  return {
    supported,
    clones,
    activeCloneId,
    activeClone,
    unreadCloneIds,
    busyAction,
    refresh,
    selectClone,
    createCloneFromEvent,
    renameClone,
    setCloneModel,
    destroyClone,
  };
}
