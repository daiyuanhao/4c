// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { WebUpdateNotice } from "./WebUpdateNotice";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("reloads only when asked, and can be put off or turned off", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const reload = vi.fn();
  const dismiss = vi.fn();
  const turnOff = vi.fn();
  const host = document.createElement("div");
  const previous = document.createElement("button");
  Object.defineProperty(previous, "getClientRects", { value: () => [new DOMRect(0, 0, 10, 10)] });
  document.body.append(previous, host);
  const root = createRoot(host);
  const press = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
    button.focus();
    await act(async () => {
      button.click();
      await vi.runAllTimersAsync();
    });
  };
  try {
    await act(async () =>
      root.render(<WebUpdateNotice onDismiss={dismiss} onTurnOff={turnOff} onReload={reload} />),
    );
    // The warning about unsaved work is on the card itself, next to the button that reloads.
    expect(host.querySelector('[role="status"]')?.textContent).toContain("webUpdateDetail");
    expect(reload).not.toHaveBeenCalled();
    await press("webUpdateReload");
    expect(reload).toHaveBeenCalledOnce();
    await press("updateNoticesTurnOff");
    expect(turnOff).toHaveBeenCalledOnce();
    previous.focus();
    await press("webUpdateLater");
    expect(dismiss).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(previous);
  } finally {
    await act(async () => root.unmount());
    previous.remove();
    host.remove();
    vi.useRealTimers();
  }
});
