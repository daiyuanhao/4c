import { useEffect, useRef, useState } from "react";
import i18n from "../i18n";
import {
  dismissReleaseNotice,
  fetchUpdateStatus,
  onAutomaticUpdateChange,
  type ReleaseNotice,
} from "../services/api/update";

const STATUS_POLL_MS = 5 * 60 * 1000;
/** A connection made this soon after a successful read has nothing newer to ask for. */
const RECENT_READ_MS = 3_000;

/** Reads the host's shared result. Only the host checks the release index. */
export function useReleaseNotice(
  enabled: boolean,
  sseStatus: string | undefined,
  showError: (message: string) => void,
) {
  const [notice, setNotice] = useState<ReleaseNotice | null>(null);
  const readOnConnect = useRef<() => void>(() => {});

  useEffect(() => {
    if (!enabled) {
      setNotice(null);
      return;
    }
    let stopped = false;
    let request = 0;
    let lastRead: { at: number; ok: Promise<boolean> } | null = null;
    const read = async (): Promise<boolean> => {
      const reading = ++request;
      const result = await fetchUpdateStatus();
      if (stopped || reading !== request) return result.ok;
      if (result.ok) setNotice(result.result.status?.automatic?.notice ?? null);
      else if (result.error.code === "auth_required" || result.error.code === "admin_required")
        setNotice(null);
      return result.ok;
    };
    const readVisible = () => {
      if (document.visibilityState === "hidden") return;
      lastRead = { at: Date.now(), ok: read().catch(() => false) };
    };
    const unsubscribe = onAutomaticUpdateChange((status) => {
      request += 1;
      setNotice(status.notice);
    });
    readOnConnect.current = () => {
      const recent = lastRead;
      if (!recent || Date.now() - recent.at >= RECENT_READ_MS) {
        readVisible();
        return;
      }
      void recent.ok.then((ok) => {
        if (!ok && !stopped && lastRead === recent) readVisible();
      });
    };
    readVisible();
    window.addEventListener("focus", readVisible);
    document.addEventListener("visibilitychange", readVisible);
    const timer = window.setInterval(readVisible, STATUS_POLL_MS);
    return () => {
      stopped = true;
      readOnConnect.current = () => {};
      unsubscribe();
      window.removeEventListener("focus", readVisible);
      document.removeEventListener("visibilitychange", readVisible);
      window.clearInterval(timer);
    };
  }, [enabled]);

  useEffect(() => {
    if (sseStatus === "connected") readOnConnect.current();
  }, [sseStatus]);

  return {
    notice: enabled ? notice : null,
    dismiss: async () => {
      if (!enabled || !notice) return;
      const result = await dismissReleaseNotice(notice.version);
      if (!result.ok) {
        await i18n.loadNamespaces("settings");
        showError(i18n.t("settings:update.dismissNoticeFailed"));
      }
    },
  };
}
