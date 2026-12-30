// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { InlineLiveTurn } from "./InlineLiveTurn";
import { InlineLiveWaitingBar } from "./InlineLiveWaitingBar";
import {
  splitInlineLiveTurnModel,
  type InlineLiveActorTurn,
  type InlineLiveTurnModel,
} from "./inlineLiveTurnModel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.defaultValue === "string" ? opts.defaultValue : key,
  }),
}));

vi.mock("../../components/headless/ActorAcpControls", () => ({ ActorAcpControls: () => null }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

function makePtyTurn(id: string): InlineLiveActorTurn {
  return {
    actorId: id,
    actorLabel: id,
    runtime: "claude",
    turnEventId: "u-1",
    mode: "pty",
    phase: "working",
    startedAtMs: Date.now() - 6000,
    thoughtText: "",
    planSteps: [],
    narrativeBlocks: [],
    completedTools: [],
    activeTool: null,
    timelineSteps: [],
    statusLine: "",
    statusKey: "ptyWorking",
    canCancel: false,
    needsTerminalFallback: true,
  };
}

describe("InlineLiveTurn multi-actor compact row & live timeline", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("collapses multiple simple working turns into a single expandable row and keeps direct terminal action", async () => {
    const onOpen = vi.fn();
    const turns = [makePtyTurn("design"), makePtyTurn("dev"), makePtyTurn("iOS")];
    const model: InlineLiveTurnModel = {
      turns,
      delegations: [],
      activeCount: turns.length,
      headline: "design",
      activeActorIds: new Set(turns.map((t) => t.actorId)),
      settledActorIds: new Set(),
    };

    await act(async () => {
      root.render(<InlineLiveTurn groupId="g1" model={model} isDark onOpenRuntimeActor={onOpen} />);
    });

    const compactGroup = host.querySelector("[data-inline-live-compact-group]");
    expect(compactGroup).not.toBeNull();
    expect(compactGroup?.textContent).toContain("design");
    expect(compactGroup?.textContent).toContain("dev");
    expect(compactGroup?.textContent).toContain("+1");

    const toggle = host.querySelector<HTMLButtonElement>("[data-inline-live-compact-toggle]")!;
    await act(async () => {
      toggle.click();
    });

    const devTermBtn = host.querySelector<HTMLButtonElement>(
      '[data-inline-live-actor="dev"] [data-inline-live-terminal-btn]',
    )!;
    await act(async () => {
      devTermBtn.click();
    });
    expect(onOpen).toHaveBeenCalledWith("dev");
  });

  it("splits pure waiting turns into the floating bar with grace hold and hands off to stream immediately", async () => {
    vi.useFakeTimers();
    try {
      const waitingTurn: InlineLiveActorTurn = {
        ...makePtyTurn("claude-2"),
        mode: "structured",
        phase: "thinking",
        statusKey: "thinking",
        needsTerminalFallback: false,
      };
      const streamTurn: InlineLiveActorTurn = {
        ...waitingTurn,
        narrativeBlocks: [{ id: "b1", text: "你好", live: true, streamPhase: "commentary" }],
      };
      const mixedModel: InlineLiveTurnModel = {
        turns: [waitingTurn, { ...streamTurn, actorId: "dev", actorLabel: "dev" }],
        delegations: [],
        activeCount: 2,
        headline: "claude-2",
        activeActorIds: new Set(["claude-2", "dev"]),
        settledActorIds: new Set(),
      };
      const split = splitInlineLiveTurnModel(mixedModel);
      expect(split.waitingTurns.map((t) => t.actorId)).toEqual(["claude-2"]);
      expect(split.streamModel.turns.map((t) => t.actorId)).toEqual(["dev"]);

      const onOpen = vi.fn();
      await act(async () => {
        root.render(
          <InlineLiveWaitingBar
            groupId="g1"
            turns={[waitingTurn]}
            streamActorIds={new Set()}
            isDark
            onOpenRuntimeActor={onOpen}
          />,
        );
      });
      expect(host.querySelector('[data-inline-live-waiting-actor="claude-2"]')).not.toBeNull();

      // 短暂空窗在 400ms 缓冲期内不闪灭，超过缓冲+淡出后才卸载
      await act(async () => {
        root.render(
          <InlineLiveWaitingBar
            groupId="g1"
            turns={[]}
            streamActorIds={new Set()}
            isDark
            onOpenRuntimeActor={onOpen}
          />,
        );
      });
      await act(async () => vi.advanceTimersByTime(200));
      expect(host.querySelector("[data-inline-live-waiting-pill]")).not.toBeNull();
      await act(async () => vi.advanceTimersByTime(450));
      expect(host.querySelector("[data-inline-live-waiting-pill]")).toBeNull();

      // 升级为流式正文时 0ms 立即让出，绝不双影
      await act(async () => {
        root.render(
          <InlineLiveWaitingBar
            groupId="g1"
            turns={[waitingTurn]}
            streamActorIds={new Set()}
            isDark
            onOpenRuntimeActor={onOpen}
          />,
        );
      });
      await act(async () => {
        root.render(
          <InlineLiveWaitingBar
            groupId="g1"
            turns={[]}
            streamActorIds={new Set(["claude-2"])}
            isDark
            onOpenRuntimeActor={onOpen}
          />,
        );
      });
      expect(host.querySelector("[data-inline-live-waiting-pill]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("smoothly collapses live timeline into the header summary once final text starts streaming", async () => {
    const baseTurn: InlineLiveActorTurn = {
      ...makePtyTurn("dev"),
      mode: "structured",
      phase: "working",
      statusKey: "working",
      needsTerminalFallback: false,
      completedTools: [
        { id: "t1", kind: "read", summary: "Read file", detail: "", status: "completed" },
      ],
      activeTool: { id: "t2", kind: "command", summary: "Run test", detail: "", status: "running" },
      timelineSteps: [
        { id: "t1", kind: "read", summary: "Read file", detail: "", status: "completed" },
        { id: "t2", kind: "command", summary: "Run test", detail: "", status: "running" },
      ],
    };
    const renderTurn = async (turn: InlineLiveActorTurn) => {
      await act(async () => {
        root.render(
          <InlineLiveTurn
            groupId="g1"
            model={{
              turns: [turn],
              delegations: [],
              activeCount: 1,
              headline: "dev",
              activeActorIds: new Set(["dev"]),
              settledActorIds: new Set(),
            }}
            isDark
            onOpenRuntimeActor={vi.fn()}
          />,
        );
      });
    };

    // 工具运行中：实时时间线处于展开态且开启 live 单步生长标记，且尚未输出正文/计划时不渲染空气泡外壳
    await renderTurn(baseTurn);
    expect(
      host
        .querySelector("[data-inline-live-tools]")
        ?.closest("[data-smooth-disclosure]")
        ?.getAttribute("data-smooth-disclosure"),
    ).toBe("open");
    expect(host.querySelector('[data-work-timeline-list][data-live="true"]')).not.toBeNull();
    expect(host.querySelector(".lcd-row-content")).toBeNull();

    // 工具完成且开始输出最终正文：时间线自动平滑收折进顶部摘要行，此时才挂载气泡外壳，点击顶部行可重新展开
    await renderTurn({
      ...baseTurn,
      activeTool: null,
      timelineSteps: [
        { id: "t1", kind: "read", summary: "Read file", detail: "", status: "completed" },
        { id: "t2", kind: "command", summary: "Run test", detail: "", status: "completed" },
      ],
      narrativeBlocks: [
        { id: "n1", text: "已经修完并通过测试。", live: true, streamPhase: "final_answer" },
      ],
    });
    expect(host.querySelector(".lcd-row-content")).not.toBeNull();
    expect(
      host
        .querySelector("[data-inline-live-tools]")
        ?.closest("[data-smooth-disclosure]")
        ?.getAttribute("data-smooth-disclosure"),
    ).toBe("closed");

    const headerToggle = host.querySelector<HTMLButtonElement>("[data-inline-live-rhythm] button")!;
    expect(headerToggle.disabled).toBe(false);
    await act(async () => headerToggle.click());
    expect(
      host
        .querySelector("[data-inline-live-tools]")
        ?.closest("[data-smooth-disclosure]")
        ?.getAttribute("data-smooth-disclosure"),
    ).toBe("open");
  });

  it("hides streaming thinking steps and thought text during live output while keeping tool steps and Thinking status", async () => {
    const thinkingTurn: InlineLiveActorTurn = {
      ...makePtyTurn("design"),
      mode: "structured",
      phase: "thinking",
      statusKey: "thinking",
      thoughtText: "Selected variant requires implementing the lightweight matte card.",
      needsTerminalFallback: false,
      completedTools: [
        {
          id: "t1",
          kind: "read",
          summary: "Read MessageBubbleBody.tsx",
          detail: "",
          status: "completed",
        },
      ],
      activeTool: null,
      timelineSteps: [
        {
          id: "th1",
          kind: "thinking",
          summary: "Selected variant requires implementing...",
          detail: "Selected variant requires implementing the lightweight matte card.",
          status: "running",
        },
        {
          id: "t1",
          kind: "read",
          summary: "Read MessageBubbleBody.tsx",
          detail: "",
          status: "completed",
        },
      ],
    };

    await act(async () => {
      root.render(
        <InlineLiveTurn
          groupId="g1"
          model={{
            turns: [thinkingTurn],
            delegations: [],
            activeCount: 1,
            headline: "design",
            activeActorIds: new Set(["design"]),
            settledActorIds: new Set(),
          }}
          isDark
          onOpenRuntimeActor={vi.fn()}
        />,
      );
    });

    expect(host.querySelector('[data-work-step-kind="thinking"]')).toBeNull();
    expect(host.querySelector("[data-inline-live-thought]")).toBeNull();
    expect(host.textContent).not.toContain("Selected variant requires");
    expect(host.textContent).toContain("Thinking");
    expect(host.querySelector("[data-inline-live-tools]")?.textContent).toContain(
      "MessageBubbleBody.tsx",
    );
  });

  it("keeps short turns quiet, shows live freshness for active long turns, and warns on stale silence", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.parse("2026-12-30T09:00:00Z");
      vi.setSystemTime(now);

      const renderSingle = async (turn: InlineLiveActorTurn) => {
        await act(async () => {
          root.render(
            <InlineLiveTurn
              groupId="g1"
              model={{
                turns: [turn],
                delegations: [],
                activeCount: 1,
                headline: turn.actorLabel,
                activeActorIds: new Set([turn.actorId]),
                settledActorIds: new Set(),
              }}
              isDark
              onOpenRuntimeActor={vi.fn()}
            />,
          );
        });
      };

      // 1. 短任务（20s）：不展示心跳标签
      await renderSingle({
        ...makePtyTurn("dev"),
        mode: "structured",
        needsTerminalFallback: false,
        startedAtMs: now - 20_000,
        lastActivityAtMs: now - 5_000,
        activeTool: {
          id: "t1",
          kind: "command",
          summary: "Run tests",
          detail: "",
          status: "running",
        },
        timelineSteps: [
          { id: "t1", kind: "command", summary: "Run tests", detail: "", status: "running" },
        ],
      });
      expect(host.querySelector("[data-inline-live-heartbeat]")).toBeNull();

      // 2. 长任务（2 分钟）但 5 秒前刚有新活动：克制展示绿色鲜活状态
      await renderSingle({
        ...makePtyTurn("dev"),
        mode: "structured",
        needsTerminalFallback: false,
        startedAtMs: now - 120_000,
        lastActivityAtMs: now - 5_000,
        activeTool: {
          id: "t1",
          kind: "command",
          summary: "Run tests",
          detail: "",
          status: "running",
        },
        timelineSteps: [
          { id: "t1", kind: "command", summary: "Run tests", detail: "", status: "running" },
        ],
      });
      const liveBadge = host.querySelector('[data-inline-live-heartbeat="live"]');
      expect(liveBadge).not.toBeNull();
      expect(liveBadge?.textContent).toContain("Active just now");

      // 3. 长任务静默 4 分钟无任何新事件：切换为琥珀黄卡死预警胶囊
      await renderSingle({
        ...makePtyTurn("dev"),
        mode: "structured",
        needsTerminalFallback: false,
        startedAtMs: now - 600_000,
        lastActivityAtMs: now - 240_000,
        activeTool: {
          id: "t1",
          kind: "command",
          summary: "Run tests",
          detail: "",
          status: "running",
        },
        timelineSteps: [
          { id: "t1", kind: "command", summary: "Run tests", detail: "", status: "running" },
        ],
      });
      const staleBadge = host.querySelector('[data-inline-live-heartbeat="stale"]');
      expect(staleBadge).not.toBeNull();
      expect(staleBadge?.textContent).toContain("May be stuck · quiet 4m");

      // 4. 悬浮纯等待胶囊在静默超时时同样透出琥珀黄预警
      await act(async () => {
        root.render(
          <InlineLiveWaitingBar
            groupId="g1"
            turns={[
              {
                ...makePtyTurn("acp-stuck"),
                mode: "structured",
                phase: "working",
                statusKey: "working",
                needsTerminalFallback: false,
                startedAtMs: now - 500_000,
                lastActivityAtMs: now - 300_000,
              },
            ]}
            streamActorIds={new Set()}
            isDark
            onOpenRuntimeActor={vi.fn()}
          />,
        );
      });
      const waitingStaleBadge = host.querySelector('[data-inline-live-heartbeat="stale"]');
      expect(waitingStaleBadge).not.toBeNull();
      expect(waitingStaleBadge?.textContent).toContain("May be stuck · quiet 5m");
    } finally {
      vi.useRealTimers();
    }
  });
});
