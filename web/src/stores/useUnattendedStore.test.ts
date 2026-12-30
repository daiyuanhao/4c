import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { fetchChetUnattended, updateChetUnattended } from "../services/api/chet";
import { useUnattendedStore } from "./useUnattendedStore";

vi.mock("../services/api/chet", () => ({
  fetchChetUnattended: vi.fn(),
  updateChetUnattended: vi.fn(),
}));

describe("useUnattendedStore", () => {
  beforeEach(() => {
    useUnattendedStore.setState({ unattended: null, saving: false, error: "" });
    vi.mocked(fetchChetUnattended).mockReset();
    vi.mocked(updateChetUnattended).mockReset();
  });

  it("refreshes after a link changes during a save and rejects an empty target", async () => {
    const store = useUnattendedStore.getState();
    await store.setEnabled(true, []);
    expect(updateChetUnattended).not.toHaveBeenCalled();
    let finish!: (response: Awaited<ReturnType<typeof updateChetUnattended>>) => void;
    vi.mocked(updateChetUnattended).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    vi.mocked(fetchChetUnattended).mockResolvedValueOnce({
      ok: true,
      result: { enabled: false, since: null, group_since: {} },
    });
    const write = store.setEnabled(true, ["alpha"]);
    expect(updateChetUnattended).toHaveBeenCalledWith(true, ["alpha"]);
    await store.refresh();
    expect(fetchChetUnattended).not.toHaveBeenCalled();
    finish({
      ok: true,
      result: { enabled: true, since: "start", group_since: { alpha: "start" } },
    });
    await write;
    expect(fetchChetUnattended).toHaveBeenCalledOnce();
    expect(useUnattendedStore.getState().unattended?.enabled).toBe(false);
  });

  it("shows what the host stored, and keeps the old state with the error when a change fails", async () => {
    vi.mocked(updateChetUnattended).mockResolvedValueOnce({
      ok: true,
      result: { enabled: true, since: "2026-11-22T14:00:00Z" },
    });
    await useUnattendedStore.getState().setEnabled(true);
    expect(updateChetUnattended).toHaveBeenCalledWith(true);
    expect(useUnattendedStore.getState()).toMatchObject({
      unattended: { enabled: true },
      saving: false,
      error: "",
    });
    vi.mocked(updateChetUnattended).mockResolvedValueOnce({
      ok: false,
      error: { code: "permission_denied", message: "denied" },
    });
    await useUnattendedStore.getState().setEnabled(false);
    expect(useUnattendedStore.getState()).toMatchObject({
      unattended: { enabled: true },
      saving: false,
      error: "denied",
    });
  });

  it("ignores a read that started before a change or returns while one is in flight", async () => {
    let answerRead: (value: Awaited<ReturnType<typeof fetchChetUnattended>>) => void = () => {};
    vi.mocked(fetchChetUnattended).mockImplementationOnce(
      () => new Promise((resolve) => (answerRead = resolve)),
    );
    const read = useUnattendedStore.getState().refresh();
    vi.mocked(updateChetUnattended).mockResolvedValueOnce({
      ok: true,
      result: { enabled: true, since: "2026-11-22T14:00:00Z" },
    });
    await useUnattendedStore.getState().setEnabled(true);
    answerRead({ ok: true, result: { enabled: false, since: null } });
    await read;
    expect(useUnattendedStore.getState().unattended?.enabled).toBe(true);
    // A read after the change is applied as usual.
    vi.mocked(fetchChetUnattended).mockResolvedValueOnce({
      ok: true,
      result: { enabled: false, since: null },
    });
    await useUnattendedStore.getState().refresh();
    expect(useUnattendedStore.getState().unattended?.enabled).toBe(false);
  });
});
