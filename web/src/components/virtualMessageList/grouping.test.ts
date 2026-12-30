import { describe, expect, it } from "vite-plus/test";

import { collapseInternalAgentChatter } from "../../hooks/chat/chatInternalChatter";
import type { LedgerEvent } from "../../types";
import {
  computeMessageTurnDurations,
  getMessageRowGrouping,
  resolveMessageRowPaddingClass,
  shouldShowPreviewTimeDivider,
} from "./grouping";

function message(by: string, ts: string, data: Record<string, unknown> = {}): LedgerEvent {
  return {
    id: `${by}-${ts}`,
    kind: "chat.message",
    by,
    ts,
    data: { text: "Hello", to: ["user"], message_mode: "send", ...data },
  };
}

describe("message row grouping", () => {
  it("separates a change of sender, yours included", () => {
    const agent = message("claude", "2026-11-02T15:00:00Z");
    const user = message("user", "2026-11-02T15:00:30Z", { to: ["claude"] });
    expect(getMessageRowGrouping(agent, user).sameSender).toBe(false);
    expect(getMessageRowGrouping(user, agent).sameSender).toBe(false);
    expect(getMessageRowGrouping(user, { ...user, id: "u2" }).sameSender).toBe(true);
  });

  it("tells apart writers who share one relay sender", () => {
    const remote = (user: string, group = "g_remote") =>
      message("connect:i_remote", "2026-11-02T15:00:00Z", {
        source_platform: "cccc_connect",
        source_user_id: user,
        src_group_id: group,
      });
    expect(getMessageRowGrouping(remote("peer1"), remote("peer2")).sameSender).toBe(false);
    expect(getMessageRowGrouping(remote("peer1"), remote("peer1", "g_other")).sameSender).toBe(
      false,
    );
    expect(getMessageRowGrouping(remote("peer1"), remote("peer1"))).toEqual({
      collapseHeader: true,
      compactSpacing: true,
      sameSender: true,
    });

    const im = (user: string) =>
      message("user", "2026-11-02T15:00:00Z", {
        source_platform: "telegram",
        source_user_id: user,
      });
    expect(getMessageRowGrouping(im("staff-1"), im("staff-2")).sameSender).toBe(false);
    // An ID names its writer only on its own platform.
    const discord = message("user", "2026-11-02T15:00:00Z", {
      source_platform: "discord",
      source_user_id: "staff-1",
    });
    expect(getMessageRowGrouping(im("staff-1"), discord).sameSender).toBe(false);
    expect(getMessageRowGrouping(im("staff-1"), im("staff-1")).sameSender).toBe(true);

    // 相同 by（system 或桥接 ID）下仅 source_user_name / source_user_id / source_platform 不同时必须拆组
    const sysAlice = message("system", "2026-11-02T15:00:00Z", {
      source_platform: "dingtalk",
      source_user_name: "张三",
    });
    const sysBob = message("system", "2026-11-02T15:00:20Z", {
      source_platform: "dingtalk",
      source_user_name: "李四",
    });
    expect(getMessageRowGrouping(sysAlice, sysBob)).toEqual({
      collapseHeader: false,
      compactSpacing: false,
      sameSender: false,
    });
    expect(
      getMessageRowGrouping(sysAlice, { ...sysAlice, id: "sys-2", ts: "2026-11-02T15:00:30Z" }),
    ).toEqual({ collapseHeader: true, compactSpacing: true, sameSender: true });

    const bridgeA = message("dingtalk-bridge-9f3a", "2026-11-02T15:00:00Z", {
      source_platform: "dingtalk",
      source_user_id: "u1",
      source_user_name: "王五",
    });
    const bridgeB = message("dingtalk-bridge-9f3a", "2026-11-02T15:00:15Z", {
      source_platform: "dingtalk",
      source_user_id: "u2",
      source_user_name: "赵六",
    });
    const bridgeFeishu = message("dingtalk-bridge-9f3a", "2026-11-02T15:00:20Z", {
      source_platform: "feishu",
      source_user_id: "u1",
      source_user_name: "王五",
    });
    expect(getMessageRowGrouping(bridgeA, bridgeB).sameSender).toBe(false);
    expect(getMessageRowGrouping(bridgeA, bridgeFeishu).sameSender).toBe(false);
    expect(
      getMessageRowGrouping(bridgeA, { ...bridgeA, id: "bridge-2", ts: "2026-11-02T15:00:25Z" })
        .collapseHeader,
    ).toBe(true);

    // 本机网页 user 与 IM 转入 user 拆组
    const localUser = message("user", "2026-11-02T15:00:00Z", { to: ["dev"] });
    expect(getMessageRowGrouping(localUser, im("staff-1")).sameSender).toBe(false);
  });

  it("does not join a message to anything but a message", () => {
    const notice: LedgerEvent = { id: "n1", kind: "system.notify", by: "claude", data: {} };
    expect(
      getMessageRowGrouping(notice, message("claude", "2026-11-02T15:00:00Z")).sameSender,
    ).toBe(false);
    expect(getMessageRowGrouping(undefined, message("claude", "2026-11-02T15:00:00Z"))).toEqual({
      collapseHeader: false,
      compactSpacing: false,
      sameSender: false,
    });
  });

  it("shows preview time dividers on the first message and after >= 5 minute gaps", () => {
    const first = message("user", "2026-11-02T15:00:00Z");
    const withinFiveMin = message("claude", "2026-11-02T15:04:59Z");
    const afterFiveMin = message("user", "2026-11-02T15:09:59Z");
    const notice: LedgerEvent = {
      id: "n2",
      kind: "system.notify",
      by: "system",
      ts: "2026-11-02T15:20:00Z",
      data: {},
    };

    expect(shouldShowPreviewTimeDivider(undefined, first)).toBe(true);
    expect(shouldShowPreviewTimeDivider(first, withinFiveMin)).toBe(false);
    expect(shouldShowPreviewTimeDivider(withinFiveMin, afterFiveMin)).toBe(true);
    expect(shouldShowPreviewTimeDivider(first, notice)).toBe(false);
  });

  it("computes end-to-end turn elapsed durations from reply_to and adjacent user prompts", () => {
    const u1 = { ...message("user", "2026-11-02T15:00:00.000Z", { to: ["@foreman"] }), id: "u1" };
    const a1 = { ...message("claude", "2026-11-02T15:00:06.200Z", { reply_to: "u1" }), id: "a1" };
    // Second reply to the same user prompt measures incremental time from a1, not double-counting
    const a2 = { ...message("claude", "2026-11-02T15:01:18.200Z", { reply_to: "u1" }), id: "a2" };
    // PTY fallback without reply_to immediately following a user prompt
    const u2 = { ...message("user", "2026-11-02T15:05:00.000Z", { to: ["claude"] }), id: "u2" };
    const a3 = { ...message("claude", "2026-11-02T15:05:31.000Z"), id: "a3" };

    expect(computeMessageTurnDurations([u1, a1, a2, u2, a3])).toEqual([
      "",
      "6s",
      "1m 12s",
      "",
      "31s",
    ]);

    // Walks across folded _chatterGroup rows, ignores prompts addressed strictly to another actor, and skips cross-group relays
    const uToPeerA = {
      ...message("user", "2026-11-02T15:10:00.000Z", { to: ["peer-a"] }),
      id: "u-pa",
    };
    const foldedChatter = {
      id: "chatter-1",
      kind: "chat.message",
      by: "foreman",
      ts: "2026-11-02T15:10:05.000Z",
      data: {},
      _chatterGroup: {
        groupId: "cg-1",
        open: false,
        events: [
          {
            ...message("foreman", "2026-11-02T15:10:05.000Z", { to: ["peer-a"] }),
            id: "inner-dispatch",
          },
        ],
        senders: ["foreman"],
        recipients: ["peer-a"],
      },
    };
    const peerBUnrelated = { ...message("peer-b", "2026-11-02T15:10:12.000Z"), id: "pb-1" };
    const peerAReply = { ...message("peer-a", "2026-11-02T15:10:20.000Z"), id: "pa-1" };
    const peerAReplyInner = {
      ...message("peer-a", "2026-11-02T15:10:29.000Z", { reply_to: "inner-dispatch" }),
      id: "pa-2",
    };
    const crossGroupRelay = {
      ...message("claude", "2026-11-02T15:10:35.000Z", {
        reply_to: "u-pa",
        src_group_id: "g_other",
      }),
      id: "xg-1",
    };

    expect(
      computeMessageTurnDurations([
        uToPeerA,
        foldedChatter,
        peerBUnrelated,
        peerAReply,
        peerAReplyInner,
        crossGroupRelay,
      ]),
    ).toEqual(["", "", "", "20s", "24s", ""]);
  });

  it("keeps elapsed time on the same reply when internal chatter expands", () => {
    const prompt = message("user", "2026-11-02T15:00:00Z", { to: ["a"] });
    const events = Array.from({ length: 9 }, (_, index) =>
      message("a", `2026-11-02T15:00:0${index + 1}Z`, { to: ["b"] }),
    );
    const header = {
      ...message("a", "2026-11-02T15:00:09Z"),
      _chatterGroup: { groupId: "fold", open: false, events, senders: ["a"], recipients: ["b"] },
    };
    const reply = message("a", "2026-11-02T15:00:20Z");
    const direct = message("b", "2026-11-02T15:00:25Z", { reply_to: events[0].id });
    for (const open of [false, true]) {
      const members = open
        ? events.map((event, index) => ({
            ...event,
            _chatterMember: { key: String(index), open: index === 0 },
          }))
        : [];
      const rows = [
        prompt,
        { ...header, _chatterGroup: { ...header._chatterGroup, open } },
        ...members,
        reply,
        direct,
      ];
      expect(computeMessageTurnDurations(rows)).toEqual([
        "",
        "",
        ...members.map(() => ""),
        "20s",
        "24s",
      ]);
    }
  });

  it("does not borrow another prompt's time for a missing reply target", () => {
    const prompt = message("user", "2026-11-02T15:00:00Z", { to: ["a"] });
    const reply = message("a", "2026-11-02T15:00:20Z", { reply_to: "outside-the-window" });
    expect(computeMessageTurnDurations([prompt, reply])).toEqual(["", ""]);
  });

  it("treats shared human messages as prompts, never agent replies", () => {
    const prompt = message("user", "2026-11-02T15:00:00Z", { to: ["@all"] });
    const human = message("user:alice", "2026-11-02T15:00:12Z", { reply_to: prompt.id, to: ["a"] });
    const reply = message("a", "2026-11-02T15:00:20Z");
    expect(computeMessageTurnDurations([prompt, human, reply])).toEqual(["", "", "8s"]);
  });
});

describe("shouldShowPreviewTimeDivider", () => {
  it("never inserts a centered time divider above expanded chatter members", () => {
    const header = {
      ...message("a", "2026-11-02T19:54:00Z"),
      _chatterGroup: {
        groupId: "chatter:m1",
        open: true,
        events: [message("a", "2026-11-02T19:35:00Z")],
        senders: ["a"],
        recipients: ["b"],
      },
    };
    const expandedMember = {
      ...message("a", "2026-11-02T19:35:00Z"),
      _chatterMember: { key: "detail:m1", open: true },
    };
    expect(shouldShowPreviewTimeDivider(header, expandedMember)).toBe(false);
    expect(shouldShowPreviewTimeDivider(undefined, expandedMember)).toBe(false);
  });
});

describe("resolveMessageRowPaddingClass", () => {
  it("gives trailing collapsed rows 12px (!pb-3), trailing expanded rows 16px (!pb-4), and keeps inner fold rows flush (!pb-0)", () => {
    const events: LedgerEvent[] = [
      {
        ...message("claude-1", "2026-12-29T05:20:00Z", {
          to: ["ethanai-developer"],
          text: "first",
        }),
        id: "m1",
        group_id: "g_local",
      },
      {
        ...message("ethanai-developer", "2026-12-29T05:20:05Z", {
          to: ["claude-1"],
          text: "second",
        }),
        id: "m2",
        group_id: "g_local",
      },
      {
        ...message("user", "2026-12-29T05:20:10Z", { to: ["ethanai-developer"], text: "hello" }),
        id: "u1",
        group_id: "g_local",
      },
      {
        ...message("ethanai-developer", "2026-12-29T05:20:15Z", { to: ["claude-1"], text: "solo" }),
        id: "s1",
        group_id: "g_local",
      },
    ];

    // 1. 多条折叠收起态 + 普通主对话 + 单条折叠收起态
    const collapsed = collapseInternalAgentChatter(events, { enabled: true });
    expect(collapsed).toHaveLength(3);
    expect(resolveMessageRowPaddingClass(collapsed[0], false)).toBe("!pb-3");
    expect(resolveMessageRowPaddingClass(collapsed[1], false)).toBe("pb-4");
    expect(resolveMessageRowPaddingClass(collapsed[1], true)).toBe("pb-2");
    expect(resolveMessageRowPaddingClass(collapsed[2], false)).toBe("!pb-3");

    // 2. 多条折叠展开（非末条展开，末条仍收起）+ 单条折叠展开
    const groupOpenInnerExpanded = collapseInternalAgentChatter(events, {
      enabled: true,
      choices: new Map([
        ["chatter:m1", true],
        ["detail:m1", true],
        ["detail:s1", true],
      ]),
    });
    expect(groupOpenInnerExpanded).toHaveLength(5);
    expect(resolveMessageRowPaddingClass(groupOpenInnerExpanded[0], false)).toBe("!pb-0");
    expect(resolveMessageRowPaddingClass(groupOpenInnerExpanded[1], false)).toBe("!pb-0");
    expect(resolveMessageRowPaddingClass(groupOpenInnerExpanded[2], false)).toBe("!pb-3");
    expect(resolveMessageRowPaddingClass(groupOpenInnerExpanded[3], false)).toBe("pb-4");
    expect(resolveMessageRowPaddingClass(groupOpenInnerExpanded[4], false)).toBe("!pb-4");

    // 3. 多条折叠展开且末条子行也展开：末条段末升级为 16px (!pb-4)
    const lastMemberExpanded = collapseInternalAgentChatter(events, {
      enabled: true,
      choices: new Map([
        ["chatter:m1", true],
        ["detail:m2", true],
      ]),
    });
    expect(resolveMessageRowPaddingClass(lastMemberExpanded[0], false)).toBe("!pb-0");
    expect(resolveMessageRowPaddingClass(lastMemberExpanded[1], false)).toBe("!pb-0");
    expect(resolveMessageRowPaddingClass(lastMemberExpanded[2], false)).toBe("!pb-4");

    // 4. 超大折叠段的渐进加载行属于段内行：保持 !pb-0 且不插时间分隔线
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...message(
        i % 2 === 0 ? "claude-1" : "ethanai-developer",
        `2026-12-29T05:20:${String(i).padStart(2, "0")}Z`,
        { to: [i % 2 === 0 ? "ethanai-developer" : "claude-1"], text: `m${i + 1}` },
      ),
      id: `big${i + 1}`,
      group_id: "g_local",
    }));
    const expandedBig = collapseInternalAgentChatter(many, {
      enabled: true,
      choices: new Map([["chatter:big1", true]]),
    });
    expect(expandedBig[1]._chatterMore).toBeDefined();
    expect(resolveMessageRowPaddingClass(expandedBig[1], false)).toBe("!pb-0");
    expect(shouldShowPreviewTimeDivider(expandedBig[0], expandedBig[1])).toBe(false);
  });
});
