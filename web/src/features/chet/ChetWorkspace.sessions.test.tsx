// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChetSessionSummary } from "../../services/api/chetSessions";
import { voiceController } from "../codexVoice/voiceControllerTestSupport";
import { chetConversationStub, chetPanelSettingsProps } from "./chetTestSupport";
import type { ChetRequestItem } from "./chetTimeline";
import { ChetWorkspace } from "./ChetWorkspace";

const sessionMocks = vi.hoisted(() => ({
  fetchChetSessions: vi.fn(),
  createChetSession: vi.fn(),
  updateChetSession: vi.fn(),
  fetchChetStatus: vi.fn(),
  fetchChetHistory: vi.fn(),
  fetchChetHistoryAfter: vi.fn(),
}));

const stableT = (key: string) => key;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: stableT }) }));
vi.mock("../../services/api/chetSessions", async (original) => ({
  ...(await original<typeof import("../../services/api/chetSessions")>()),
  fetchChetSessions: sessionMocks.fetchChetSessions,
  createChetSession: sessionMocks.createChetSession,
  updateChetSession: sessionMocks.updateChetSession,
}));
vi.mock("../../services/api/chet", async (original) => ({
  ...(await original<typeof import("../../services/api/chet")>()),
  fetchChetUnattended: vi.fn(async () => ({ ok: true, result: { enabled: false, since: null } })),
  fetchChetStatus: sessionMocks.fetchChetStatus,
  fetchChetHistory: sessionMocks.fetchChetHistory,
  fetchChetHistoryAfter: sessionMocks.fetchChetHistoryAfter,
}));
vi.mock("../../services/api/codexVoice", async (original) => ({
  ...(await original<typeof import("../../services/api/codexVoice")>()),
  fetchActiveCodexVoiceCall: vi.fn(async () => ({
    ok: true,
    result: { call: null, analyst: null, readiness: null, providers: [] },
  })),
}));
vi.mock("../codexVoice/VoiceAnalystTerminal", () => ({ VoiceAnalystTerminal: () => null }));
vi.mock("../../components/LazyMarkdownRenderer", () => ({
  LazyMarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const idleStatus = {
  generation: null,
  preparing: [],
  queued: [],
  working: [],
  history_write_failed: false,
  start_problem: null,
  owner_busy: false,
  manually_stopped: false,
  restart_required: false,
};

const completedItem: ChetRequestItem = {
  kind: "request",
  id: "in-1",
  source: "text",
  text: "帮我拆一下架构",
  context: null,
  groups: [],
  attachments: [],
  createdAt: "2026-12-29T01:00:00Z",
  state: "completed",
  outcome: {
    generation: "gen-1",
    turn_id: "t-1",
    status: "completed",
    text: "这里有三套可选方案。",
    error: "",
  },
  resultId: "res-1",
  resultAt: "2026-12-29T01:00:05Z",
  outcomeShownLater: false,
  notStartedReason: "",
  sourceMissing: false,
  group: null,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sessionMocks.fetchChetSessions.mockReset();
  sessionMocks.createChetSession.mockReset();
  sessionMocks.updateChetSession.mockReset();
  sessionMocks.fetchChetStatus.mockResolvedValue({ ok: true, result: idleStatus });
  sessionMocks.fetchChetHistory.mockResolvedValue({
    ok: true,
    result: {
      records: [],
      sources: new Map(),
      skipped: 0,
      before: null,
      after: "0",
      has_more: false,
    },
  });
  sessionMocks.fetchChetHistoryAfter.mockResolvedValue({
    ok: true,
    result: {
      records: [],
      sources: new Map(),
      skipped: 0,
      before: null,
      after: "0",
      has_more: false,
    },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("ChetWorkspace multi-session tabs and branch-in-new-chat", () => {
  it("branches from a completed Chet reply into a new concurrent tab and shows the branch origin banner", async () => {
    const mainSession: ChetSessionSummary = {
      id: "main",
      title: "",
      created_at: "2026-12-29T00:00:00Z",
      archived: false,
      branched_from: null,
      latest_result_id: "res-1",
      status: idleStatus,
    };
    const branchedSession: ChetSessionSummary = {
      id: "s-branch-1",
      title: "方案二深入讨论",
      created_at: "2026-12-29T01:05:00Z",
      archived: false,
      branched_from: { session_id: "main", record_id: "res-1" },
      latest_result_id: null,
      status: idleStatus,
    };
    sessionMocks.fetchChetSessions.mockResolvedValue({ ok: true, result: [mainSession] });
    sessionMocks.createChetSession.mockResolvedValueOnce({ ok: true, result: branchedSession });

    await act(async () =>
      root.render(
        <ChetWorkspace
          {...chetPanelSettingsProps()}
          chet={chetConversationStub({ lifecycle: "running", items: [completedItem] })}
          isActive
          isDark={false}
          isSmallScreen={false}
          controller={voiceController()}
          onOpenSidebar={vi.fn()}
          onLeave={vi.fn()}
        />,
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // 顶部展示 Session Tab 栏
    expect(host.querySelector("[data-chet-session-tabs]")).not.toBeNull();
    expect(host.querySelector('[data-chet-session-tab="main"]')).not.toBeNull();

    // 打开 Chet 回复的 ⋯ 菜单并点击「分叉到新会话」
    const moreButtons = host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="messageActions"]',
    );
    expect(moreButtons.length).toBeGreaterThanOrEqual(2);
    await act(async () => moreButtons[moreButtons.length - 1].click());

    const branchBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-message-menu-action="branch"]',
    );
    expect(branchBtn).not.toBeNull();
    await act(async () => branchBtn!.click());
    await act(async () => {
      await Promise.resolve();
    });

    expect(sessionMocks.createChetSession).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        branch_from: { session_id: "main", record_id: "res-1" },
      }),
      undefined,
    );
    // 自动切到新建的分叉 Tab，并挂载隔离历史且展示分叉来源条
    expect(
      host.querySelector('[data-chet-session-tab="s-branch-1"][data-chet-session-active="true"]'),
    ).not.toBeNull();
    expect(host.querySelector("[data-chet-branch-banner]")).not.toBeNull();
    expect(sessionMocks.fetchChetHistory).toHaveBeenCalledWith(
      { limit: 50 },
      undefined,
      "s-branch-1",
    );
  });

  it("surfaces clear error copy when concurrent session limit is reached", async () => {
    sessionMocks.fetchChetSessions.mockResolvedValue({
      ok: true,
      result: [
        {
          id: "main",
          title: "",
          created_at: "2026-12-29T00:00:00Z",
          archived: false,
          branched_from: null,
          latest_result_id: null,
          status: idleStatus,
        },
      ],
    });
    sessionMocks.createChetSession.mockResolvedValueOnce({
      ok: false,
      error: { code: "chet_session_limit", message: "limit reached", httpStatus: 409 },
    });

    await act(async () =>
      root.render(
        <ChetWorkspace
          {...chetPanelSettingsProps()}
          chet={chetConversationStub({ lifecycle: "running" })}
          isActive
          isDark={false}
          isSmallScreen={false}
          controller={voiceController()}
          onOpenSidebar={vi.fn()}
          onLeave={vi.fn()}
        />,
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () =>
      host.querySelector<HTMLButtonElement>("[data-chet-session-add]")!.click(),
    );
    await act(async () => {
      await Promise.resolve();
    });

    const banner = host.querySelector("[data-chet-session-error]");
    expect(banner?.textContent).toContain("chat:chetSessions.limitReached");
  });

  it("does not permanently downgrade to legacy single-main mode on chet_not_found 404", async () => {
    sessionMocks.fetchChetSessions
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "chet_not_found", message: "This Chet does not exist", httpStatus: 404 },
      })
      .mockResolvedValueOnce({
        ok: true,
        result: [
          {
            id: "main",
            title: "主线任务",
            created_at: null,
            archived: false,
            branched_from: null,
            latest_result_id: null,
            status: idleStatus,
          },
        ],
      });

    vi.useFakeTimers();
    try {
      await act(async () =>
        root.render(
          <ChetWorkspace
            {...chetPanelSettingsProps()}
            chet={chetConversationStub({ lifecycle: "running" })}
            isActive
            isDark={false}
            isSmallScreen={false}
            controller={voiceController()}
            onOpenSidebar={vi.fn()}
            onLeave={vi.fn()}
          />,
        ),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(host.querySelector("[data-chet-session-tabs]")).toBeNull();

      // 下一次轮询仍继续探测，说明没有把 chet_not_found 误判为旧后端
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });
      expect(sessionMocks.fetchChetSessions).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[data-chet-session-tab="main"]')?.textContent).toContain(
        "主线任务",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
