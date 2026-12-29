// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChetOpenedSession } from "../../services/api/chetSessions";
import { ChetOpenedSessionCard, type ChetOpenedSessions } from "./ChetOpenedSessionCard";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const RUNNING: ChetOpenedSession = {
  id: "s1",
  title: "周报",
  state: "running",
  created_at: "2026-12-29T00:00:00Z",
  ended_at: null,
  stop_requested: false,
  excerpt: "",
  truncated: false,
  error: "",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (session: ChetOpenedSession, opened: Partial<ChetOpenedSessions> = {}) =>
  act(() =>
    root.render(
      <ChetOpenedSessionCard
        session={session}
        opened={{ items: [session], canOpen: () => true, onOpen: vi.fn(), ...opened }}
      />,
    ),
  );
const button = (key: string) =>
  [...host.querySelectorAll("button")].find((item) => item.textContent === key);

describe("ChetOpenedSessionCard", () => {
  it("stops a running session and says so when that fails", async () => {
    const onStop = vi.fn().mockResolvedValue(false);
    show(RUNNING, { onStop });
    await act(async () => button("chetSessions.stop")?.click());
    expect(onStop).toHaveBeenCalledWith("s1");
    expect(host.querySelector("[role=alert]")?.textContent).toBe("chetSessions.stopFailed");
    show({ ...RUNNING, stop_requested: true }, { onStop });
    expect(button("chetSessions.stop")?.disabled).toBe(true);
  });

  it("explains a session that never opened, and offers no way into it", () => {
    show(
      { ...RUNNING, state: "failed", error: "chet_session_limit", ended_at: RUNNING.created_at },
      { onStop: vi.fn() },
    );
    expect(host.textContent).toContain("chetSessions.openedError.limit");
    expect(host.querySelector("button")).toBeNull();
  });
});
