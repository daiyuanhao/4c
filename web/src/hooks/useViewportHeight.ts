// useViewportHeight: Handles the virtual keyboard on mobile.
//
// Problem: mobile browsers disagree on whether `100dvh` includes the virtual
// keyboard. Subtracting the keyboard offset from `100dvh` can therefore shrink
// the app twice on iOS.
//
// Solution: size and position the app from the visual viewport. iOS may pan the
// visual viewport to reveal a focused textarea, so height alone is insufficient:
// the app must also follow the visual viewport's top edge.
import { useEffect } from "react";

/** Marks the element placed by `VISUAL_VIEWPORT_BOX` at the visible viewport top. */
export const VISUAL_VIEWPORT_BOX_ATTRIBUTE = "data-visual-viewport-box";

export interface VisualViewportLayout {
  height: string;
  offsetTop: string;
}

/**
 * Box that follows the visible viewport published by `useViewportHeight`, so a
 * full-screen surface stays above the mobile keyboard. Without the variables it
 * falls back to the full dynamic viewport, matching `inset-0` on desktop.
 */
export const VISUAL_VIEWPORT_BOX = {
  top: "var(--app-viewport-offset-top, 0px)",
  height: "var(--app-viewport-height, 100dvh)",
  maxHeight: "var(--app-viewport-height, 100dvh)",
} as const;

export function getVisualViewportLayout(
  height: number,
  offsetTop: number,
  pageTop: number,
  windowScrollY: number,
): VisualViewportLayout | null {
  if (!Number.isFinite(height) || height <= 0) return null;

  // pageTop - scrollY is equivalent to offsetTop in conforming browsers, but
  // remains useful when WebKit briefly reports a stale zero offset during the
  // keyboard animation.
  const pageOffset =
    Number.isFinite(pageTop) && Number.isFinite(windowScrollY) ? pageTop - windowScrollY : 0;
  const top = Math.round(Math.max(0, Number.isFinite(offsetTop) ? offsetTop : 0, pageOffset));
  const roundedHeight = Math.round(height);
  if (roundedHeight <= 0) return null;
  return { height: `${roundedHeight}px`, offsetTop: `${top}px` };
}

export function useViewportHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return; // Not supported (desktop browsers, older mobile)
    let rafId: number | null = null;
    let delayedSync: number | undefined;
    let lastHeight = "";
    let lastOffsetTop = "";

    function syncViewport() {
      if (!vv) return;
      const layout = getVisualViewportLayout(vv.height, vv.offsetTop, vv.pageTop, window.scrollY);
      if (!layout) return;
      if (layout.height !== lastHeight) {
        lastHeight = layout.height;
        document.documentElement.style.setProperty("--app-viewport-height", layout.height);
      }
      if (layout.offsetTop !== lastOffsetTop) {
        lastOffsetTop = layout.offsetTop;
        document.documentElement.style.setProperty("--app-viewport-offset-top", layout.offsetTop);
      }
    }

    function scheduleSync(withDelayedFollowUp: boolean) {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          syncViewport();
        });
      }
      if (withDelayedFollowUp) {
        window.clearTimeout(delayedSync);
        // WebKit can expose the final offset a frame after the resize event.
        delayedSync = window.setTimeout(syncViewport, 50);
      }
    }

    const onResize = () => scheduleSync(true);
    const onScroll = () => scheduleSync(false);

    vv.addEventListener("resize", onResize);
    vv.addEventListener("scroll", onScroll);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll);
    syncViewport();

    return () => {
      vv.removeEventListener("resize", onResize);
      vv.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.clearTimeout(delayedSync);
      document.documentElement.style.removeProperty("--app-viewport-height");
      document.documentElement.style.removeProperty("--app-viewport-offset-top");
    };
  }, []);
}
