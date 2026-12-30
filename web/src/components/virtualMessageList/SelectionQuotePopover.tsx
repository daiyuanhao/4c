import { useCallback, useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Quote } from "lucide-react";
import { useTranslation } from "react-i18next";
import { classNames } from "../../utils/classNames";

type SelectionQuoteAnchor = {
  text: string;
  left: number;
  top: number;
  placement: "above" | "below";
};

const POPOVER_EDGE_MARGIN_PX = 56;
const POPOVER_OFFSET_PX = 8;
const TOP_FLIP_THRESHOLD_PX = 56;

function elementFromNode(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function isEditableOrPopover(node: Node | null): boolean {
  const el = elementFromNode(node);
  if (!el) return false;
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-selection-quote-popover]',
    ),
  );
}

function isInsideMessageRow(node: Node | null, container: HTMLElement): boolean {
  const el = elementFromNode(node);
  if (!el || !container.contains(el)) return false;
  return Boolean(el.closest('[data-message-row="true"]'));
}

function readSelectionAnchor(container: HTMLElement): SelectionQuoteAnchor | null {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  if (!win) return null;
  const selection = win.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const text = selection.toString().trim();
  if (!text) return null;

  const range = selection.getRangeAt(0);
  if (
    !container.contains(range.startContainer) ||
    !container.contains(range.endContainer) ||
    isEditableOrPopover(range.startContainer) ||
    isEditableOrPopover(range.endContainer)
  ) {
    return null;
  }

  if (
    !isInsideMessageRow(range.startContainer, container) &&
    !isInsideMessageRow(range.endContainer, container)
  ) {
    return null;
  }

  let rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    const firstRect = range.getClientRects()[0];
    if (!firstRect) return null;
    rect = firstRect;
  }
  if (rect.width === 0 && rect.height === 0) return null;

  const viewportWidth = win.innerWidth || 1024;
  const centerX = rect.left + rect.width / 2;
  const left = Math.min(
    Math.max(centerX, POPOVER_EDGE_MARGIN_PX),
    Math.max(POPOVER_EDGE_MARGIN_PX, viewportWidth - POPOVER_EDGE_MARGIN_PX),
  );
  const flipBelow = rect.top < TOP_FLIP_THRESHOLD_PX;
  const top = flipBelow ? rect.bottom + POPOVER_OFFSET_PX : rect.top - POPOVER_OFFSET_PX;

  return { text, left, top, placement: flipBelow ? "below" : "above" };
}

export function SelectionQuotePopover({
  containerRef,
  enabled,
  onQuoteText,
}: {
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onQuoteText?: (text: string) => void;
}) {
  const { t } = useTranslation("chat");
  const [anchor, setAnchor] = useState<SelectionQuoteAnchor | null>(null);

  const syncSelection = useCallback(() => {
    const container = containerRef.current;
    if (!enabled || !onQuoteText || !container) {
      setAnchor(null);
      return;
    }
    setAnchor(readSelectionAnchor(container));
  }, [containerRef, enabled, onQuoteText]);

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !onQuoteText || !container) {
      setAnchor(null);
      return undefined;
    }
    const doc = container.ownerDocument;
    const win = doc.defaultView;
    const clear = () => setAnchor(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAnchor(null);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      syncSelection();
    };

    doc.addEventListener("selectionchange", syncSelection);
    doc.addEventListener("mouseup", syncSelection);
    doc.addEventListener("keyup", onKeyUp);
    doc.addEventListener("keydown", onKeyDown);
    container.addEventListener("scroll", clear, { passive: true });
    win?.addEventListener("resize", clear);

    return () => {
      doc.removeEventListener("selectionchange", syncSelection);
      doc.removeEventListener("mouseup", syncSelection);
      doc.removeEventListener("keyup", onKeyUp);
      doc.removeEventListener("keydown", onKeyDown);
      container.removeEventListener("scroll", clear);
      win?.removeEventListener("resize", clear);
    };
  }, [containerRef, enabled, onQuoteText, syncSelection]);

  if (!enabled || !onQuoteText || !anchor || typeof document === "undefined") return null;

  const handleQuote = () => {
    const text = anchor.text;
    setAnchor(null);
    window.getSelection()?.removeAllRanges();
    onQuoteText(text);
  };

  return createPortal(
    <div
      data-selection-quote-popover
      data-placement={anchor.placement}
      style={{
        position: "fixed",
        left: `${anchor.left}px`,
        top: `${anchor.top}px`,
        transform: anchor.placement === "above" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
      }}
      className="z-50"
    >
      <button
        type="button"
        data-selection-quote-button
        title={t("quoteSelectionTitle", { defaultValue: "Add selected text as a quote" })}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => event.preventDefault()}
        onClick={handleQuote}
        className={classNames(
          "glass-panel inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] px-2.5 text-xs font-medium text-[var(--color-text-primary)] shadow-md transition-colors hover:bg-[var(--glass-tab-bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-text-secondary)]",
        )}
      >
        <Quote size={12} aria-hidden="true" className="shrink-0 opacity-80" />
        <span>{t("quoteSelection", { defaultValue: "Quote" })}</span>
      </button>
    </div>,
    document.body,
  );
}
