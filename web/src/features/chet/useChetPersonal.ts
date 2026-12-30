import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiResponse } from "../../services/api/base";
import { workspaceCovered } from "../../utils/workspaceVisibility";
import {
  fetchChetPersonal,
  restoreChetChange,
  saveChetFile,
  saveChetLookAround,
  saveChetProactive,
  saveChetUpkeep,
  triggerChetFirstRun,
  type ChetBriefing,
  type ChetFileId,
  type ChetFirstRunResponse,
  type ChetLookAroundSettings,
  type ChetPersonal,
  type ChetProactiveSettings,
  type ChetUpkeepSettings,
} from "../../services/api/chetPersonal";

const OPEN_POLL_MS = 30_000;
const CLOSED_POLL_MS = 60_000;

const seenKey = (chet?: string) => (chet ? `cccc.chets.${chet}.briefing` : "cccc.chet.briefing.v1");

function loadSeen(key: string): string {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function saveSeen(key: string, id: string) {
  try {
    window.localStorage.setItem(key, id);
  } catch {
    // Without storage the mark only lasts as long as this page.
  }
}

function latestBriefingId(data: ChetPersonal | null): string {
  if (!data) return "";
  const all: ChetBriefing[] = [...data.briefings, ...(data.look_around?.reports ?? [])];
  if (all.length === 0) return "";
  let newest = all[0];
  let newestAt = Date.parse(newest.created_at) || 0;
  for (let i = 1; i < all.length; i += 1) {
    const at = Date.parse(all[i].created_at) || 0;
    if (at >= newestAt) {
      newest = all[i];
      newestAt = at;
    }
  }
  return newest.id;
}

/** Why a change was not saved; empty once it was. */
export type ChetSaveError = string;

/** Chet's own files, its reports, and whether it follows up by itself. */
export function useChetPersonal({
  chet,
  enabled,
  open,
}: {
  chet?: string;
  enabled: boolean;
  open: boolean;
}) {
  const [data, setData] = useState<ChetPersonal | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [switchTo, setSwitchTo] = useState<boolean | null>(null);
  const [lookAroundSwitchTo, setLookAroundSwitchTo] = useState<boolean | null>(null);
  const [upkeepSwitchTo, setUpkeepSwitchTo] = useState<boolean | null>(null);
  const key = seenKey(chet);
  const [seen, setSeen] = useState(() => loadSeen(key));
  const mounted = useRef(true);
  /** Every write makes the reads requested before it stale. */
  const writes = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const at = writes.current;
    const response = await fetchChetPersonal(chet);
    if (!mounted.current || at !== writes.current) return null;
    setFailed(!response.ok);
    if (!response.ok) return null;
    setData(response.result);
    return response.result;
  }, [chet]);

  const watching = data?.proactive.enabled === true;
  const lookAroundActive = data?.look_around?.settings.enabled === true;
  const upkeepActive = data?.upkeep?.settings.enabled === true;
  const anyScheduleActive = watching || lookAroundActive || upkeepActive;
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, open, refresh]);
  useEffect(() => {
    if (!enabled) return undefined;
    // Closed, only a scheduled check/report can bring something new.
    if (!open && !anyScheduleActive) return undefined;
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === "visible" && !workspaceCovered()) void refresh();
      },
      open ? OPEN_POLL_MS : CLOSED_POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [anyScheduleActive, enabled, open, refresh]);

  const latest = useMemo(() => latestBriefingId(data), [data]);
  useEffect(() => {
    if (!open || !latest || latest === seen) return;
    saveSeen(key, latest);
    setSeen(latest);
  }, [key, latest, open, seen]);

  const write = useCallback(
    async (send: () => Promise<ApiResponse<ChetPersonal>>): Promise<ChetSaveError> => {
      writes.current += 1;
      setBusy(true);
      const response = await send();
      if (!mounted.current) return "";
      writes.current += 1;
      setBusy(false);
      if (!response.ok) return response.error.code || "failed";
      setFailed(false);
      setData(response.result);
      return "";
    },
    [],
  );

  const saveFile = useCallback(
    (file: ChetFileId, text: string, base: string) =>
      write(() => saveChetFile(file, text, base, chet)),
    [chet, write],
  );

  /** Change a file as it is now, once more if Chet wrote to it meanwhile. */
  const editFile = useCallback(
    async (file: ChetFileId, edit: (text: string) => string | null): Promise<ChetSaveError> => {
      let files = data?.files;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = files?.find((item) => item.file === file);
        const next = current ? edit(current.text) : null;
        if (!current || next === null) return "chet_file_changed";
        const error = await saveFile(file, next, current.revision);
        if (error !== "chet_file_changed") return error;
        files = (await refresh())?.files;
      }
      return "chet_file_changed";
    },
    [data, refresh, saveFile],
  );

  const restore = useCallback(
    (id: string) => write(() => restoreChetChange(id, chet)),
    [chet, write],
  );

  const setProactive = useCallback(
    async (change: Partial<ChetProactiveSettings>): Promise<ChetSaveError> => {
      if (!data) return "failed";
      if (change.enabled !== undefined) setSwitchTo(change.enabled);
      const error = await write(() => saveChetProactive({ ...data.proactive, ...change }, chet));
      if (mounted.current) setSwitchTo(null);
      return error;
    },
    [chet, data, write],
  );

  const setLookAround = useCallback(
    async (change: Partial<ChetLookAroundSettings>): Promise<ChetSaveError> => {
      if (!data?.look_around) return "failed";
      if (change.enabled !== undefined) setLookAroundSwitchTo(change.enabled);
      const error = await write(() =>
        saveChetLookAround({ ...data.look_around!.settings, ...change }, chet),
      );
      if (mounted.current) setLookAroundSwitchTo(null);
      return error;
    },
    [chet, data, write],
  );

  const setUpkeep = useCallback(
    async (change: Partial<ChetUpkeepSettings>): Promise<ChetSaveError> => {
      if (!data?.upkeep) return "failed";
      if (change.enabled !== undefined) setUpkeepSwitchTo(change.enabled);
      const error = await write(() =>
        saveChetUpkeep({ ...data.upkeep!.settings, ...change }, chet),
      );
      if (mounted.current) setUpkeepSwitchTo(null);
      return error;
    },
    [chet, data, write],
  );

  const triggerFirstRun = useCallback(async (): Promise<ChetFirstRunResponse | null> => {
    const response = await triggerChetFirstRun(chet);
    if (!mounted.current || !response.ok) return null;
    if (response.result.state === "started" || response.result.state === "running") {
      setData((current) => (current ? { ...current, first_run: "running" } : current));
    } else if (response.result.state === "done") {
      setData((current) => (current ? { ...current, first_run: "done" } : current));
    }
    return response.result;
  }, [chet]);

  return useMemo(
    () => ({
      data,
      failed,
      busy,
      /** Shows the switch where the user put it while that is being saved. */
      following: switchTo ?? watching,
      lookAroundEnabled: lookAroundSwitchTo ?? lookAroundActive,
      upkeepEnabled: upkeepSwitchTo ?? upkeepActive,
      unread: !open && Boolean(latest) && latest !== seen,
      refresh,
      saveFile,
      editFile,
      restore,
      setProactive,
      setLookAround,
      setUpkeep,
      triggerFirstRun,
    }),
    [
      busy,
      data,
      editFile,
      failed,
      latest,
      lookAroundActive,
      lookAroundSwitchTo,
      open,
      refresh,
      restore,
      saveFile,
      seen,
      setLookAround,
      setProactive,
      setUpkeep,
      switchTo,
      triggerFirstRun,
      upkeepActive,
      upkeepSwitchTo,
      watching,
    ],
  );
}

/**
 * 同步对话结果与个人概览：
 * 1) 历史首次加载之后每当收到新的 `result` 记录，刷新 `personal` 以便及时展示回复底部变更回执；
 * 2) 打开聊天页且 `first_run === "pending"` 时触发一次首轮主动开口，失败或 unavailable 静默降级。
 */
export function useChetPersonalSync({
  personal,
  open,
  loaded,
  readOnly,
  stopped,
  latestResultId,
  onFirstRunStarted,
}: {
  personal: ChetPersonalState;
  open: boolean;
  loaded: boolean;
  readOnly: boolean;
  stopped: boolean;
  latestResultId: string;
  onFirstRunStarted: () => void;
}) {
  const prevResultIdRef = useRef<string | null>(null);
  const firstRunAttemptedRef = useRef(false);

  useEffect(() => {
    if (!loaded) return;
    if (prevResultIdRef.current === null) {
      prevResultIdRef.current = latestResultId;
      return;
    }
    if (latestResultId && latestResultId !== prevResultIdRef.current) {
      prevResultIdRef.current = latestResultId;
      void personal.refresh();
    }
  }, [latestResultId, loaded, personal]);

  const firstRunState = personal.data?.first_run;
  useEffect(() => {
    if (!open || !loaded || readOnly || stopped || firstRunState !== "pending") return;
    if (firstRunAttemptedRef.current) return;
    firstRunAttemptedRef.current = true;
    void personal.triggerFirstRun().then((result) => {
      if (result && (result.state === "started" || result.state === "running")) {
        onFirstRunStarted();
      }
    });
  }, [firstRunState, loaded, onFirstRunStarted, open, personal, readOnly, stopped]);
}

export type ChetPersonalState = ReturnType<typeof useChetPersonal>;
