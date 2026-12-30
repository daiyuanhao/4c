import { useEffect, useRef } from "react";

// Passing through the sidebar should not fetch a transcript for every row.
export function useGroupWarmIntent(groupId: string, warm?: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, [groupId]);
  return {
    onMouseEnter: () => {
      cancel();
      if (warm) timer.current = setTimeout(warm, 150);
    },
    onMouseLeave: cancel,
    onFocus: () => {
      cancel();
      warm?.();
    },
  };
}
