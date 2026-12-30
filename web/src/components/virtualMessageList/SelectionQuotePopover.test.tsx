// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { formatQuotedSelectionForComposer } from "./selectionQuote";
import { SelectionQuotePopover } from "./SelectionQuotePopover";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string" ? opts.defaultValue : key,
  }),
}));

describe("formatQuotedSelectionForComposer", () => {
  it("formats single-line and multi-line selections as markdown blockquotes", () => {
    expect(formatQuotedSelectionForComposer("", "hello world")).toBe("> hello world\n\n");
    expect(formatQuotedSelectionForComposer("", "line 1\n\nline 2\r\n")).toBe(
      "> line 1\n>\n> line 2\n\n",
    );
  });

  it("appends cleanly after existing draft text to support multiple quotes", () => {
    expect(formatQuotedSelectionForComposer("> first quote\n\n", "second quote")).toBe(
      "> first quote\n\n> second quote\n\n",
    );
    expect(formatQuotedSelectionForComposer("请看这两段：", "片段 A")).toBe(
      "请看这两段：\n\n> 片段 A\n\n",
    );
  });

  it("leaves existing text untouched when selection is blank", () => {
    expect(formatQuotedSelectionForComposer("draft", "   \n  ")).toBe("draft");
  });
});

describe("SelectionQuotePopover", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  function Harness({
    enabled = true,
    onQuoteText,
  }: {
    enabled?: boolean;
    onQuoteText: (text: string) => void;
  }) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    return (
      <div>
        <div ref={containerRef} data-testid="log">
          <div data-message-row="true" data-message-id="m1">
            <p data-testid="msg-text">Hello Antigravity quota world</p>
          </div>
          <div data-testid="non-message">Outside message row</div>
          <textarea data-testid="inline-input" defaultValue="editable text" />
        </div>
        <SelectionQuotePopover
          containerRef={containerRef}
          enabled={enabled}
          onQuoteText={onQuoteText}
        />
      </div>
    );
  }

  function mockSelection({
    node,
    text,
    rect = { left: 100, top: 120, right: 260, bottom: 140, width: 160, height: 20 },
  }: {
    node: Node;
    text: string;
    rect?: {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    };
  }) {
    const removeAllRanges = vi.fn();
    const range = {
      startContainer: node,
      endContainer: node,
      getBoundingClientRect: () => rect as DOMRect,
      getClientRects: () => [rect as DOMRect],
    } as unknown as Range;
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => text,
      getRangeAt: () => range,
      removeAllRanges,
    } as unknown as Selection);
    return { removeAllRanges };
  }

  it("shows floating Quote button for message text selection and forwards quoted text on click", async () => {
    const onQuoteText = vi.fn();
    await act(async () => {
      root.render(<Harness onQuoteText={onQuoteText} />);
    });

    const msgNode = host.querySelector('[data-testid="msg-text"]')!.firstChild!;
    const { removeAllRanges } = mockSelection({ node: msgNode, text: "Antigravity quota" });

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });

    const popover = document.querySelector("[data-selection-quote-popover]")!;
    expect(popover).not.toBeNull();
    expect(popover.getAttribute("data-placement")).toBe("above");

    const btn = document.querySelector<HTMLButtonElement>("[data-selection-quote-button]")!;
    await act(async () => {
      btn.click();
    });

    expect(onQuoteText).toHaveBeenCalledWith("Antigravity quota");
    expect(removeAllRanges).toHaveBeenCalled();
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();
  });

  it("flips below the selection near the top edge and hides on scroll or Escape", async () => {
    const onQuoteText = vi.fn();
    await act(async () => {
      root.render(<Harness onQuoteText={onQuoteText} />);
    });

    const msgNode = host.querySelector('[data-testid="msg-text"]')!.firstChild!;
    mockSelection({
      node: msgNode,
      text: "Hello",
      rect: { left: 100, top: 20, right: 160, bottom: 40, width: 60, height: 20 },
    });

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });

    expect(
      document.querySelector("[data-selection-quote-popover]")?.getAttribute("data-placement"),
    ).toBe("below");

    await act(async () => {
      host.querySelector('[data-testid="log"]')!.dispatchEvent(new Event("scroll"));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();

    // 松开 Escape 时选区仍在，按钮必须保持隐藏而不能重新弹出
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();

    // 之后用非 Escape 键调整选区时仍可正常重新同步显示
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight" }));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).not.toBeNull();
  });

  it("ignores selections outside message rows, inside inputs, or when disabled", async () => {
    const onQuoteText = vi.fn();
    await act(async () => {
      root.render(<Harness onQuoteText={onQuoteText} />);
    });

    const nonMessageNode = host.querySelector('[data-testid="non-message"]')!.firstChild!;
    mockSelection({ node: nonMessageNode, text: "Outside" });
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();

    const textareaNode = host.querySelector('[data-testid="inline-input"]')!;
    mockSelection({ node: textareaNode, text: "editable" });
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();

    await act(async () => {
      root.render(<Harness enabled={false} onQuoteText={onQuoteText} />);
    });
    const msgNode = host.querySelector('[data-testid="msg-text"]')!.firstChild!;
    mockSelection({ node: msgNode, text: "Hello" });
    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(document.querySelector("[data-selection-quote-popover]")).toBeNull();
  });
});
