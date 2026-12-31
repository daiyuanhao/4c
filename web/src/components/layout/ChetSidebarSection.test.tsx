// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { FurtherChet } from "../../services/api/chets";
import { DEFAULT_CHET_CONTROL_KEY, useChetsStore } from "../../stores/useChetsStore";
import { useUnattendedStore } from "../../stores/useUnattendedStore";
import type { CodexVoiceShellState } from "../../features/codexVoice/useCodexVoiceShell";
import { voiceController } from "../../features/codexVoice/voiceControllerTestSupport";
import { chetConversationStub } from "../../features/chet/chetTestSupport";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { deleteChet } = vi.hoisted(() => ({ deleteChet: vi.fn() }));
vi.mock("../../services/api/chets", async (original) => ({
  ...(await original<typeof import("../../services/api/chets")>()),
  deleteChet,
}));

import { ChetSidebarSection } from "./ChetSidebarSection";
import { chooseChetCoat } from "../../features/chet/chetCoat";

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
  deleteChet.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useChetsStore.setState({
    chets: [ops],
    loaded: true,
    active: false,
    summaries: {},
    controls: {},
  });
  useUnattendedStore.setState({
    unattended: { enabled: false, since: null },
    saving: false,
    error: "",
    refresh: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function makeVoice(overrides: Partial<CodexVoiceShellState> = {}): CodexVoiceShellState {
  return {
    controller: voiceController(),
    chet: chetConversationStub({ lifecycle: "running" }),
    canManageChets: true,
    furtherChets: [ops],
    chetPanelOpen: false,
    detailsOpen: false,
    openFurtherId: null,
    openChet: vi.fn(),
    openDetails: vi.fn(),
    closeDetails: vi.fn(),
    callPanelOpen: false,
    openCallPanel: vi.fn(),
    closeCallPanel: vi.fn(),
    ...overrides,
  } as unknown as CodexVoiceShellState;
}

describe("ChetSidebarSection", () => {
  it("renders default and added Chets with status states, create button, and row menu actions", async () => {
    const onSelect = vi.fn();
    const editOps = vi.fn();
    const startOps = vi.fn();
    useUnattendedStore.setState({ unattended: { enabled: true, since: null } });
    useChetsStore.setState({
      summaries: { ops: { working: false, attention: false, unread: true, dim: "stopped" } },
      controls: {
        ops: {
          lifecycle: "stopped",
          busy: false,
          starting: false,
          stopping: false,
          restarting: false,
          callEngaged: false,
          hasSession: false,
          start: startOps,
          stop: vi.fn(),
          restart: vi.fn(),
          edit: editOps,
        },
      },
    });

    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({ chetPanelOpen: true, openFurtherId: "ops" })}
          isCollapsed={false}
          isDark={false}
          onSelectChet={onSelect}
        />,
      ),
    );

    expect(host.querySelector("[data-sidebar-chet-create]")).not.toBeNull();
    const defaultRow = host.querySelector('[data-sidebar-chet-id="default"]')!;
    expect(defaultRow.textContent).toContain("Chet");
    expect(defaultRow.textContent).toContain("modals:chet.unattendedOn");

    const opsRow = host.querySelector('[data-sidebar-chet-id="ops"]')!;
    expect(opsRow.querySelector('[aria-current="page"]')).not.toBeNull();
    expect(opsRow.textContent).toContain("actors:stopped");
    expect(opsRow.querySelector("[data-chet-unread]")).not.toBeNull();

    // Clicking a row switches to that Chet.
    await act(async () => defaultRow.querySelector("button")!.click());
    expect(onSelect).toHaveBeenCalledWith(null);

    // Open Ops row menu and trigger launch and edit actions.
    const menuTrigger = opsRow.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => menuTrigger.click());
    const menuItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(menuItems.map((b) => b.textContent)).toContain("actors:launch");
    expect(menuItems.map((b) => b.textContent)).toContain("modals:chet.edit.menu");
    await act(async () => menuItems.find((b) => b.textContent === "actors:launch")!.click());
    expect(startOps).toHaveBeenCalledOnce();

    await act(async () => menuTrigger.click());
    const editBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((b) => b.textContent === "modals:chet.edit.menu")!;
    await act(async () => editBtn.click());
    expect(editOps).toHaveBeenCalledOnce();
  });

  it("confirms a specific added Chet in the app, keeps it on failure, and only deletes it once", async () => {
    const other = { ...ops, id: "other", name: "Other" };
    const voice = makeVoice({ chetPanelOpen: true, openFurtherId: other.id });
    useChetsStore.setState({ chets: [ops, other] });
    function List() {
      const furtherChets = useChetsStore((state) => state.chets);
      return (
        <ChetSidebarSection
          voice={{ ...voice, furtherChets }}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />
      );
    }
    await act(async () => root.render(<List />));
    const row = (id: string) => host.querySelector(`[data-sidebar-chet-id="${id}"]`);
    expect(row("default")!.querySelector('[aria-haspopup="menu"]')).toBeNull();
    const pressDelete = async () => {
      await act(async () =>
        row("ops")!.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click(),
      );
      const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (b) => b.textContent === "common:delete",
      )!;
      await act(async () => item.click());
    };
    const confirm = () => document.querySelector<HTMLButtonElement>("[data-chet-delete-confirm]")!;
    await pressDelete();
    expect(document.querySelector("[data-chet-delete-dialog]")?.textContent).toContain(ops.folder);
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-chet-delete-cancel]")!.click(),
    );
    expect(deleteChet).not.toHaveBeenCalled();
    await pressDelete();
    deleteChet.mockResolvedValueOnce({ ok: false, error: { code: "chet_remove_failed" } });
    await act(async () => confirm().click());
    expect(document.querySelector("[data-chet-delete-dialog] [role=alert]")).not.toBeNull();
    expect(row("ops")).not.toBeNull();
    let finish!: () => void;
    deleteChet.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ ok: true, result: { id: "ops", folder: ops.folder } });
      }),
    );
    await act(async () => {
      confirm().click();
      confirm().click();
    });
    expect(confirm().disabled).toBe(true);
    expect(deleteChet.mock.calls).toEqual([["ops"], ["ops"]]);
    await act(async () => finish());
    expect(row("ops")).toBeNull();
    expect(row("other")?.querySelector('[aria-current="page"]')).not.toBeNull();
    expect(voice.closeDetails).not.toHaveBeenCalled();
  });

  it("hides create button and extra Chets when user cannot manage multiple Chets", async () => {
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({ canManageChets: false, furtherChets: [] })}
          isCollapsed={false}
          isDark={false}
          onSelectChet={vi.fn()}
        />,
      ),
    );

    expect(host.querySelector("[data-sidebar-chet-create]")).toBeNull();
    expect(host.querySelectorAll("[data-sidebar-chet-row]")).toHaveLength(1);
    expect(host.querySelector('[data-sidebar-chet-id="default"]')).not.toBeNull();
  });

  it("distinguishes default Chet avatar from added Chet initials with working and stopped states when collapsed", async () => {
    const weekly: FurtherChet = {
      id: "weekly",
      name: "周报整理",
      folder: "/home/chets/weekly",
      runtime: "codex",
      created_at: "2026-01-02T00:00:00Z",
    };
    useChetsStore.setState({
      chets: [ops, weekly],
      summaries: {
        ops: { working: true, attention: false, unread: true, dim: null },
        weekly: { working: false, attention: false, unread: false, dim: "stopped" },
      },
      controls: {
        [DEFAULT_CHET_CONTROL_KEY]: {
          lifecycle: "running",
          busy: false,
          starting: false,
          stopping: false,
          restarting: false,
          callEngaged: false,
          hasSession: true,
          start: vi.fn(),
          stop: vi.fn(),
          restart: vi.fn(),
          edit: vi.fn(),
        },
      },
    });
    const onSelect = vi.fn();
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({
            furtherChets: [ops, weekly],
            chetPanelOpen: true,
            openFurtherId: null,
          })}
          isCollapsed
          isDark
          onSelectChet={onSelect}
        />,
      ),
    );

    const collapsedRows = host.querySelectorAll<HTMLButtonElement>(
      '[data-sidebar-chet-row="collapsed"]',
    );
    expect(collapsedRows).toHaveLength(3);
    // Default Chet keeps its Bloub portrait and active indicator.
    expect(collapsedRows[0].getAttribute("aria-current")).toBe("page");
    expect(collapsedRows[0].querySelector("[data-chet-head]")).not.toBeNull();
    expect(collapsedRows[0].querySelector("[data-sidebar-chet-initial]")).toBeNull();
    // Working added Chet renders its uppercase initial plus working pulse and unread dot.
    expect(collapsedRows[1].querySelector("[data-sidebar-chet-initial]")?.textContent).toBe("O");
    expect(collapsedRows[1].querySelector("[data-chet-working]")).not.toBeNull();
    expect(collapsedRows[1].querySelector("[data-chet-unread]")).not.toBeNull();
    // Stopped added Chet renders its CJK initial in dimmed style.
    const weeklyInitial = collapsedRows[2].querySelector("[data-sidebar-chet-initial]");
    expect(weeklyInitial?.textContent).toBe("周");
    expect(weeklyInitial?.className).toContain("opacity-[0.45]");
    expect(collapsedRows[2].querySelector("[data-chet-working]")).toBeNull();

    await act(async () => collapsedRows[1].click());
    expect(onSelect).toHaveBeenCalledWith("ops");
  });

  it("does not mark a running Chet as needing attention after settings automatically rolled back", async () => {
    const voice = makeVoice();
    voice.controller.analyst = {
      generation: "g-restored",
      phase: "ready",
      tui_ready: false,
      structured: true,
      last_result: "",
      warning: "analyst_configuration_rollback",
    } as never;
    await act(async () =>
      root.render(
        <ChetSidebarSection voice={voice} isCollapsed={false} isDark onSelectChet={vi.fn()} />,
      ),
    );
    const row = host.querySelector('[data-sidebar-chet-id="default"]')!;
    expect(row.textContent).not.toContain("layout:codexVoiceAttention");
    expect(row.querySelector("[data-chet-head]")).not.toBeNull();
  });

  it("still marks a stopped Chet as needing attention when restoration failed with a start problem", async () => {
    const voice = makeVoice();
    voice.chet = {
      ...voice.chet,
      lifecycle: "stopped",
      status: {
        generation: null,
        preparing: [],
        queued: [],
        working: [],
        history_write_failed: false,
        start_problem: { code: "start_failed" },
        owner_busy: false,
        manually_stopped: false,
        restart_required: false,
      },
    };
    await act(async () =>
      root.render(
        <ChetSidebarSection voice={voice} isCollapsed={false} isDark onSelectChet={vi.fn()} />,
      ),
    );
    const row = host.querySelector('[data-sidebar-chet-id="default"]')!;
    expect(row.textContent).toContain("layout:codexVoiceAttention");
    expect(row.querySelector("[data-chet-head]")).toBeNull();
  });

  it("keeps the named Chet coat separate and uses textured portraits without per-row canvases", async () => {
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice()}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    const face = (id: string) =>
      host.querySelector(`[data-sidebar-chet-id="${id}"] [data-chet-coat]`);
    const first = face("default");
    expect(first?.querySelector("image")?.getAttribute("href")).toContain("bloub-coats");
    expect(first?.querySelector("path")?.getAttribute("fill")).toBe("#000");
    expect(host.querySelector("canvas")).toBeNull();
    try {
      await act(async () => chooseChetCoat("ops", "amber"));
      expect(face("ops")?.getAttribute("data-chet-coat")).toBe("amber");
      expect(face("ops")?.querySelector("path")?.getAttribute("fill")).toBe("#fff");
      expect(first?.getAttribute("data-chet-coat")).toBe("ink");
    } finally {
      await act(async () => chooseChetCoat("ops", "ink"));
    }
  });

  it("shows working state via animated ChetHead without rendering a second status text line", async () => {
    useChetsStore.setState({
      summaries: { ops: { working: true, attention: false, unread: false, dim: null } },
    });
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice()}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    const opsRow = host.querySelector('[data-sidebar-chet-id="ops"]')!;
    const head = opsRow.querySelector("[data-chet-head]");
    expect(head?.getAttribute("data-chet-head")).toBe("working");
    expect(head?.querySelector('[data-frame="blink"]')).not.toBeNull();
    expect(head?.querySelector('[data-frame="wink"]')).not.toBeNull();
    expect(opsRow.querySelector("[data-chet-status-line]")).toBeNull();
    expect(opsRow.querySelector("button")?.getAttribute("title")).toContain(
      "modals:chet.state.working",
    );
  });

  it("offers New session in the sidebar Chet menu and confirms it in-app without window.confirm", async () => {
    const newSession = vi.fn();
    const confirm = vi.fn(() => false);
    const originalConfirm = window.confirm;
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    useChetsStore.setState({
      controls: {
        __default__: {
          lifecycle: "running",
          busy: false,
          starting: false,
          stopping: false,
          restarting: false,
          callEngaged: false,
          analystWorking: false,
          restartRequired: false,
          hasSession: true,
          hasAnalyst: true,
          start: vi.fn(),
          stop: vi.fn(),
          restart: vi.fn(),
          newSession,
          edit: vi.fn(),
        },
      },
    });
    try {
      await act(async () =>
        root.render(
          <ChetSidebarSection
            voice={makeVoice()}
            isCollapsed={false}
            isDark
            onSelectChet={vi.fn()}
          />,
        ),
      );
      const row = host.querySelector('[data-sidebar-chet-id="default"]')!;
      const trigger = row.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
      expect(trigger).not.toBeNull();
      await act(async () => trigger!.click());

      const menuItem = [
        ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((button) => button.textContent?.includes("actors:newSession"));
      expect(menuItem).toBeDefined();
      await act(async () => menuItem!.click());

      expect(confirm).not.toHaveBeenCalled();
      expect(newSession).not.toHaveBeenCalled();
      const dialog = document.body.querySelector<HTMLElement>("[data-chet-new-session-confirm]");
      expect(dialog?.textContent).toContain("modals:codexVoiceNewAnalystConfirm");

      const confirmButton = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "actors:newSession",
      );
      expect(confirmButton).toBeDefined();
      await act(async () => confirmButton!.click());

      expect(newSession).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector("[data-chet-new-session-confirm]")).toBeNull();
    } finally {
      Object.defineProperty(window, "confirm", { configurable: true, value: originalConfirm });
    }
  });

  it("opens a new Chet session tab directly without confirmation when multi-session is supported", async () => {
    const createSessionTab = vi.fn();
    const onSelectChet = vi.fn();
    useChetsStore.setState({
      controls: {
        __default__: {
          lifecycle: "running",
          busy: false,
          starting: false,
          stopping: false,
          restarting: false,
          callEngaged: false,
          hasSession: true,
          hasAnalyst: true,
          start: vi.fn(),
          stop: vi.fn(),
          restart: vi.fn(),
          newSession: vi.fn(),
          createSessionTab,
          edit: vi.fn(),
        },
      },
    });
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice()}
          isCollapsed={false}
          isDark
          onSelectChet={onSelectChet}
        />,
      ),
    );
    const row = host.querySelector('[data-sidebar-chet-id="default"]')!;
    await act(async () =>
      row.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click(),
    );
    const menuItem = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("actors:newSession"))!;
    await act(async () => menuItem.click());

    expect(onSelectChet).toHaveBeenCalledWith(null);
    expect(createSessionTab).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[data-chet-new-session-confirm]")).toBeNull();
  });

  it("moves the single idle voice button to the footer until its slot is visible again", async () => {
    let notify!: (ratio: number) => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { intersectionRatio: number }[]) => void) {
          notify = (ratio) => callback([{ intersectionRatio: ratio }]);
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const openCallPanel = vi.fn();
    const footer = document.createElement("div");
    host.after(footer);
    const render = (isCollapsed: boolean) =>
      act(async () =>
        root.render(
          <ChetSidebarSection
            voice={makeVoice({ openCallPanel })}
            voiceFooter={{ current: footer }}
            isCollapsed={isCollapsed}
            isDark={false}
            onSelectChet={vi.fn()}
          />,
        ),
      );
    const button = "[data-sidebar-chet-voice]";
    try {
      await render(false);
      host.querySelector<HTMLButtonElement>(button)!.focus();
      await act(async () => notify(0.4));
      expect(document.activeElement).toBe(footer.querySelector(button));
      expect(host.querySelector(button)).toBeNull();
      expect(footer.querySelectorAll(button)).toHaveLength(1);
      await act(async () => footer.querySelector<HTMLButtonElement>(button)!.click());
      expect(openCallPanel).toHaveBeenCalledOnce();
      await act(async () => notify(1));
      expect(footer.querySelector(button)).toBeNull();
      expect(host.querySelectorAll(button)).toHaveLength(1);
      expect(document.activeElement).toBe(host.querySelector(button));
      const other = host.querySelector<HTMLButtonElement>("[data-sidebar-chet-create]")!;
      other.focus();
      await act(async () => notify(0));
      expect(document.activeElement).toBe(other);
      await render(true);
      expect(footer.querySelector(button)).toBeNull();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      footer.remove();
    }
  });

  it("shows the idle voice entry on the default Chet row and hides it while a call is active or failed", async () => {
    const openCallPanel = vi.fn();
    const closeCallPanel = vi.fn();
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({ openCallPanel, closeCallPanel })}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    const defaultRow = host.querySelector('[data-sidebar-chet-id="default"]')!;
    const opsRow = host.querySelector('[data-sidebar-chet-id="ops"]')!;
    const voiceBtn = defaultRow.querySelector<HTMLButtonElement>("[data-sidebar-chet-voice]")!;
    expect(voiceBtn).not.toBeNull();
    expect(opsRow.querySelector("[data-sidebar-chet-voice]")).toBeNull();

    await act(async () => voiceBtn.click());
    expect(openCallPanel).toHaveBeenCalledOnce();

    // When the panel is already open, clicking toggles it closed.
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({ callPanelOpen: true, openCallPanel, closeCallPanel })}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-sidebar-chet-voice]")!.click(),
    );
    expect(closeCallPanel).toHaveBeenCalledOnce();

    // Active or failed calls surface the bottom VoiceDockZone card instead of duplicating the idle button.
    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({
            controller: voiceController({ isEngaged: true, phase: "listening" }),
          })}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    expect(host.querySelector("[data-sidebar-chet-voice]")).toBeNull();

    await act(async () =>
      root.render(
        <ChetSidebarSection
          voice={makeVoice({
            controller: voiceController({ phase: "failed", error: "Microphone blocked" }),
          })}
          isCollapsed={false}
          isDark
          onSelectChet={vi.fn()}
        />,
      ),
    );
    expect(host.querySelector("[data-sidebar-chet-voice]")).toBeNull();
  });
});
