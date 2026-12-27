// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useGroupStore } from "../../stores";
import type { Actor } from "../../types";
import { GroupTaskActivity } from "./GroupTaskActivity";
import { taskActivityLinks, useTaskActivityLinks } from "./useTaskActivityLinks";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const actor: Actor = {
  id: "dev",
  enabled: true,
  running: true,
  runner: "headless",
  effective_working_state: "working",
};
const assigned = { title: "Work", status: "active", assignee: actor.id };
const tasks = [
  { ...assigned, id: "T1", claimedBy: actor.id },
  { ...assigned, id: "T2" },
  { ...assigned, id: "T3", waitingOn: "user" },
];

it("prefers a matching task report, keeps unrelated rows quiet and treats ambiguous claims as member activity", () => {
  const linked = taskActivityLinks(tasks, [actor], []);
  expect([...linked.keys()]).toEqual(["T1"]);
  expect(linked.get("T1")?.linked).toBe(true);
  const reported = taskActivityLinks(
    tasks,
    [actor],
    [{ id: "dev", hot: { active_task_id: "t2" } }],
  );
  expect([...reported.keys()]).toEqual(["T2"]);
  const ambiguous = taskActivityLinks(
    tasks.map((task) => ({ ...task, claimedBy: "dev" })),
    [actor],
    [],
  );
  expect([...ambiguous.values()].map((link) => link.linked)).toEqual([false, false]);
  expect(taskActivityLinks(tasks, [], []).size).toBe(0);
});

it("follows working, waiting, idle, and group switches without showing a running process as work", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const before = useGroupStore.getState();
  function Row({ member }: { member: Actor }) {
    const link = useTaskActivityLinks("g1", tasks, [member]).get("T1");
    return link ? <GroupTaskActivity groupId="g1" activity={link} /> : null;
  }
  const render = async (member: Actor) => {
    await act(async () => root.render(<Row member={member} />));
    return host.querySelector("[data-task-activity]")?.getAttribute("data-task-activity");
  };
  try {
    useGroupStore.setState({ selectedGroupId: "g1", groupContext: null });
    expect(await render(actor)).toBe("working");
    for (const state of ["idle", "waiting", "stuck", "error"]) {
      expect(await render({ ...actor, effective_working_state: state })).toBeUndefined();
    }
    expect(await render({ ...actor, running: false })).toBeUndefined();
    expect(await render({ ...actor, runtime_confirmation_required: true })).toBeUndefined();
    expect(await render(actor)).toBe("working");
    await act(async () => useGroupStore.setState({ selectedGroupId: "g2" }));
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState(before);
  }
});
