// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import i18n, { i18nReady } from "../../i18n";
import { useGroupStore, useUIStore } from "../../stores";
import type { Actor } from "../../types";
import { InlineLiveTurn } from "./InlineLiveTurn";
import { buildInlineLiveTurnModel } from "./inlineLiveTurnModel";
import { useTurnStop } from "./useTurnStop";

vi.mock("../../components/headless/ActorAcpControls", () => ({ ActorAcpControls: () => null }));

const groupId = "test-group";
const members = ["lead", "peer"];
const originalGroup = useGroupStore.getState();
const originalUI = useUIStore.getState();

function Fixture({ readOnly = false, turnId = "first" }) {
  const stop = useTurnStop(groupId, "message", readOnly);
  const model = buildInlineLiveTurnModel({
    actors: members.map(
      (id) =>
        ({
          id,
          runner: "headless",
          runtime: "codex",
          runtime_mode: "structured",
          effective_working_state: "working",
          running: true,
          enabled: true,
        }) as Actor,
    ),
    liveWorkCards: members.map((id) => ({
      actorId: id,
      actorLabel: id,
      runtime: "codex",
      phase: "streaming",
      streamPhase: "",
      updatedAt: "",
      pendingEventId: "message",
      streamId: "generation:" + turnId,
      text: "Progress",
      transcriptBlocks: [],
      activities: [],
    })),
    stoppedUserMessageByActorId: stop.stoppedByActor,
    messages: [],
  });
  return (
    <InlineLiveTurn
      model={model}
      groupId={groupId}
      isDark
      readOnly={readOnly}
      onOpenRuntimeActor={vi.fn()}
      stopControl={stop}
    />
  );
}

describe("stop a live member turn", () => {
  let host: HTMLDivElement;
  let root: Root;
  const button = (id: string) =>
    host.querySelector<HTMLButtonElement>(`[data-inline-live-stop="${id}"]`)!;
  const reply = (cancelled: boolean) => Response.json({ ok: true, result: { cancelled } });
  const terminal = (actor: string, turn: string, type = "headless.turn.cancelled") =>
    useGroupStore
      .getState()
      .appendHeadlessEvent(
        { actor_id: actor, type, data: { turn_id: turn, stream_id: "generation:" + turn } },
        groupId,
      );

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18nReady;
    await i18n.changeLanguage("zh");
    useGroupStore.setState({
      selectedGroupId: groupId,
      chatByGroup: {},
      clearStreamingEventsForActor: vi.fn(),
    });
    useUIStore.setState({ notice: null, showNotice: vi.fn(), showError: vi.fn() });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<Fixture />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useGroupStore.setState(originalGroup, true);
    useUIStore.setState(originalUI, true);
  });

  it("sends one exact interrupt and waits for its terminal event without clearing another stream", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => reply(true));
    vi.stubGlobal("fetch", fetch);
    expect(button("peer").getAttribute("aria-label")).toContain("peer");
    await act(async () => {
      button("peer").click();
      button("peer").click();
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, request] = fetch.mock.calls[0];
    expect(path).toContain("/groups/test-group/actors/peer/headless/control");
    expect(JSON.parse(String(request?.body))).toEqual({
      action: "cancel_turn",
      generation: "generation",
      turn_id: "first",
    });
    expect(button("peer").disabled).toBe(true);
    expect(button("lead").disabled).toBe(false);
    await act(async () => {
      terminal("lead", "first");
      terminal("peer", "unrelated");
    });
    expect(useUIStore.getState().showNotice).not.toHaveBeenCalled();
    await act(async () => root.render(<Fixture turnId="next" />));
    expect(button("peer").disabled).toBe(false);
    await act(async () => terminal("peer", "first"));
    expect(useUIStore.getState().showNotice).toHaveBeenCalledWith({ message: "peer 本轮已停止" });
    expect(useGroupStore.getState().clearStreamingEventsForActor).not.toHaveBeenCalled();
    expect(button("peer").disabled).toBe(false);
  });

  it("does not report success or fall back to cancelling the latest turn after a stale click", async () => {
    const fetch = vi.fn(async () => reply(false));
    vi.stubGlobal("fetch", fetch);
    await act(async () => button("lead").click());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().showNotice).toHaveBeenCalledWith({ message: "lead 本轮已结束" });
    expect(button("lead").disabled).toBe(false);
    await act(async () => root.render(<Fixture readOnly />));
    expect(host.querySelector("[data-inline-live-stop]")).toBeNull();
  });

  it("honors a normal completion arriving before the interrupt receipt", async () => {
    vi.stubGlobal("fetch", async () => {
      terminal("lead", "first", "headless.turn.completed");
      return reply(true);
    });
    await act(async () => button("lead").click());
    expect(useUIStore.getState().showNotice).toHaveBeenCalledWith({ message: "lead 本轮已结束" });
    expect(button("lead").disabled).toBe(false);
  });

  it("allows retry after a missing confirmation and never reports a stop on request failure", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(reply(true)).mockRejectedValueOnce(new Error("offline")),
    );
    await act(async () => button("lead").click());
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(useUIStore.getState().showNotice).toHaveBeenCalledWith({
      message: "已请求 lead 停止，尚未收到确认",
    });
    expect(button("lead").disabled).toBe(false);
    await act(async () => button("lead").click());
    expect(useUIStore.getState().showError).toHaveBeenCalledOnce();
    expect(useUIStore.getState().showNotice).toHaveBeenCalledOnce();
    expect(button("lead").disabled).toBe(false);
  });
});
