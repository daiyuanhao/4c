// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vite-plus/test";

const api = vi.hoisted(() => ({ fetchGroups: vi.fn(), saveGroupLayout: vi.fn() }));
vi.mock("../services/api", async (original) => ({
  ...(await original<typeof import("../services/api")>()),
  ...api,
}));

import { useGroupStore } from "./useGroupStore";
import { useUIStore } from "./useUIStore";

const groups = ["a", "b", "c"].map((group_id) => ({ group_id, title: group_id }));
const answer = (group_layout?: object | null) => ({ ok: true, result: { groups, group_layout } });
const saved = (order: string[], archived: string[] = []) => ({
  ok: true,
  result: { group_layout: { order, archived } },
});
const store = () => useGroupStore.getState();
const refresh = async (layout?: object | null) => {
  api.fetchGroups.mockResolvedValueOnce(answer(layout));
  await store().refreshGroups();
};

beforeEach(() => {
  api.fetchGroups.mockReset();
  api.saveGroupLayout.mockReset();
  useUIStore.setState({ errorMsg: "" });
  useGroupStore.setState({
    groups: [],
    groupOrder: ["c", "a", "b"],
    archivedGroupIds: [],
    selectedGroupId: "a",
  });
});

it("shows the order saved on the CCCC instead of this browser's own", async () => {
  await refresh({ order: ["b", "c", "a"], archived: ["a"] });
  expect(store().groupOrder).toEqual(["b", "c", "a"]);
  expect(store().archivedGroupIds).toEqual(["a"]);
  expect(api.saveGroupLayout).not.toHaveBeenCalled();
});

it("carries this browser's order over once, and yields to one saved first", async () => {
  api.saveGroupLayout.mockResolvedValueOnce(saved(["b", "a", "c"]));
  await refresh(null);
  expect(api.saveGroupLayout).toHaveBeenCalledWith({
    order: ["c", "a", "b"],
    archived: [],
    only_if_unset: true,
  });
  await vi.waitFor(() => expect(store().groupOrder).toEqual(["b", "a", "c"]));
});

it("does not carry over an order nobody arranged", async () => {
  useGroupStore.setState({ groupOrder: [] });
  await refresh(null);
  expect(api.saveGroupLayout).not.toHaveBeenCalled();
});

it("keeps the order in this browser when the access may not share it", async () => {
  await refresh();
  store().reorderGroupsInSection("working", 0, 2);
  expect(store().groupOrder).toEqual(["a", "b", "c"]);
  expect(api.saveGroupLayout).not.toHaveBeenCalled();
});

it("holds a dragged order while it is saved, then returns to the saved one on failure", async () => {
  await refresh({ order: ["a", "b", "c"], archived: [] });
  let finish: (value: unknown) => void = () => {};
  api.saveGroupLayout.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  store().reorderGroupsInSection("working", 0, 2);
  // A list read before the save ends still carries the old order.
  await refresh({ order: ["a", "b", "c"], archived: [] });
  expect(store().groupOrder).toEqual(["b", "c", "a"]);

  finish({ ok: false, error: { code: "io", message: "disk" } });
  await vi.waitFor(() => expect(store().groupOrder).toEqual(["a", "b", "c"]));
  expect(useUIStore.getState().errorMsg).not.toBe("");
});
