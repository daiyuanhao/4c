// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useReleaseNotice } from "./useReleaseNotice";

const fetchUpdateStatus = vi.hoisted(() => vi.fn());
vi.mock("../services/api/update", () => ({
  fetchUpdateStatus,
  dismissReleaseNotice: vi.fn(),
  onAutomaticUpdateChange: () => () => {},
}));

function Harness({ status }: { status: string }) {
  useReleaseNotice(true, status, () => {});
  return null;
}

afterEach(() => vi.useRealTimers());

it("reads again on connecting only when the last read failed or is not recent", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (status: string) => act(async () => root.render(<Harness status={status} />));
  const ok = { ok: true, result: { status: {} } };
  try {
    fetchUpdateStatus.mockResolvedValue(ok);
    await show("connecting");
    await show("connected");
    expect(fetchUpdateStatus).toHaveBeenCalledTimes(1);

    // A restarted daemon may know of a new version.
    await act(async () => vi.advanceTimersByTime(10_000));
    fetchUpdateStatus.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK_ERROR" } });
    await show("disconnected");
    await show("connected");
    expect(fetchUpdateStatus).toHaveBeenCalledTimes(2);

    await show("disconnected");
    await show("connected");
    expect(fetchUpdateStatus).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
  }
});
