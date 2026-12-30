// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { FurtherChet } from "../../services/api/chets";

const api = vi.hoisted(() => ({
  fetchChets: vi.fn(),
  createChet: vi.fn(),
  renameChet: vi.fn(),
  deleteChet: vi.fn(),
}));
vi.mock("../../services/api/chets", async (original) => ({
  ...(await original<typeof import("../../services/api/chets")>()),
  ...api,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { chetRoute } from "../../services/api/chets";
import { useGroupStore } from "../../stores";
import { syncRuntimeCatalog } from "../../utils/runtimeCapabilities";
import { useChetsStore } from "../../stores/useChetsStore";
import { ChetCreateDialog } from "./ChetCreateDialog";
import { ChetDeleteDialog } from "./ChetDeleteDialog";
import { ChetEditDialog } from "./ChetEditDialog";
import { ChetScopeContext } from "./chetScope";
import { chetSettingsFormStub } from "./chetTestSupport";
import { voiceController } from "../codexVoice/voiceControllerTestSupport";
import { loadChetDraft, loadChetPending, chetStorageKeys, saveChetDraft } from "./chetDraft";
import { saveChetPending } from "./chetDraft";

const ops: FurtherChet = {
  id: "ops",
  name: "Ops",
  folder: "/home/chets/ops",
  runtime: "codex",
  created_at: "2026-01-01T00:00:00Z",
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
  useGroupStore.setState({ runtimeDetectionStatus: "ready", runtimes: [] });
  useChetsStore.setState({ chets: [ops], summaries: {} });
  Object.values(api).forEach((mock) => mock.mockReset());
  api.fetchChets.mockResolvedValue({ ok: true, result: { chets: [ops] } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useGroupStore.setState(useGroupStore.getInitialState(), true);
  vi.restoreAllMocks();
});

it("reaches the first Chet on its own routes and another through its ID", () => {
  expect(chetRoute("/chet/status")).toBe("/api/v1/chet/status");
  expect(chetRoute("/chet/status", "ops")).toBe("/api/v1/chets/ops/chet/status");
});

it("keeps each Chet's draft and unsettled sends apart", () => {
  const own = chetStorageKeys("ops");
  saveChetDraft("first");
  saveChetDraft("second", own);
  saveChetPending(
    { id: "a", request: { text: "x", context: null }, state: "unknown", createdAt: "1" },
    own,
  );
  expect(loadChetDraft()).toBe("first");
  expect(loadChetDraft(own)).toBe("second");
  expect(loadChetPending()).toEqual([]);
  expect(loadChetPending(own).map((entry) => entry.id)).toEqual(["a"]);
});

const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("creates a Chet from a name and a Runtime, and keeps the form when the name is taken", async () => {
  const onCreated = vi.fn();
  await act(async () =>
    root.render(
      <ChetCreateDialog
        isDark={false}
        defaultRuntime="antigravity"
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    ),
  );
  expect(document.querySelectorAll("#chet-create-title")).toHaveLength(1);
  const input = document.querySelector<HTMLInputElement>("form input")!;
  const submit = () =>
    act(async () => document.querySelector<HTMLButtonElement>('[type="submit"]')!.click());
  await type(input, " Ops ");
  api.createChet.mockResolvedValueOnce({
    ok: false,
    error: { code: "chet_name_taken", message: "" },
  });
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("chet.manage.nameTaken");
  expect(onCreated).not.toHaveBeenCalled();
  api.createChet.mockResolvedValueOnce({ ok: true, result: { chet: ops } });
  await submit();
  expect(api.createChet).toHaveBeenLastCalledWith(
    "Ops",
    expect.objectContaining({ runtime: "antigravity", runtime_mode: "acp" }),
  );
  expect(onCreated).toHaveBeenCalledWith("ops");
});

it.each(["claude", "codex"])(
  "creates %s in structured mode even with a legacy catalog",
  async (runtime) => {
    syncRuntimeCatalog([
      { name: runtime, display_name: runtime, available: true, voice_mode: null },
    ]);
    try {
      await act(async () =>
        root.render(
          <ChetCreateDialog
            isDark={false}
            defaultRuntime={runtime}
            onClose={vi.fn()}
            onCreated={vi.fn()}
          />,
        ),
      );
      await type(document.querySelector<HTMLInputElement>("form input")!, "Ops");
      api.createChet.mockResolvedValueOnce({ ok: true, result: { chet: ops } });
      await act(async () => document.querySelector<HTMLButtonElement>('[type="submit"]')!.click());
      expect(api.createChet).toHaveBeenCalledWith(
        "Ops",
        expect.objectContaining({ runtime, runtime_mode: "structured" }),
      );
    } finally {
      syncRuntimeCatalog([]);
    }
  },
);

it("disables uninstalled runtimes in Chet creation and defaults to an installed runtime", async () => {
  const { useGroupStore } = await import("../../stores");
  const prevRuntimes = useGroupStore.getState().runtimes;
  const prevStatus = useGroupStore.getState().runtimeDetectionStatus;
  try {
    useGroupStore.setState({
      runtimeDetectionStatus: "ready",
      runtimes: [
        { name: "codex", available: false },
        { name: "antigravity", available: true, mode_availability: { default: true, acp: true } },
        { name: "copilot", available: false, mode_availability: { default: false, acp: false } },
      ] as never,
    });
    await act(async () =>
      root.render(
        <ChetCreateDialog
          isDark={false}
          defaultRuntime="codex"
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />,
      ),
    );
    const trigger = document.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    // 默认选中的 codex 未安装，自动落到已安装的 antigravity。
    expect(trigger.textContent).toContain("Antigravity");
    await act(async () => trigger.click());
    const copilot = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("Copilot"),
    );
    expect(copilot?.getAttribute("aria-disabled")).toBe("true");
  } finally {
    useGroupStore.setState({ runtimes: prevRuntimes, runtimeDetectionStatus: prevStatus });
  }
});

it("edits a named Chet without a destructive action in the settings form", async () => {
  await act(async () =>
    root.render(
      <ChetScopeContext.Provider value={ops}>
        <ChetEditDialog
          isOpen
          isDark={false}
          form={chetSettingsFormStub()}
          controller={voiceController()}
          status={null}
          onActiveChange={vi.fn()}
          onClose={vi.fn()}
        />
      </ChetScopeContext.Provider>,
    ),
  );
  const edit = document.querySelector<HTMLElement>("[data-chet-edit]")!;
  expect(edit.querySelector("input")?.value).toBe(ops.name);
  expect(edit.textContent).toContain(ops.folder);
  expect(edit.querySelector("[data-chet-delete]")).toBeNull();
  expect(edit.textContent).not.toContain("chet.manage.delete");
  expect(edit.textContent).not.toContain("common:delete");
  expect(edit.querySelector('[role="combobox"]')).not.toBeNull();
});

it("deletes only after the user agrees", async () => {
  const onClose = vi.fn(() => root.render(null));
  const open = () =>
    act(async () => root.render(<ChetDeleteDialog chet={ops} onClose={onClose} />));
  await open();
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(document.querySelector("[data-chet-delete-dialog]")).toBeNull();
  expect(api.deleteChet).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
  onClose.mockClear();
  await open();
  api.deleteChet.mockResolvedValue({ ok: false, error: { code: "chet_not_found" } });
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-chet-delete-confirm]")!.click(),
  );
  expect(api.deleteChet).toHaveBeenCalledWith("ops");
  expect(onClose).toHaveBeenCalledOnce();
  expect(useChetsStore.getState().chets).toEqual([]);
});

it("does not put a deleted Chet back when an earlier list request arrives late", async () => {
  let release!: () => void;
  api.fetchChets.mockReturnValueOnce(
    new Promise((resolve) => {
      release = () => resolve({ ok: true, result: { chets: [ops] } });
    }),
  );
  const pending = useChetsStore.getState().refresh();
  useChetsStore.getState().forget(ops.id);
  release();
  await pending;
  expect(useChetsStore.getState().chets).toEqual([]);
});
