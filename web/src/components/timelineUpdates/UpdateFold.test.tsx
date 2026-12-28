// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { UpdateFoldHeader } from "./UpdateFold";
import { recentSenders } from "../../utils/timelineUpdates";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options: { count: number }) => String(options.count) + " updates",
  }),
}));

it("shows the latest count and preview at the original deadline despite new arrivals", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (count: number, preview: string) =>
    act(() =>
      root.render(
        <UpdateFoldHeader
          count={count}
          preview={preview}
          senders={["Build"]}
          foldKey="fold:first"
          open={false}
          onToggle={vi.fn()}
        />,
      ),
    );
  try {
    render(2, "two");
    act(() => vi.advanceTimersByTime(500));
    render(3, "three");
    act(() => vi.advanceTimersByTime(900));
    render(4, "four");
    expect(host.textContent).toContain("2 updates");
    expect(host.textContent).toContain("two");
    act(() => vi.advanceTimersByTime(100));
    expect(host.textContent).toContain("4 updates");
    expect(host.textContent).toContain("four");
    expect(host.textContent).not.toContain("three");
    act(() => vi.advanceTimersByTime(1600));
    render(5, "five");
    expect(host.textContent).toContain("5 updates");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows only the most recent three distinct senders in stack order", () => {
  expect(recentSenders(["A", "B", "C", "D", "C"], (sender) => sender)).toEqual(["B", "D", "C"]);
});
