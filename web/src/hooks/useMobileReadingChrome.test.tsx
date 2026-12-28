// @vitest-environment happy-dom
import { act, useRef, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useMobileReadingChrome } from "./useMobileReadingChrome";

function Harness({
  enabled = true,
  onReachLatest,
  onAction,
  composerDraft = "",
}: {
  enabled?: boolean;
  onReachLatest?: () => void;
  onAction?: () => void;
  composerDraft?: string;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const reading = useMobileReadingChrome(enabled, "group", scroll, undefined, onReachLatest);
  return (
    <section
      data-hidden={reading.hidden}
      onTouchStartCapture={reading.onTouchStartCapture}
      onTouchMoveCapture={reading.onTouchMoveCapture}
      onTouchEndCapture={reading.onTouchEndCapture}
      onTouchCancelCapture={reading.onTouchCancelCapture}
      onCompositionStartCapture={reading.onCompositionStartCapture}
      onCompositionEndCapture={reading.onCompositionEndCapture}
      onScrollCapture={reading.onScrollCapture}
      onClickCapture={reading.onClickCapture}
      onFocusCapture={reading.onFocusCapture}
    >
      <div ref={scroll} role="log">
        <div>
          message <a href="#fixture">link</a> <button onClick={onAction}>action</button>
        </div>
        <div data-pending-reply>
          <label htmlFor="reply-option">choice</label>
          <input id="reply-option" type="radio" />
          <textarea aria-label="answer" />
        </div>
      </div>
      <div data-message-filters>
        <button>filter</button>
      </div>
      <footer>
        <div data-composer-input>
          <textarea defaultValue={composerDraft} aria-label="composer" />
        </div>
      </footer>
    </section>
  );
}

function touch(element: Element, type: string, y: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, type === "touchend" ? "changedTouches" : "touches", {
    value: [{ clientY: y }],
  });
  element.dispatchEvent(event);
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function mountReadingChrome(props: ComponentProps<typeof Harness> = {}, initialTop = 300) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Harness {...props} />));
  const section = host.querySelector("section")!;
  const log = host.querySelector<HTMLDivElement>('[role="log"]')!;
  const message = log.firstElementChild!;
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  log.scrollTop = initialTop;
  const scrollTo = (top: number) => {
    log.scrollTop = top;
    log.dispatchEvent(new Event("scroll"));
  };
  const swipeTo = (top: number, fromY = 500, toY = 460) => {
    touch(message, "touchstart", fromY);
    touch(message, "touchmove", toY);
    scrollTo(top);
    touch(message, "touchend", toY);
  };
  return { section, message, scrollTo, swipeTo };
}

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("lets a touch scroll leave a previously focused filter and hides the chrome", async () => {
  const { section, swipeTo } = await mountReadingChrome();
  const filter = host.querySelector<HTMLButtonElement>("[data-message-filters] button")!;
  await act(async () => filter.focus());
  expect(document.activeElement).toBe(filter);
  await act(async () => swipeTo(330));
  expect(section.getAttribute("data-hidden")).toBe("true");
  expect(document.activeElement).not.toBe(filter);
});

it("does not blur the composer while an input method is composing", async () => {
  const { section, swipeTo } = await mountReadingChrome({ composerDraft: "draft" });
  const editor = host.querySelector<HTMLTextAreaElement>("footer textarea")!;
  await act(async () => {
    editor.focus();
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    swipeTo(330);
  });
  expect(document.activeElement).toBe(editor);
  expect(section.getAttribute("data-hidden")).toBe("false");
  await act(async () => {
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    swipeTo(360);
  });
  expect(document.activeElement).not.toBe(editor);
  expect(editor.value).toBe("draft");
});

it("signals reaching the latest message without interrupting composition", async () => {
  const latest = vi.fn();
  const { section, swipeTo } = await mountReadingChrome({ onReachLatest: latest });
  const editor = host.querySelector<HTMLTextAreaElement>("footer textarea")!;
  await act(async () => swipeTo(330));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => {
    editor.focus();
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    swipeTo(1598);
  });
  expect(latest).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(editor);
  expect(section.getAttribute("data-hidden")).toBe("false");
});

it("responds to touch scrolling without reacting to programmatic scrolls", async () => {
  vi.useFakeTimers();
  const { section, message, scrollTo, swipeTo } = await mountReadingChrome({}, 0);

  await act(async () => scrollTo(300));
  expect(section.getAttribute("data-hidden")).toBe("false");
  await act(async () => swipeTo(330));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => vi.advanceTimersByTime(1000));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => swipeTo(315, 460, 490));
  expect(section.getAttribute("data-hidden")).toBe("false");
  await act(async () => swipeTo(350));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => {
    touch(message, "touchstart", 400);
    touch(message, "touchend", 400);
  });
  expect(section.getAttribute("data-hidden")).toBe("false");
  await act(async () => swipeTo(390));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => root.render(<Harness enabled={false} />));
  expect(section.getAttribute("data-hidden")).toBe("false");
});

it("keeps inline reply controls usable while the mobile chrome is hidden", async () => {
  const { section, swipeTo } = await mountReadingChrome();
  const label = host.querySelector("label")!;
  const editor = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => swipeTo(330));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => {
    touch(label, "touchstart", 400);
    touch(label, "touchend", 400);
  });
  // The target must not move before its click is delivered.
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => label.click());
  expect(host.querySelector<HTMLInputElement>('input[type="radio"]')!.checked).toBe(true);
  expect(section.getAttribute("data-hidden")).toBe("false");

  await act(async () => swipeTo(370));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => editor.focus());
  expect(section.getAttribute("data-hidden")).toBe("false");
  await act(async () => swipeTo(410));
  expect(section.getAttribute("data-hidden")).toBe("false");
});

it("delivers a message action before restoring the controls", async () => {
  const action = vi.fn();
  const { section, scrollTo, swipeTo } = await mountReadingChrome({ onAction: action });
  const button = host.querySelector<HTMLButtonElement>("button")!;
  await act(async () => swipeTo(330));
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => touch(button, "touchstart", 400));
  // A new message or another programmatic update can take the list to the
  // end before the pending tap is delivered.
  await act(async () => {
    scrollTo(1598);
    touch(button, "touchend", 400);
  });
  expect(section.getAttribute("data-hidden")).toBe("true");
  await act(async () => button.click());
  expect(action).toHaveBeenCalledOnce();
  expect(section.getAttribute("data-hidden")).toBe("false");
});
