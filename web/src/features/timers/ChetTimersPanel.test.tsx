// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChetPersonal } from "../../services/api/chetPersonal";
import type { ChetPersonalState } from "../chet/useChetPersonal";
import { ChetTimersPanel } from "./ChetTimersPanel";

vi.mock("./useGroupTimers", () => ({
  useGroupTimers: () => ({ groups: new Map(), setEnabled: vi.fn(async () => true) }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
    i18n: { language: "en" },
  }),
}));

function makePersonal(overrides: Partial<ChetPersonal> = {}): ChetPersonalState {
  const data: ChetPersonal = {
    files: [],
    goals: [],
    proactive: { enabled: false, interval_minutes: 60, max_nudges: 1 },
    checked_at: null,
    briefings: [],
    changes: [],
    look_around: {
      settings: {
        enabled: true,
        interval_hours: 4,
        weekdays_only: true,
        start_hour: 8,
        end_hour: 20,
      },
      checked_at: "2026-12-26T10:00:00Z",
      reports: [],
    },
    upkeep: {
      settings: { enabled: false, every: "day", hour: 3 },
      last_run: { at: "2026-12-26T03:00:00Z", outcome: "unchanged" },
    },
    ...overrides,
  };
  return {
    data,
    failed: false,
    busy: false,
    following: data.proactive.enabled,
    lookAroundEnabled: Boolean(data.look_around?.settings.enabled),
    upkeepEnabled: Boolean(data.upkeep?.settings.enabled),
    unread: false,
    refresh: vi.fn(async () => data),
    saveFile: vi.fn(async () => "" as const),
    editFile: vi.fn(async () => "" as const),
    restore: vi.fn(async () => "" as const),
    setProactive: vi.fn(async () => "" as const),
    setLookAround: vi.fn(async () => "" as const),
    setUpkeep: vi.fn(async () => "" as const),
    triggerFirstRun: vi.fn(async () => ({ state: "done" as const, input_id: null })),
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("renders look-around and memory upkeep alongside proactive follow-up and toggles them", async () => {
  const personal = makePersonal();
  act(() =>
    root.render(
      <ChetTimersPanel id="timers" groups={[]} personal={personal} onOpenGroupTimers={vi.fn()} />,
    ),
  );

  const lookAroundRow = host.querySelector('[data-timer="modals:chet.personal.lookAround"]')!;
  const upkeepRow = host.querySelector('[data-timer="modals:chet.personal.upkeep"]')!;
  expect(lookAroundRow).not.toBeNull();
  expect(upkeepRow).not.toBeNull();

  const lookAroundSwitch = lookAroundRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  const upkeepSwitch = upkeepRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(lookAroundSwitch.checked).toBe(true);
  expect(upkeepSwitch.checked).toBe(false);

  await act(async () => lookAroundSwitch.click());
  expect(personal.setLookAround).toHaveBeenCalledWith({ enabled: false });

  await act(async () => upkeepSwitch.click());
  expect(personal.setUpkeep).toHaveBeenCalledWith({ enabled: true });

  // 展开定时巡检配置，切换仅工作日开关。
  await act(async () => lookAroundRow.querySelector<HTMLButtonElement>("button")!.click());
  const weekdaysSwitch = host.querySelector<HTMLInputElement>(
    '[data-chet-look-around-settings] input[type="checkbox"]',
  )!;
  expect(weekdaysSwitch.checked).toBe(true);
  await act(async () => weekdaysSwitch.click());
  expect(personal.setLookAround).toHaveBeenCalledWith({ weekdays_only: false });
});

it("degrades gracefully when an older daemon omits look_around and upkeep", () => {
  const personal = makePersonal({ look_around: undefined, upkeep: undefined });
  act(() =>
    root.render(
      <ChetTimersPanel id="timers" groups={[]} personal={personal} onOpenGroupTimers={vi.fn()} />,
    ),
  );

  expect(host.querySelector('[data-timer="modals:chet.personal.proactive"]')).not.toBeNull();
  expect(host.querySelector('[data-timer="modals:chet.personal.lookAround"]')).toBeNull();
  expect(host.querySelector('[data-timer="modals:chet.personal.upkeep"]')).toBeNull();
});
