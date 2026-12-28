import type { PointerEvent } from "react";

/** Keep the keyboard steady while the new message is laid out. A tap still
 * generates its normal click, and dragging off the button still cancels it. */
export function preserveComposerFocusOnSend(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType !== "touch" || !event.isPrimary) return;
  const button = event.currentTarget;
  const input = button.ownerDocument.activeElement;
  if (input?.tagName === "TEXTAREA" && button.closest("[data-composer-surface]")?.contains(input)) {
    event.preventDefault();
  }
}
