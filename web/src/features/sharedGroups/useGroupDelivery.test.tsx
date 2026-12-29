// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { LedgerEvent } from "../../types";
import { readSharedStatus } from "./sharedGroupApi";
import { useFolderWaiting, useGroupDelivery, useGroupDeliveryTracker } from "./useGroupDelivery";

vi.mock("./sharedGroupApi", () => ({ readSharedStatus: vi.fn() }));
const read = vi.mocked(readSharedStatus);
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function status(seq: number | [a: number, b: number], waiting = 0, groupId = "g") {
  const [a, b] = typeof seq === "number" ? [seq, 1] : seq;
  const member = { name: "", owner: false, removed: false, seq: 1 };
  const group = {
    group_id: groupId,
    wire_group: "wire",
    handle: "me",
    shared: true,
    folder_waiting: waiting,
    members: [
      { ...member, handle: "me", owner: true },
      { ...member, handle: "a", received: { me: a } },
      { ...member, handle: "b", received: { me: b } },
    ],
  };
  return { ok: true as const, result: { groups: [group], addresses: [], joining: [] } };
}

function message(seq: number, to = ["user:a"]): LedgerEvent {
  return {
    kind: "chat.message",
    group_id: "g",
    by: "user",
    data: { to, sg: { author: "me", seq, wire_group: "wire" } },
  };
}

let root: Root;
let sent: ReturnType<typeof useGroupDeliveryTracker>;
const earlier = message(1);
const latest = message(2);
const pastRenders = vi.fn();
const latestRenders = vi.fn();
function Past() {
  pastRenders(useGroupDelivery(earlier));
  return null;
}
function Latest() {
  latestRenders(useGroupDelivery(latest), useFolderWaiting("g"));
  return null;
}
function Tracker({ group = "g", wire = "wire" }) {
  sent = useGroupDeliveryTracker(group, wire, "me");
  return (
    <>
      <Past />
      <Latest />
    </>
  );
}
const mount = (group?: string, wire?: string) =>
  act(async () => root.render(<Tracker group={group} wire={wire} />));
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  pastRenders.mockClear();
  latestRenders.mockClear();
  read.mockReset().mockResolvedValue(status(1));
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("coalesces sends without postponing the first check and stops as soon as the addressee confirms", async () => {
  await mount();
  expect(latestRenders).toHaveBeenLastCalledWith({ received: [], pending: ["a"] }, 0);
  const count = pastRenders.mock.calls.length;
  sent(latest);
  await advance(300);
  sent(message(3));
  read.mockResolvedValue(status(3, 2));
  await advance(99);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(latestRenders).toHaveBeenLastCalledWith({ received: ["a"], pending: [] }, 2);
  expect(pastRenders).toHaveBeenCalledTimes(count);
  await advance(4999);
  expect(read).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(3);
});

it("keeps checking the first addressee when the second device confirms first", async () => {
  await mount();
  sent(latest);
  await advance(80);
  sent(message(3, ["user:b"]));
  read.mockResolvedValueOnce(status([1, 3])).mockResolvedValue(status([2, 3]));
  await advance(320);
  expect(read).toHaveBeenCalledTimes(2);
  expect(latestRenders).toHaveBeenLastCalledWith({ received: [], pending: ["a"] }, 0);
  await advance(1100);
  expect(latestRenders).toHaveBeenLastCalledWith({ received: ["a"], pending: [] }, 0);
  await advance(1800);
  expect(read).toHaveBeenCalledTimes(3);
});

it("retains the highest required sequence per device across out-of-order sends", async () => {
  await mount();
  sent(message(4, ["main"]));
  sent(message(2, ["user:a"]));
  read.mockResolvedValueOnce(status([2, 4])).mockResolvedValue(status([4, 4]));
  await advance(1500);
  expect(read).toHaveBeenCalledTimes(3);
  await advance(1800);
  expect(read).toHaveBeenCalledTimes(3);
});

it("shares one bounded check schedule across overlapping sends to offline devices", async () => {
  await mount();
  sent(latest);
  await advance(500);
  sent(message(3, ["user:b"]));
  await advance(1100);
  sent(message(4));
  await advance(1700);
  expect(read).toHaveBeenCalledTimes(4);
  await advance(4999);
  expect(read).toHaveBeenCalledTimes(4);
});

it("combines broadcasts and directed messages before the first roster, dropping removed devices", async () => {
  let finish!: (result: ReturnType<typeof status>) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await mount();
  sent(message(2, ["main"]));
  sent(message(3, ["user:b"]));
  await act(async () => finish(status([1, 3])));
  const updated = status([1, 3]);
  updated.result.groups[0].members[1].removed = true;
  read.mockResolvedValue(updated);
  await advance(400);
  expect(read).toHaveBeenCalledTimes(2);
  expect(latestRenders).toHaveBeenLastCalledWith(null, 0);
  await advance(2900);
  expect(read).toHaveBeenCalledTimes(2);
});

it("limits fast checks for offline members and ignores other senders, shares and acknowledged targets", async () => {
  await mount();
  sent(earlier);
  sent(message(2, ["user:absent"]));
  sent({ ...latest, by: "peer" });
  sent({ ...latest, data: { ...latest.data, _optimistic: true } });
  sent({ ...latest, data: { sg: { author: "me", seq: 2, wire_group: "old" } } });
  sent({ ...latest, data: { sg: { author: "else", seq: 2, wire_group: "wire" } } });
  sent(message(0));
  await advance(1000);
  expect(read).toHaveBeenCalledTimes(1);
  sent(message(2, ["main"]));
  await advance(3300);
  expect(read).toHaveBeenCalledTimes(4);
  await advance(4999);
  expect(read).toHaveBeenCalledTimes(4);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(5);
});

it("serializes checks during a slow read and discards a response after switching groups", async () => {
  let finish!: (result: ReturnType<typeof status>) => void;
  const deferred = () =>
    new Promise<ReturnType<typeof status>>((resolve) => {
      finish = resolve;
    });
  read.mockImplementationOnce(deferred);
  await mount();
  sent(latest);
  await advance(2400);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => finish(status(1)));
  read.mockImplementationOnce(deferred);
  await advance(400);
  expect(read).toHaveBeenCalledTimes(2);
  read.mockResolvedValue(status(4, 0, "other"));
  await mount("other");
  await act(async () => finish(status(4)));
  expect(pastRenders).toHaveBeenLastCalledWith(null);
  sent(latest);
  await advance(2000);
  expect(read.mock.calls).toEqual([["g"], ["g"], ["other"]]);
});

it("pauses in the background, refreshes once on return and stops when access is disabled", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await mount();
  sent(latest);
  const visibility = async (value: boolean) => {
    hidden.mockReturnValue(value);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  await visibility(true);
  await advance(9000);
  expect(read).toHaveBeenCalledTimes(1);
  await visibility(false);
  expect(read).toHaveBeenCalledTimes(2);
  await mount("g", "");
  sent(latest);
  await advance(9000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(pastRenders).toHaveBeenLastCalledWith(null);
});

it("keeps verified receipts through transport loss but clears them on denied access", async () => {
  await mount();
  sent(latest);
  read.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK_ERROR", message: "offline" } });
  await advance(400);
  expect(pastRenders).toHaveBeenLastCalledWith({ received: ["a"], pending: [] });
  read.mockResolvedValueOnce({
    ok: false,
    error: { code: "forbidden", message: "denied", httpStatus: 403 },
  });
  await advance(5000);
  expect(pastRenders).toHaveBeenLastCalledWith(null);
});
