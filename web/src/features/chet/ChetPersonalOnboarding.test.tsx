// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChetBriefing, ChetPersonal, ChetReceipt } from "../../services/api/chetPersonal";
import { ChetBriefingLines } from "./ChetBriefingLines";
import { ChetPersonalSidePanel, type ChetDrafts } from "./ChetPersonalDialog";
import { ChetReceiptList } from "./ChetReceiptLine";
import { ChetTimeline, type ChetRequestActions } from "./ChetTimelineView";
import type { ChetRequestItem } from "./chetTimeline";
import type { ChetPersonalState } from "./useChetPersonal";

const personalApi = vi.hoisted(() => ({
  fetchChetChangeText: vi.fn(),
  fetchChetInitSuggestions: vi.fn(),
}));

vi.mock("../../services/api/chetPersonal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/api/chetPersonal")>();
  return {
    ...actual,
    fetchChetChangeText: personalApi.fetchChetChangeText,
    fetchChetInitSuggestions: personalApi.fetchChetInitSuggestions,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
  }),
}));

vi.mock("../../components/LazyMarkdownRenderer", () => ({
  LazyMarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}));

const noopActions: ChetRequestActions = {
  problems: new Map(),
  storageAvailable: true,
  sendAgainDisabled: false,
  resentIds: new Set(),
  onSendAgain: vi.fn(),
  onRetry: vi.fn(),
  onPutBack: vi.fn(),
  onDismiss: vi.fn(),
  onReviewRecovery: vi.fn(),
};

function requestItem(overrides: Partial<ChetRequestItem>): ChetRequestItem {
  return {
    kind: "request",
    id: "req-1",
    source: "text",
    createdAt: "2026-12-26T10:00:00Z",
    text: "system prompt that must stay hidden",
    context: null,
    state: "completed",
    outcome: {
      generation: "gen-1",
      turn_id: "turn-1",
      status: "completed",
      text: "Chet reply body",
      error: "",
    },
    resultAt: "2026-12-26T10:00:05Z",
    resultId: "res-1",
    outcomeShownLater: false,
    notStartedReason: "",
    sourceMissing: false,
    group: null,
    ...overrides,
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

it("hides user bubbles for first_run and memory_upkeep system-initiated turns", () => {
  const firstRun = requestItem({
    id: "req-first",
    origin: "first_run",
    text: "internal first-run bootstrap prompt",
    resultId: "res-first",
    outcome: {
      generation: "gen-1",
      turn_id: "turn-first",
      status: "completed",
      text: "Hello, I am Chet.",
      error: "",
    },
  });
  const upkeep = requestItem({
    id: "req-upkeep",
    origin: "memory_upkeep",
    text: "internal upkeep prompt",
    resultId: "res-upkeep",
    outcome: {
      generation: "gen-1",
      turn_id: "turn-upkeep",
      status: "completed",
      text: "Tidied memory notes.",
      error: "",
    },
  });

  act(() =>
    root.render(
      <ChetTimeline
        items={[firstRun, upkeep]}
        liveTurns={[]}
        actions={noopActions}
        isDark={false}
        loaded
        hasOlder={false}
        loadingOlder={false}
        onLoadOlder={vi.fn()}
      />,
    ),
  );

  // 系统发起的回合不能伪装成用户气泡。
  expect(host.querySelector('[data-chet-side="to-chet"]')).toBeNull();
  expect(host.textContent).not.toContain("internal first-run bootstrap prompt");
  expect(host.textContent).not.toContain("internal upkeep prompt");
  expect(host.textContent).toContain("Hello, I am Chet.");
  expect(host.textContent).toContain("Tidied memory notes.");
  expect(host.textContent).toContain("chet.personal.upkeepBadge");

  // 系统发起的回合若未启动或失败，时间线里静默隐藏，不给用户弹失败行。
  const failedFirstRun = requestItem({
    id: "req-first-fail",
    origin: "first_run",
    state: "not_started",
    outcome: null,
  });
  const failedUpkeep = requestItem({
    id: "req-upkeep-fail",
    origin: "memory_upkeep",
    state: "failed",
    outcome: {
      generation: "gen-1",
      turn_id: "turn-fail",
      status: "failed",
      text: "",
      error: "runtime exited",
    },
  });
  act(() =>
    root.render(
      <ChetTimeline
        items={[failedFirstRun, failedUpkeep]}
        liveTurns={[]}
        actions={noopActions}
        isDark={false}
        loaded
        hasOlder={false}
        loadingOlder={false}
        onLoadOlder={vi.fn()}
      />,
    ),
  );
  expect(host.querySelector("[data-chet-request]")).toBeNull();
  expect(host.textContent).not.toContain("runtime exited");
});

it("renders receipts, lazy-loads preview text, and guards undo by receipt.undoable", async () => {
  personalApi.fetchChetChangeText.mockResolvedValue({
    ok: true,
    result: { text: "Previous soul instructions" },
  });
  const onRestore = vi.fn(async () => "" as const);
  const receipts: ChetReceipt[] = [
    {
      result_id: "res-1",
      file: "soul",
      excerpt: "- Lead with conclusions",
      added: 1,
      removed: 0,
      change_id: "chg-undoable",
      undoable: true,
    },
    {
      result_id: "res-1",
      file: "memory",
      excerpt: "- Remember release schedule",
      added: 1,
      removed: 0,
      change_id: "chg-locked",
      undoable: false,
    },
  ];

  act(() => root.render(<ChetReceiptList receipts={receipts} onRestore={onRestore} />));

  const undoableRow = host.querySelector('[data-chet-receipt="chg-undoable"]')!;
  const lockedRow = host.querySelector('[data-chet-receipt="chg-locked"]')!;

  expect(undoableRow.querySelector("[data-chet-receipt-undo]")).not.toBeNull();
  expect(lockedRow.querySelector("[data-chet-receipt-undo]")).toBeNull();

  await act(async () => {
    undoableRow.querySelector<HTMLButtonElement>("[data-chet-receipt-view]")!.click();
  });
  expect(personalApi.fetchChetChangeText).toHaveBeenCalledWith("chg-undoable", undefined);
  expect(undoableRow.textContent).toContain("Previous soul instructions");

  await act(async () => {
    undoableRow.querySelector<HTMLButtonElement>("[data-chet-receipt-undo]")!.click();
  });
  expect(onRestore).toHaveBeenCalledWith("chg-undoable");
  expect(undoableRow.querySelector("[data-chet-receipt-undone]")).not.toBeNull();
});

it("hides English default templates via is_default and wires init suggestions into Goals and Memory", async () => {
  personalApi.fetchChetInitSuggestions.mockResolvedValue({
    ok: true,
    result: {
      goals: [{ group_id: "g-1", group_title: "Core", text: "Ship v2 safely" }],
      memory_draft: "# Memory\n\n- Active group: Core",
    },
  });

  const data: ChetPersonal = {
    files: [
      {
        file: "goals",
        text: "# Goals\n\nWrite goals here.",
        revision: "rev-g",
        has_secret: false,
        is_default: true,
      },
      {
        file: "soul",
        text: "# Chet\n\nEnglish default template.",
        revision: "rev-s",
        has_secret: false,
        is_default: true,
      },
      {
        file: "memory",
        text: "# Memory\n\nEnglish default memory template.",
        revision: "rev-m",
        has_secret: false,
        is_default: true,
      },
    ],
    goals: [],
    proactive: { enabled: false, interval_minutes: 60, max_nudges: 1 },
    checked_at: null,
    briefings: [],
    changes: [],
  };
  const saveFile = vi.fn(async () => "" as const);
  const personal: ChetPersonalState = {
    data,
    failed: false,
    busy: false,
    following: false,
    lookAroundEnabled: false,
    upkeepEnabled: false,
    unread: false,
    refresh: vi.fn(async () => data),
    saveFile,
    editFile: vi.fn(async () => "" as const),
    restore: vi.fn(async () => "" as const),
    setProactive: vi.fn(async () => "" as const),
    setLookAround: vi.fn(async () => "" as const),
    setUpkeep: vi.fn(async () => "" as const),
    triggerFirstRun: vi.fn(async () => ({ state: "done" as const, input_id: null })),
  };

  let drafts: ChetDrafts = {};
  const setDrafts = (update: (current: ChetDrafts) => ChetDrafts) => {
    drafts = update(drafts);
  };

  await act(async () => {
    root.render(
      <ChetPersonalSidePanel
        id="panel"
        personal={personal}
        tab="goals"
        onTab={vi.fn()}
        drafts={drafts}
        onDrafts={setDrafts}
      />,
    );
  });

  // 目标空态：工作组建议出现，点击添加时用干净目标替换默认英文模板。
  const addSuggestionBtn = host.querySelector<HTMLButtonElement>("[data-chet-add-suggestion]")!;
  expect(addSuggestionBtn).not.toBeNull();
  await act(async () => addSuggestionBtn.click());
  expect(saveFile).toHaveBeenCalledWith("goals", "# Goals\n\n- [ ] Ship v2 safely\n", "rev-g");

  // 记忆空态：is_default=true 时隐藏英文默认模板，点按钮后把工作组背景草稿填入。
  await act(async () => {
    root.render(
      <ChetPersonalSidePanel
        id="panel"
        personal={personal}
        tab="memory"
        onTab={vi.fn()}
        drafts={drafts}
        onDrafts={setDrafts}
      />,
    );
  });
  const textarea = host.querySelector<HTMLTextAreaElement>('textarea[data-chet-file="memory"]')!;
  expect(textarea.value).toBe("");
  expect(host.textContent).not.toContain("English default memory template.");

  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-chet-memory-fill]")!.click();
  });
  expect(drafts.memory?.text).toBe("# Memory\n\n- Active group: Core");
  expect(drafts.memory?.base).toBe("rev-m");
});

it("lists the visible tasks once under a shared status and counts omitted tasks only in the report total", () => {
  const briefing: ChetBriefing = {
    id: "patrol",
    created_at: "2026-12-29T13:01:00Z",
    items: Array.from({ length: 5 }, (_, i) => ({
      kind: "waiting_for_user",
      group_id: "g_a",
      group_title: "Alpha",
      task_id: `T${i}`,
      title: i === 2 ? "" : `Task ${i}`,
      member: i % 2 ? "Dev" : "Design",
    })),
    more: 2,
  };
  act(() => root.render(<ChetBriefingLines briefing={briefing} onOpenGroup={vi.fn()} />));
  expect(host.querySelectorAll("h4")).toHaveLength(1);
  expect(host.querySelector("h4")?.textContent).toContain("chet.personal.waiting_for_user");
  expect(host.querySelectorAll("[data-chet-briefing-group]")).toHaveLength(1);
  const titles = Array.from(
    host.querySelectorAll("[data-chet-briefing-item]"),
    (row) => row.lastElementChild?.textContent,
  );
  expect(titles).toEqual(["Task 0", "Task 1", "T2", "Task 3", "Task 4"]);
  expect(host.querySelector("[data-chet-briefing-more]")?.textContent).toBe(
    'chet.personal.more:{"shown":5,"total":7}',
  );
});

it("preserves the order of member-specific reasons and leaves read-only sources passive", () => {
  const item = {
    kind: "waiting_for_person" as const,
    group_id: "g_a",
    group_title: "",
    title: "Check changes",
    member: "Dev",
  };
  const briefing: ChetBriefing = {
    id: "report",
    created_at: "2026-12-29T13:01:00Z",
    more: 0,
    items: [
      { ...item, task_id: "T1" },
      { ...item, task_id: "T2" },
      { ...item, task_id: "T3", member: "Design" },
      { ...item, task_id: "T4", kind: "no_progress" },
      { ...item, task_id: "T5" },
    ],
  };
  act(() => root.render(<ChetBriefingLines briefing={briefing} />));
  const sections = [...host.querySelectorAll("[data-chet-briefing-section]")];
  expect(sections.map((section) => section.querySelectorAll("li").length)).toEqual([2, 1, 1, 1]);
  expect(sections.map((section) => section.querySelector("h4")?.textContent)).toEqual([
    'chet.personal.waiting_for_person:{"member":"Dev"}',
    'chet.personal.waiting_for_person:{"member":"Design"}',
    'chet.personal.no_progress:{"member":"Dev"}',
    'chet.personal.waiting_for_person:{"member":"Dev"}',
  ]);
  expect(host.textContent).toContain("g_a");
  expect(host.querySelector("button, [data-chet-briefing-more]")).toBeNull();
});

it("keeps distinct group links and receipt actions compact under pointer:coarse touch rules", async () => {
  const onOpenGroup = vi.fn();
  const briefing: ChetBriefing = {
    id: "brief-1",
    created_at: "2026-12-29T13:01:00Z",
    items: [
      {
        kind: "not_started",
        group_id: "g_cccc",
        group_title: "cccc",
        task_id: "T1",
        title: "iOS WKWebView anti-blank-screen snapshot",
        member: "iOS",
      },
      {
        kind: "done",
        group_id: "g_cccc",
        group_title: "cccc",
        task_id: "T2",
        title: "Mac 主机切换做成台前调度",
        member: "",
      },
      {
        kind: "done",
        group_id: "g_second",
        group_title: "cccc",
        task_id: "T2",
        title: "Check a different project",
        member: "",
      },
    ],
    more: 25,
  };
  const receipt: ChetReceipt = {
    result_id: "res-2",
    file: "goals",
    excerpt: "- 落实 CCCC 方案 B",
    added: 1,
    removed: 0,
    change_id: "chg-goals",
    undoable: true,
  };

  act(() =>
    root.render(
      <>
        <ChetBriefingLines briefing={briefing} onOpenGroup={onOpenGroup} />
        <ChetReceiptList receipts={[receipt]} onRestore={vi.fn(async () => "" as const)} />
      </>,
    ),
  );

  const groupButtons = Array.from(
    host.querySelectorAll<HTMLButtonElement>("[data-chet-briefing-group]"),
  );
  expect(groupButtons).toHaveLength(2);
  for (const btn of groupButtons) {
    expect(btn.className).toContain("!min-h-0");
    expect(btn.className).toContain("!min-w-0");
    // The target stays in the heading instead of extending over the first task.
    expect(btn.className).toContain("pointer-coarse:h-[44px]");
    expect(btn.className).toContain("after:inset-y-0");
  }
  await act(async () => groupButtons[0].click());
  expect(onOpenGroup).toHaveBeenCalledWith("g_cccc");
  await act(async () => groupButtons[1].click());
  expect(onOpenGroup).toHaveBeenLastCalledWith("g_second");
  expect(host.querySelectorAll("[data-chet-briefing-section=done]")).toHaveLength(2);
  expect(host.querySelector("[data-chet-briefing-more]")?.textContent).toContain('"total":28');

  const viewBtn = host.querySelector<HTMLButtonElement>("[data-chet-receipt-view]")!;
  const undoBtn = host.querySelector<HTMLButtonElement>("[data-chet-receipt-undo]")!;
  for (const btn of [viewBtn, undoBtn]) {
    expect(btn.className).toContain("!min-h-0");
    expect(btn.className).toContain("!min-w-0");
  }
});
