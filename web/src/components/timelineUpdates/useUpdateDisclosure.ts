import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ShowMoreUpdates, ToggleUpdate } from "./UpdateFold";

/** Owned by the timeline, so virtualization and incoming updates never reset a choice. */
export function useUpdateDisclosure(afterClose: () => void) {
  const closing = useRef(false);
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [visibleCounts, setVisibleCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const setOpen: ToggleUpdate = useCallback((key, open) => {
    closing.current = !open;
    setChoices((previous) => new Map(previous).set(key, open));
    if (!open) {
      setVisibleCounts((previous) => {
        if (!previous.has(key)) return previous;
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    }
  }, []);
  const showMore: ShowMoreUpdates = useCallback((groupId, nextCount) => {
    closing.current = false;
    setVisibleCounts((previous) => new Map(previous).set(groupId, nextCount));
  }, []);
  // Removing rows may leave the reader exactly at the end without emitting a scroll event.
  useLayoutEffect(() => {
    if (!closing.current) return;
    closing.current = false;
    afterClose();
  }, [choices, afterClose]);
  return { choices, setOpen, visibleCounts, showMore };
}
