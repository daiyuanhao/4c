import { describe, expect, it } from "vite-plus/test";
import type { Actor, LedgerEvent } from "../../types";
import { resolveGroupCloneEligibility } from "./groupCloneEligibility";

function makeActor(overrides: Partial<Actor>): Actor {
  return {
    id: "dev",
    title: "dev",
    role: "peer",
    runtime: "codex",
    enabled: true,
    ...overrides,
  } as Actor;
}

function makeMessage(overrides: Partial<LedgerEvent> = {}): LedgerEvent {
  return {
    id: "ev-1",
    kind: "chat.message",
    by: "dev",
    ts: "2026-12-30T11:00:00Z",
    data: { text: "hello", to: ["user"] },
    ...overrides,
  };
}

describe("resolveGroupCloneEligibility", () => {
  const foreman = makeActor({
    id: "claude-1",
    title: "foreman",
    role: "foreman",
    runtime: "claude",
  });
  const design = makeActor({ id: "design", title: "design", role: "peer", runtime: "antigravity" });
  const webModel = makeActor({ id: "wm", title: "Web", role: "peer", runtime: "web_chatgpt" });
  const nativeActor = makeActor({
    id: "native-1",
    title: "Native",
    role: "peer",
    runtime: "codex",
    external_session_id: "ext-123",
  });
  const actors = [foreman, design, webModel, nativeActor];
  const remoteIds = new Set(["ethanai-dev"]);

  it("clones the message sender for a local structured actor message", () => {
    const res = resolveGroupCloneEligibility(makeMessage({ by: "design" }), actors, remoteIds);
    expect(res).toEqual({ allowed: true, targetActor: design });
  });

  it("clones the first concrete local recipient for a user message", () => {
    const res = resolveGroupCloneEligibility(
      makeMessage({ by: "user", data: { text: "hi", to: ["design", "claude-1"] } }),
      actors,
      remoteIds,
    );
    expect(res).toEqual({ allowed: true, targetActor: design });
  });

  it("falls back to local foreman when user message has no concrete recipient", () => {
    const res = resolveGroupCloneEligibility(
      makeMessage({ by: "user", data: { text: "hi", to: ["@all"] } }),
      actors,
      remoteIds,
    );
    expect(res).toEqual({ allowed: true, targetActor: foreman });
  });

  it("marks remote sender or user message addressed only to remote members as remote", () => {
    expect(
      resolveGroupCloneEligibility(makeMessage({ by: "ethanai-dev" }), actors, remoteIds),
    ).toEqual({ allowed: false, code: "remote" });

    expect(
      resolveGroupCloneEligibility(
        makeMessage({ by: "user", data: { text: "hi", to: ["ethanai-dev"] } }),
        actors,
        remoteIds,
      ),
    ).toEqual({ allowed: false, code: "remote" });
  });

  it("marks Web Model and external native session actors as unsupported", () => {
    expect(resolveGroupCloneEligibility(makeMessage({ by: "wm" }), actors, remoteIds)).toEqual({
      allowed: false,
      code: "unsupported",
    });

    expect(
      resolveGroupCloneEligibility(makeMessage({ by: "native-1" }), actors, remoteIds),
    ).toEqual({ allowed: false, code: "unsupported" });
  });

  it("returns null for non-chat or optimistic events", () => {
    expect(
      resolveGroupCloneEligibility(
        makeMessage({ data: { text: "hi", _optimistic: true } }),
        actors,
        remoteIds,
      ),
    ).toBeNull();
    expect(
      resolveGroupCloneEligibility(makeMessage({ kind: "actor.add" }), actors, remoteIds),
    ).toBeNull();
  });
});
