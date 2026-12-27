// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useGroupStore, useUIStore } from "../../stores";
import { EMPTY_CHAT_BUCKET } from "../../stores/groupStoreCore";
import type { Actor, HeadlessStreamEvent, LedgerEvent } from "../../types";
import { GroupTaskActivity } from "./GroupTaskActivity";
import { activeInputId, taskActivityLinks, useTaskActivityLinks } from "./useTaskActivityLinks";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const actor: Actor = {
  id: "dev",
  enabled: true,
  running: true,
  runner: "headless",
  effective_working_state: "working",
  effective_active_task_id: "turn-2",
};
const assigned = { title: "Work", status: "active", assignee: actor.id };
const tasks = [
  { ...assigned, id: "T1", claimedBy: actor.id },
  { ...assigned, id: "T2" },
  { ...assigned, id: "T3", waitingOn: "user" },
];

const first: LedgerEvent = {
  group_id: "g1",
  id: "m1",
  kind: "chat.message",
  data: { refs: [{ kind: "task_ref", task_id: "T1" }] },
};
const second: LedgerEvent = {
  group_id: "g1",
  id: "m2",
  kind: "chat.message",
  data: { text: "关于 T2：检查一下" },
};
const start: HeadlessStreamEvent = {
  id: "start",
  actor_id: "dev",
  group_id: "g1",
  type: "headless.turn.started",
  data: { turn_id: "turn-2", event_id: "m1" },
};

it("does not infer task activity from claims or unrelated turns", () => {
  const unbound = taskActivityLinks(tasks, [actor], new Map());
  expect([...unbound.values()].map((link) => link.linked)).toEqual([false, false]);
  const linked = taskActivityLinks(tasks, [actor], new Map([["dev", second]]));
  expect([...linked.keys()]).toEqual(["T2"]);
  expect(linked.get("T2")?.linked).toBe(true);
  expect(
    activeInputId("g1", actor, [{ ...start, data: { turn_id: "turn-1", event_id: "m1" } }]),
  ).toBe("");
  expect(activeInputId("other", actor, [start])).toBe("");
  expect(activeInputId("g1", actor, [start, { ...start, type: "headless.turn.completed" }])).toBe(
    "",
  );
});

it("keeps the read input across stream completion and stops at a newer turn", () => {
  const read = {
    ...start,
    type: "headless.turn.progress",
    data: { ...start.data, active_input_event_id: "m2" },
  };
  const done = { ...start, type: "headless.message.completed" };
  expect(activeInputId("g1", actor, [start, read, done])).toBe("m2");
  expect(activeInputId("g1", actor, [start, { ...start, data: { turn_id: "new" } }])).toBe("");
});

it("follows working, waiting, idle, and group switches without showing a running process as work", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const before = useGroupStore.getState();
  const ui = useUIStore.getState();
  function Row({ member }: { member: Actor }) {
    const link = useTaskActivityLinks("g1", tasks, [member]).get("T1");
    return link ? <GroupTaskActivity groupId="g1" activity={link} /> : null;
  }
  const render = async (member: Actor) => {
    await act(async () => root.render(<Row member={member} />));
    return host.querySelector("[data-task-activity]")?.getAttribute("data-task-activity");
  };
  try {
    useUIStore.setState({ sseStatus: "connected", headlessReadyGroupId: "g1" });
    useGroupStore.setState({
      selectedGroupId: "g1",
      groupContext: { agent_states: [{ id: "dev", hot: { active_task_id: "T1" } }] },
      chatByGroup: { g1: { ...EMPTY_CHAT_BUCKET, events: [first, second] } },
    });
    expect(await render(actor)).toBe("member");
    await act(async () => useGroupStore.getState().appendHeadlessEvent(start, "g1"));
    expect(await render(actor)).toBe("working");
    await act(async () => useUIStore.getState().setSSEStatus("disconnected"));
    expect(host.textContent).toBe("");
    await act(async () => useUIStore.setState({ headlessReadyGroupId: "" }));
    await act(async () => useUIStore.getState().setSSEStatus("connected"));
    expect(host.textContent).toBe("");
    await act(async () => useUIStore.setState({ headlessReadyGroupId: "g1" }));
    expect(await render(actor)).toBe("working");
    expect(await render({ ...actor, effective_active_task_id: "turn-3" })).toBe("member");
    for (const state of ["idle", "waiting", "stuck", "error"]) {
      expect(await render({ ...actor, effective_working_state: state })).toBeUndefined();
    }
    expect(await render({ ...actor, running: false })).toBeUndefined();
    expect(await render({ ...actor, runtime_confirmation_required: true })).toBeUndefined();
    expect(await render(actor)).toBe("working");
    // m2 is queued until an actual read changes the source, without a new turn.
    await act(async () =>
      useGroupStore
        .getState()
        .appendHeadlessEvent(
          {
            ...start,
            id: "read",
            type: "headless.turn.progress",
            data: { ...start.data, active_input_event_id: "m2" },
          },
          "g1",
        ),
    );
    expect(host.textContent).toBe("");
    await act(async () => useGroupStore.setState({ selectedGroupId: "g2" }));
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState(before);
    useUIStore.setState(ui);
  }
});
