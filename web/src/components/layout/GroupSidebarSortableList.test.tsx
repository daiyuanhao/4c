// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { GroupMeta } from "../../types";
import { useVoiceTargetStore } from "../../stores/useVoiceTargetStore";
import { GroupSidebarSortableList } from "./GroupSidebarSortableList";

// The status bars load each Group's members; these tests do not cover them.
vi.mock("./GroupActorStatusBars", () => ({ GroupActorStatusBars: () => null }));

const groups = [
  { group_id: "g_alpha", title: "Alpha", running: true },
  { group_id: "g_beta", title: "Beta", running: false },
] as GroupMeta[];

describe("GroupSidebarSortableList mobile controls", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useVoiceTargetStore.getState().setLive(null);
    host.remove();
  });

  it("marks the current call's Group independently of which Group is selected", async () => {
    await act(async () => {
      useVoiceTargetStore
        .getState()
        .setLive({ kind: "member", group_id: "g_alpha", actor_id: "review" });
      root.render(
        <GroupSidebarSortableList
          groups={groups}
          section="working"
          selectedGroupId="g_beta"
          isDark
          isCollapsed={false}
          onReorderSection={vi.fn()}
          onSelectGroup={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });
    const rows = host.querySelectorAll("[data-sidebar-group-row]");
    expect(rows[0].querySelector("[data-voice-call-target]")).not.toBeNull();
    expect(rows[1].querySelector("[data-voice-call-target]")).toBeNull();
    await act(async () => useVoiceTargetStore.getState().setLive(null));
    expect(host.querySelector("[data-voice-call-target]")).toBeNull();
  });

  it("keeps every row's columns, and carries the connection count in the menu", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const render = (summary: { counts: Record<string, number | null>; expires_at: string }) =>
      act(async () =>
        root.render(
          <GroupSidebarSortableList
            groups={[...groups, { group_id: "g_gamma", title: "Gamma" } as GroupMeta]}
            section="working"
            selectedGroupId="g_beta"
            isDark
            isCollapsed={false}
            menuActionLabel="Archive"
            menuAriaLabel="Actions"
            onMenuAction={vi.fn()}
            connectionsLabel="Group connections"
            connectionSummary={summary}
            onOpenConnections={vi.fn()}
            onReorderSection={vi.fn()}
            onSelectGroup={vi.fn()}
            onClose={vi.fn()}
          />,
        ),
      );
    await render({ counts: { g_alpha: 7, g_beta: null }, expires_at: future });
    // No connection control on the rows; the pending slot collapses when empty so names keep full width.
    expect(host.querySelector('[aria-label^="groupConnections."]')).toBeNull();
    const rows = [...host.querySelectorAll('[aria-current], button[role="button"]')];
    expect(rows.map((row) => row.querySelector("[data-sidebar-group-name]")?.textContent)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    rows.forEach((row) => {
      expect(row.parentElement?.children).toHaveLength(2);
      const pendingSlot = row.querySelector("[data-group-pending-slot]");
      expect(pendingSlot?.className).toContain("empty:hidden");
      expect(pendingSlot?.className).not.toContain("md:w-10");
    });
    expect(host.querySelector('button[aria-label="Actions · Alpha"]')!.className).toContain(
      "pointer-coarse:min-w-[44px]",
    );
    const open = async (title: string) => {
      await act(async () =>
        host.querySelector<HTMLButtonElement>(`button[aria-label="Actions · ${title}"]`)!.click(),
      );
      return document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    };
    const alpha = await open("Alpha");
    expect(alpha.textContent).toBe("Group connections · 7");
    expect(alpha.getAttribute("aria-label")).toBe("groupConnections.count");
    alpha.focus();
    // A new count while the menu is open updates the entry without replacing it.
    await render({ counts: { g_alpha: 8, g_beta: null }, expires_at: future });
    expect(document.activeElement).toBe(alpha);
    expect(alpha.textContent).toBe("Group connections · 8");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    // Unknown and expired counts show "?"; a Group without connections keeps the plain entry.
    expect((await open("Beta")).textContent).toBe("Group connections · ?");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    await render({ counts: { g_alpha: 7 }, expires_at: past });
    expect((await open("Alpha")).textContent).toBe("Group connections · ?");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    const gamma = await open("Gamma");
    expect(gamma.textContent).toBe("Group connections");
    expect(gamma.hasAttribute("aria-label")).toBe(false);
  });

  it.each(["web", "macos"])("scrolls only near the edge on %s", async (shell) => {
    const rootElement = document.documentElement;
    const original = rootElement.dataset.desktopShell;
    rootElement.dataset.desktopShell = shell;
    onTestFinished(() => {
      if (original === undefined) delete rootElement.dataset.desktopShell;
      else rootElement.dataset.desktopShell = original;
    });
    const reorder = vi.fn();
    await act(async () =>
      root.render(
        <GroupSidebarSortableList
          groups={groups}
          section="working"
          selectedGroupId="g_alpha"
          isDark
          isCollapsed={false}
          onReorderSection={reorder}
          onSelectGroup={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    // A 575px sidebar scrolled by two rows. The second visible target is 81px from the top.
    host.style.overflowY = "auto";
    host.getBoundingClientRect = () => new DOMRect(0, 44, 248, 575);
    Object.defineProperties(host, {
      clientHeight: { value: 575 },
      clientWidth: { value: 248 },
      scrollHeight: { value: 1484 },
    });
    host.scrollTop = 70;
    const scroll = vi.spyOn(host, "scrollBy");
    const rows = host.querySelectorAll<HTMLElement>("[data-sidebar-group-row]");
    rows.forEach((row, i) => {
      row.parentElement!.getBoundingClientRect = () => new DOMRect(8, 110 + i * 69, 232, 30);
    });
    const mouse = (target: EventTarget, type: string, y: number) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent(type, { clientX: 82, clientY: y, bubbles: true }));
      });
    vi.useFakeTimers();
    try {
      await mouse(rows[1].querySelector("button")!, "mousedown", 194);
      await mouse(document, "mousemove", 183);
      await mouse(document, "mousemove", 125);
      await act(async () => vi.advanceTimersByTime(250));
      expect(scroll).not.toHaveBeenCalled();
      const preview = document.querySelector("[data-sidebar-drag-preview]");
      if (shell === "macos") {
        expect(preview?.textContent).toBe("Beta");
        expect(host.contains(preview)).toBe(false);
        expect(host.querySelector("[data-sidebar-insert]")).not.toBeNull();
        for (const row of rows) expect(row.parentElement!.style.transform).toBe("");
      } else {
        expect(preview).toBeNull();
        expect(rows[1].parentElement!.style.transform).not.toBe("");
      }
      await mouse(document, "mousemove", 50);
      await act(async () => vi.advanceTimersByTime(20));
      expect(scroll.mock.calls.some(([, y]) => Number(y) < 0)).toBe(true);
      await mouse(document, "mouseup", 50);
      expect(reorder).toHaveBeenCalledWith("working", 1, 0);
      expect(document.querySelector("[data-sidebar-drag-preview]")).toBeNull();
      expect(host.querySelector("[data-sidebar-insert]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reorders within the section from the keyboard and clamps at the edges", async () => {
    const onReorderSection = vi.fn();
    await act(async () =>
      root.render(
        <GroupSidebarSortableList
          groups={groups}
          section="working"
          selectedGroupId="g_alpha"
          isDark
          isCollapsed={false}
          reorderInstructions="Press Alt+Up or Alt+Down to move this group."
          onReorderSection={onReorderSection}
          onSelectGroup={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );

    const rows = host.querySelectorAll<HTMLElement>('[role="button"][aria-keyshortcuts]');
    expect(rows).toHaveLength(groups.length);
    const press = (row: HTMLElement, key: string) =>
      act(async () => {
        row.dispatchEvent(
          new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true }),
        );
      });

    await press(rows[0], "ArrowDown");
    expect(onReorderSection).toHaveBeenCalledWith("working", 0, 1);
    await press(rows[0], "ArrowUp");
    await press(rows[1], "ArrowDown");
    // The first row cannot move up and the last cannot move down.
    expect(onReorderSection).toHaveBeenCalledTimes(1);
    // dnd-kit's default "press space to pick up" hint would be wrong here.
    expect(document.body.textContent).toContain("Press Alt+Up or Alt+Down");
  });
});
