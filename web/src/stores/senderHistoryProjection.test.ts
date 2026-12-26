import { describe, expect, it } from "vite-plus/test";
import type { LedgerEvent } from "../types";
import { projectSenderHistory, type SenderHistory } from "./senderHistoryProjection";

function makeHistory(overrides: Partial<SenderHistory> = {}): SenderHistory {
  return {
    key: "member:dev",
    senders: [],
    member: { id: "dev", role: "peer" },
    events: [
      {
        id: "msg-1",
        kind: "chat.message",
        by: "user",
        data: { text: "ping", to: ["dev"], message_mode: "send" },
      },
    ],
    messageRevision: 1,
    receiptRevision: 1,
    ...overrides,
  };
}

describe("projectSenderHistory runtime.delivery receipts", () => {
  it("bumps receiptRevision for runtime.delivery targeting a known message or current member", () => {
    const base = makeHistory();
    const forKnownMessage: LedgerEvent = {
      id: "dlv-1",
      kind: "runtime.delivery",
      data: { source_event_id: "msg-1", actor_id: "dev", state: "accepted" },
    };
    const nextKnown = projectSenderHistory(base, [forKnownMessage], []);
    expect(nextKnown.receiptRevision).toBe(2);

    const forMemberOtherMsg: LedgerEvent = {
      id: "dlv-2",
      kind: "runtime.delivery",
      data: { source_event_id: "msg-99", actor_id: "dev", state: "failed" },
    };
    const nextMember = projectSenderHistory(base, [forMemberOtherMsg], []);
    expect(nextMember.receiptRevision).toBe(2);
  });

  it("ignores runtime.delivery unrelated to the current member and known messages", () => {
    const base = makeHistory();
    const unrelated: LedgerEvent = {
      id: "dlv-3",
      kind: "runtime.delivery",
      data: { source_event_id: "msg-other", actor_id: "ios", state: "accepted" },
    };
    const next = projectSenderHistory(base, [unrelated], []);
    expect(next.receiptRevision).toBe(1);
  });
});
