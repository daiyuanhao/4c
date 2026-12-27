// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { fetchSettings, failed } = vi.hoisted(() => ({
  fetchSettings: vi.fn(),
  failed: () => Promise.resolve({ ok: false, error: { code: "unavailable", message: "" } }),
}));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  fetchSettings,
  fetchGroup: failed,
  fetchActors: failed,
  fetchLedgerTail: failed,
  fetchLedgerStatuses: failed,
  fetchContext: failed,
  fetchPresentation: failed,
}));

import { useGroupStore } from "./useGroupStore";

const settings = (name: string) => ({ ok: true, result: { settings: { name } } });

beforeEach(() => {
  vi.useFakeTimers();
  fetchSettings.mockReset();
  useGroupStore.setState({ selectedGroupId: "g-settings", groupSettings: null });
});
afterEach(() => vi.useRealTimers());

it("opening a Group reads its settings once, and a later read is never answered by an earlier one", async () => {
  const answers: Array<(value: unknown) => void> = [];
  fetchSettings.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  const { refreshSettings, loadGroup } = useGroupStore.getState();

  void refreshSettings("g-settings");
  void loadGroup("g-settings");
  expect(fetchSettings).toHaveBeenCalledTimes(1);
  answers[0](settings("opened"));
  await vi.advanceTimersByTimeAsync(0);
  expect(useGroupStore.getState().groupSettings).toEqual({ name: "opened" });

  // After saving, the settings are always asked for again.
  void refreshSettings("g-settings");
  void refreshSettings("g-settings");
  expect(fetchSettings).toHaveBeenCalledTimes(3);
  answers[2](settings("saved"));
  answers[1](settings("before saving"));
  await vi.advanceTimersByTimeAsync(0);
  expect(useGroupStore.getState().groupSettings).toEqual({ name: "saved" });
});
