import { describe, expect, it } from "vite-plus/test";
import type { LedgerEvent } from "../types";
import {
  isAdjacentReply,
  shouldSuppressDirectRoute,
  wasAtEndBeforeResize,
} from "./virtualMessageListHelpers";

describe("shouldSuppressDirectRoute", () => {
  const userToDesign: LedgerEvent = {
    id: "m1",
    kind: "chat.message",
    by: "user",
    ts: "2026-12-25T10:00:00Z",
    data: { text: "hello", to: ["design"] },
  };
  const sharedUserToDesign: LedgerEvent = {
    id: "m2",
    kind: "chat.message",
    by: "user:alice",
    ts: "2026-12-25T10:00:01Z",
    data: { text: "hello", to: ["design"] },
  };
  const userToAll: LedgerEvent = {
    id: "m3",
    kind: "chat.message",
    by: "user",
    ts: "2026-12-25T10:00:02Z",
    data: { text: "everyone", to: ["@all"] },
  };
  const designToUser: LedgerEvent = {
    id: "m4",
    kind: "chat.message",
    by: "design",
    ts: "2026-12-25T10:00:03Z",
    data: { text: "hi", to: ["user"] },
  };

  it("keeps You -> member in multi-member Messages tab and hides it in that member's 1v1 tab", () => {
    expect(shouldSuppressDirectRoute(userToDesign, 3, null)).toBe(false);
    expect(shouldSuppressDirectRoute(userToDesign, 3, "design")).toBe(true);
    expect(shouldSuppressDirectRoute(userToDesign, 3, "dev")).toBe(false);

    expect(shouldSuppressDirectRoute(sharedUserToDesign, 3, null)).toBe(false);
    expect(shouldSuppressDirectRoute(sharedUserToDesign, 3, "design")).toBe(true);

    expect(shouldSuppressDirectRoute(userToAll, 3, "design")).toBe(false);
    expect(shouldSuppressDirectRoute(designToUser, 3, null)).toBe(true);
    expect(shouldSuppressDirectRoute(designToUser, 3, "design")).toBe(true);
  });

  it("detects adjacent replies", () => {
    const reply: LedgerEvent = {
      id: "m5",
      kind: "chat.message",
      by: "design",
      ts: "2026-12-25T10:00:04Z",
      data: { text: "ok", reply_to: "m1" },
    };
    expect(isAdjacentReply(userToDesign, reply)).toBe(true);
    expect(isAdjacentReply(userToAll, reply)).toBe(false);
  });
});

describe("wasAtEndBeforeResize", () => {
  const before = { height: 600, contentHeight: 1600 };

  it("keeps the end when a message arrives or the composer grows", () => {
    expect(wasAtEndBeforeResize({ ...before, scrollTop: 1000, end: 1220 })).toBe(true);
    expect(wasAtEndBeforeResize({ ...before, scrollTop: 1000, end: 1057 })).toBe(true);
  });

  it("keeps the end when a sent draft makes the page taller", () => {
    // The browser first pulls the offset back to the new, nearer end.
    expect(wasAtEndBeforeResize({ ...before, scrollTop: 943, end: 943 })).toBe(true);
  });

  it("leaves a reader who is further up in place", () => {
    expect(wasAtEndBeforeResize({ ...before, scrollTop: 900, end: 1220 })).toBe(false);
    expect(wasAtEndBeforeResize({ ...before, scrollTop: 0, end: 943 })).toBe(false);
  });

  it("starts at the end of a list that did not fill the page", () => {
    expect(wasAtEndBeforeResize({ height: 600, contentHeight: 400, scrollTop: 0, end: 90 })).toBe(
      true,
    );
  });
});
