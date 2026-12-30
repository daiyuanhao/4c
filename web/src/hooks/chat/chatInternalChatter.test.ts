import { describe, expect, it } from "vite-plus/test";
import type { LedgerEvent } from "../../types";
import {
  CHATTER_TOPIC_GAP_MS,
  chatterFoldKind,
  chatterSender,
  collapseInternalAgentChatter,
  findChatterGroupIdForEvent,
  formatInternalChatterParticipants,
  formatInternalChatterTooltip,
  isInternalAgentChatter,
  summarizeInternalChatter,
} from "./chatInternalChatter";

function msg(
  id: string,
  by: string,
  to: string[],
  extra?: Partial<LedgerEvent> & { dataExtra?: Record<string, unknown> },
): LedgerEvent {
  return {
    id,
    ts: `2026-12-23T11:00:0${id.slice(-1)}Z`,
    kind: "chat.message",
    group_id: "g1",
    by,
    data: { text: `msg ${id}`, to, ...(extra?.dataExtra ?? {}) },
    ...extra,
  };
}

describe("chatInternalChatter", () => {
  it("classifies pure agent-to-agent messages as internal chatter and keeps user/broadcast/question messages visible", () => {
    expect(isInternalAgentChatter(msg("1", "claude-1", ["design"]))).toBe(true);
    expect(isInternalAgentChatter(msg("2", "design", ["claude-1", "agy"]))).toBe(true);
    expect(isInternalAgentChatter(msg("3", "user", ["claude-1"]))).toBe(false);
    expect(isInternalAgentChatter(msg("4", "design", ["user"]))).toBe(false);
    expect(isInternalAgentChatter(msg("5", "design", ["@user"]))).toBe(false);
    expect(isInternalAgentChatter(msg("6", "claude-1", ["@all"]))).toBe(false);
    expect(isInternalAgentChatter(msg("7", "claude-1", []))).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("8", "claude-1", ["design"], { dataExtra: { question: { v: 1, prompt: "pick one" } } }),
      ),
    ).toBe(false);
    expect(isInternalAgentChatter(msg("9", "claude-1", ["design"], { _streaming: true }))).toBe(
      false,
    );
    // 纯 Agent 跨群/跨设备互发纳入内部协作折叠，避免刷屏主聊天流。
    expect(
      isInternalAgentChatter(
        msg("10", "claude-1", ["tibo"], {
          dataExtra: { dst_group_id: "g2", dst_group_title: "Dispatch", dst_to: ["tibo"] },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("11", "connect:12D3KooWJ88grhDGasQ6CHSBhYzzz", ["waterbang"], {
          dataExtra: {
            source_platform: "cccc_connect",
            source_user_id: "tibo",
            src_instance_id: "inst-2",
            src_group_id: "g_dispatch",
            src_group_title: "Dispatch",
            connect_message: { sender: { id: "tibo", generation: "1" } },
          },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("12", "group_bridge:g_other", ["waterbang"], {
          dataExtra: { src_group_id: "g_other", source_platform: "group_bridge_session" },
        }),
      ),
    ).toBe(true);
    expect(isInternalAgentChatter(msg("13", "g2::worker", ["claude-1"]))).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("14", "claude-1", ["design"], { dataExtra: { dst_instance_id: "inst-remote" } }),
      ),
    ).toBe(true);
    // 跨组发送源记录后端固定写 to=["user"] 占位，实际收件人在 dst_to；纯 Agent 目标应纳入折叠，
    // 而目标含 user/@all 或由人类发出、或外部 IM 平台（如钉钉）仍保持展开。
    expect(
      isInternalAgentChatter(
        msg("14b", "claude-1", ["user"], {
          dataExtra: { dst_group_id: "g2", dst_to: ["tibo"], dst_message_mode: "mail" },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("14b2", "claude-1", ["user"], { dataExtra: { dst_group_id: "g2", dst_to: ["user"] } }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("14c", "claude-1", ["tibo"], { dataExtra: { dst_group_id: "g2", dst_to: ["@all"] } }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("14d", "user", ["tibo"], { dataExtra: { dst_group_id: "g2", dst_to: ["tibo"] } }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("14e", "connect:12D3KooWJ88grhDGasQ6CHSBhYzzz", ["waterbang"], {
          dataExtra: {
            source_platform: "cccc_connect",
            source_user_id: "user",
            src_instance_id: "inst-2",
            src_group_id: "g_dispatch",
            connect_message: { sender: { id: "user" } },
          },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("14f", "connect:12D3KooWJ88grhDGasQ6CHSBhYzzz", ["user"], {
          dataExtra: {
            source_platform: "cccc_connect",
            source_user_id: "develop",
            src_instance_id: "inst-2",
            src_group_id: "g_dispatch",
            connect_message: { sender: { id: "develop" } },
          },
        }),
      ),
    ).toBe(false);
    // 共享工作组（sg）中：真人发言、公屏群聊（group_chat）、发给本人或 @all 一律保持展开；
    // 纯 Agent 互发以及 Agent 发给其他真人的非本人旁路汇报纳入折叠。
    expect(
      isInternalAgentChatter(
        msg("15a", "user:mumudemacb", ["mumu-agent"], {
          dataExtra: { sg: { author: "mumudemacb", seq: 1, wire_group: "g_shared" } },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("15b", "mumu-agent", ["dev-expert"], {
          dataExtra: {
            group_chat: true,
            sg: { author: "mumudemacb", seq: 2, wire_group: "g_shared" },
          },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("15c", "mumu-agent", ["user"], {
          dataExtra: { sg: { author: "mumudemacb", seq: 3, wire_group: "g_shared" } },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("15d", "mumu-agent", ["@all"], {
          dataExtra: { sg: { author: "mumudemacb", seq: 4, wire_group: "g_shared" } },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("15e", "mumu-agent", ["dev-expert"], {
          dataExtra: { sg: { author: "mumudemacb", seq: 5, wire_group: "g_shared" } },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("15f", "mumu-agent", ["user:mumudemacb"], {
          dataExtra: { sg: { author: "mumudemacb", seq: 6, wire_group: "g_shared" } },
        }),
      ),
    ).toBe(true);
    // 外部平台/派单网关（如 dispatch / dingtalk bridge）发给 Agent 的输入默认纳入折叠；
    // 若明确发给 user/@all 或为共享群公屏群聊仍保持展开。
    expect(
      isInternalAgentChatter(
        msg("16", "remote-user", ["claude-1"], { dataExtra: { source_platform: "dingtalk" } }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("16b", "user", ["@foreman"], {
          dataExtra: { source_platform: "dispatch", source_user_name: "Orca · Dispatch" },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("16c", "dingtalk-bridge-1febc5", ["@foreman"], {
          dataExtra: { source_platform: "dingtalk" },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("16d", "user", [], {
          dataExtra: { source_platform: "dispatch", source_user_name: "Orca · Dispatch" },
        }),
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("16e", "user", ["user"], {
          dataExtra: { source_platform: "dispatch", source_user_name: "Orca · Dispatch" },
        }),
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("16f", "user", ["@all"], {
          dataExtra: { source_platform: "dingtalk", source_user_name: "Ethan" },
        }),
      ),
    ).toBe(false);
  });

  it("folds shared-group sideband agent segments with readable shared participant names", () => {
    const events = [
      msg("s1", "user:mumudemacb", ["mumu-agent"], {
        dataExtra: {
          text: "请部署阶段 1",
          sg: { author: "mumudemacb", seq: 1, wire_group: "g_shared" },
        },
      }),
      msg("s2", "mumudemacb-fd490571", ["dev-expert"], {
        dataExtra: {
          sender_title: "木木",
          text: "阶段 1 已通，待发 tools/list schema",
          refs: [{ kind: "task_ref", task_id: "T007" }],
          sg: { author: "mumudemacb", seq: 2, wire_group: "g_shared" },
        },
      }),
      msg("s3", "mumudemacb-fd490571", ["user:mumudemacb"], {
        dataExtra: {
          sender_title: "木木",
          text: "请完成一次本人钉钉授权",
          refs: [{ kind: "task_ref", task_id: "T007", title: "创建海坤智能体" }],
          sg: { author: "mumudemacb", seq: 3, wire_group: "g_shared" },
        },
      }),
    ];
    const collapsed = collapseInternalAgentChatter(events, { enabled: true });
    expect(collapsed).toHaveLength(2);
    expect(collapsed[0].id).toBe("s1");
    const meta = collapsed[1]._chatterGroup!;
    expect(meta.hasSharedGroup).toBe(true);
    expect(meta.events.map((e) => e.id)).toEqual(["s2", "s3"]);

    const sharedNames = new Map([
      ["dev-expert", "开发专家"],
      ["user:mumudemacb", "mumudeMacBook-Air.local"],
    ]);
    // 即使名字表缺失远端 Agent，仍通过 sender_title 兜底展示「木木」而非裸 ID
    expect(formatInternalChatterParticipants(meta, sharedNames)).toBe(
      "木木 → 开发专家、mumudeMacBook-Air.local",
    );
    expect(summarizeInternalChatter(meta)).toBe("T007 · 创建海坤智能体");
  });

  it("tags cross-group agent segments with readable cross-group participant labels", () => {
    const events = [
      msg("c1", "waterbang", ["user"], {
        dataExtra: {
          dst_group_id: "g_dispatch",
          dst_instance_id: "inst-2",
          dst_group_title: "Dispatch",
          dst_to: ["tibo"],
          dst_message_mode: "mail",
          text: "!416 已全部修齐",
        },
      }),
      msg("c2", "connect:12D3KooW", ["waterbang"], {
        dataExtra: {
          message_mode: "mail",
          source_platform: "cccc_connect",
          source_user_id: "tibo",
          src_instance_id: "inst-2",
          src_group_id: "g_dispatch",
          src_group_title: "Dispatch",
          connect_message: { sender: { id: "tibo", title: "tibo" } },
          text: "增量二审通过",
        },
      }),
    ];
    const collapsed = collapseInternalAgentChatter(events, { enabled: true });
    expect(collapsed).toHaveLength(1);
    const meta = collapsed[0]._chatterGroup!;
    expect(meta.hasCrossGroup).toBe(true);
    expect(formatInternalChatterParticipants(meta, new Map())).toBe("waterbang ↔ Dispatch · tibo");
  });

  it("matches MessageBubble cross-group sender labels using groupLabelById and sender_title", () => {
    const events = [
      msg("x1", "developer", ["user"], {
        dataExtra: {
          dst_group_id: "g_270b888bc63e",
          dst_to: ["developer"],
          dst_message_mode: "mail",
          text: "查过了，d2f 没受影响",
        },
      }),
      msg("x2", "g_270b888bc63e::developer", ["developer"], {
        dataExtra: {
          message_mode: "mail",
          src_group_id: "g_270b888bc63e",
          sender_title: "网关开发",
          sender_runtime: "claude",
          text: "敏感字段的新规则已合入网关的 develop",
        },
      }),
    ];
    const collapsed = collapseInternalAgentChatter(events, { enabled: true });
    const meta = collapsed[0]._chatterGroup!;
    const names = new Map([["developer", "d2f 开发"]]);
    const groupLabelById = { g_270b888bc63e: "approval-gateway" };

    expect(chatterSender(events[1], names, groupLabelById)).toBe("approval-gateway::网关开发");
    expect(formatInternalChatterParticipants(meta, names, "、", groupLabelById)).toBe(
      "d2f 开发 ↔ approval-gateway::网关开发",
    );
    expect(formatInternalChatterTooltip(meta, names, "、", groupLabelById)).toBe(
      "d2f 开发 → approval-gateway::网关开发\napproval-gateway::网关开发 → d2f 开发",
    );
  });

  it("separates distinct external, cross-Group, and Connect channels while merging same-channel chatter", () => {
    const local = { message_mode: "send" };
    const remote = {
      dst_group_id: "other",
      dst_to: ["reviewer"],
      message_mode: "send",
      dst_message_mode: "mail",
    };
    const connect = { ...remote, dst_instance_id: "host-1" };
    const external = {
      source_platform: "dispatch",
      source_user_name: "Orca · Dispatch",
      text: "From: Orca · Dispatch",
    };
    const entries = [
      local,
      { sg: { wire_group: "room-1" } },
      { sg: { wire_group: "room-2" } },
      external,
      remote,
      { ...remote, dst_group_id: "another" },
      connect,
      { ...connect, dst_instance_id: "host-2" },
    ].map((dataExtra, i) => msg(String(i), "agent", ["peer"], { dataExtra }));

    const rows = collapseInternalAgentChatter(entries, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:0", "3", "4", "5", "6", "7"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["0", "1", "2"]);
    expect(rows[0]._chatterGroup?.hasSharedGroup).toBe(true);
    expect(rows[0]._chatterGroup?.hasCrossGroup).toBe(false);
    // 不同外部/跨群通道各自独立单层折叠，不与本群对话混在一起
    expect(rows[1]._chatterMember).toEqual({ key: "detail:3", open: false, solo: true });
    expect(rows[2]._chatterMember).toEqual({ key: "detail:4", open: false, solo: true });
    expect(rows[5]._chatterMember).toEqual({ key: "detail:7", open: false, solo: true });
  });

  it("groups interleaved local chatter and external bridge/dispatch inputs into separate topic folds ordered by latest activity", () => {
    const events = [
      msg("m1", "developer", ["助手-2"], { dataExtra: { text: "Thank you for T-5548" } }),
      msg("m2", "dingtalk-bridge-949404", ["@foreman"], {
        dataExtra: { source_platform: "dispatch", text: "From: Orca · Dispatch" },
      }),
      msg("m3", "助手-2", ["developer"], { dataExtra: { text: "Started T-5764 follow-up" } }),
      msg("m4", "dingtalk-bridge-949404", ["@foreman"], {
        dataExtra: { source_platform: "dispatch", text: "From: Orca · Dispatch" },
      }),
      msg("m5", "developer", ["助手-2"], { dataExtra: { text: "PASS — 3/3 passed" } }),
      msg("u1", "user", ["developer"], { dataExtra: { text: "Looks good" } }),
      msg("m6", "dingtalk-bridge-949404", ["@foreman"], {
        dataExtra: { source_platform: "dispatch", text: "From: Orca · Dispatch" },
      }),
      msg("m7", "助手-2", ["developer"], { dataExtra: { text: "All three OK" } }),
    ];

    const rows = collapseInternalAgentChatter(events, { enabled: true });
    // 同旁路区内交错的两条线索各自聚合（按末条原始顺序：dispatch 末条在 m4，developer↔助手-2 末条在 m5）
    expect(rows.map((row) => row.id)).toEqual(["chatter:m2", "chatter:m1", "u1", "m6", "m7"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["m2", "m4"]);
    expect(rows[1]._chatterGroup?.events.map((e) => e.id)).toEqual(["m1", "m3", "m5"]);
    expect(rows[1]._chatterGroup?.senders).toEqual(["developer", "助手-2"]);
    expect(rows[3]._chatterMember).toEqual({ key: "detail:m6", open: false, solo: true });
    expect(rows[4]._chatterMember).toEqual({ key: "detail:m7", open: false, solo: true });
  });

  it("folds incomplete Connect sources together with adjacent foldable chatter without leaving them expanded", () => {
    const foreign = { source_platform: "cccc_connect", source_user_id: "dev" };
    const messages = [
      msg("a", "dev", ["lead"]),
      msg("b", "dev", ["lead"], { dataExtra: foreign }),
      msg("c", "dev", ["lead"], { dataExtra: foreign }),
    ];
    const rows = collapseInternalAgentChatter(messages, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:a"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(rows[0]._chatterGroup?.hasCrossGroup).toBe(true);
  });

  it("folds external dispatch and bridge inputs by default with readable sender names", () => {
    const events = [
      msg("x1", "dingtalk-bridge-1febc5", ["@foreman"], {
        dataExtra: { text: "[DingTalk | 数字员工] 发布机已恢复" },
      }),
      msg("x2", "user", ["@foreman"], {
        dataExtra: {
          source_platform: "dispatch",
          source_user_name: "Orca · Dispatch",
          text: "The main bot assigned platform item hub-intervene-3365 (T-5545) to you",
        },
      }),
      msg("x3", "user", ["@foreman"], { dataExtra: { text: "普通人工输入不应折叠" } }),
      msg("x4", "user", ["@foreman"], {
        dataExtra: {
          source_platform: "dispatch",
          source_user_name: "Orca · Dispatch",
          text: "Solo external dispatch input",
        },
      }),
    ];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    // 不同来源的外部通道各自成单条折叠，不把钉钉桥和 Orca Dispatch 混进同一个折叠头
    expect(rows.map((row) => row.id)).toEqual(["x1", "x2", "x3", "x4"]);
    expect(rows[0]._chatterMember).toEqual({ key: "detail:x1", open: false, solo: true });
    expect(rows[1]._chatterMember).toEqual({ key: "detail:x2", open: false, solo: true });
    expect(rows[2]._chatterMember).toBeUndefined();
    expect(rows[3]._chatterMember).toEqual({ key: "detail:x4", open: false, solo: true });
    expect(
      formatInternalChatterParticipants(
        { senders: [], recipients: [], events: [events[3]] },
        new Map(),
      ),
    ).toBe("Orca · Dispatch → @foreman");
  });

  it("aggregates same-task updates across senders and delivery modes while separating distinct tasks", () => {
    const update = (id: string, mode: string, text: string, ...ids: string[]) =>
      msg(id, "agent-" + id, ["lead"], {
        dataExtra: {
          message_mode: mode,
          text,
          sg: { wire_group: "room" },
          refs: ids.map((task_id) => ({ kind: "task_ref", task_id })),
        },
      });
    const events = [
      update("a", "send", "done", "T1"),
      update("b", "mail", "T2 started"),
      update("c", "mail", "T1 merged", "T1"),
      msg("d", "user", ["lead"]),
      update("e", "mail", "T40 is ready"),
      update("f", "mail", "T40 verified"),
    ];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["b", "chatter:a", "d", "chatter:e"]);
    expect(findChatterGroupIdForEvent(rows, "c")).toBe("chatter:a");
    expect(rows[1]._chatterGroup?.topicLabel).toBe("T1");
    expect(chatterFoldKind(rows[1]._chatterGroup!.events)).toBe("send");
    expect(rows[3]._chatterGroup?.topicLabel).toBe("T40");
    expect(chatterFoldKind(rows[3]._chatterGroup!.events)).toBe("mail");
  });

  it("aggregates 2+ messages under a group header and keeps solo messages single-layer", () => {
    const events = [
      msg("e1", "user", ["claude-1"]),
      msg("e2", "claude-1", ["design"]),
      msg("e3", "design", ["claude-1"]),
      msg("e4", "claude-1", ["user"]),
      msg("e5", "testagy", ["claude-1"]),
    ];
    const collapsed = collapseInternalAgentChatter(events, { enabled: true });
    expect(collapsed).toHaveLength(4);
    expect(collapsed[0].id).toBe("e1");
    expect(collapsed[1]._chatterGroup?.groupId).toBe("chatter:e2");
    expect(collapsed[1]._chatterGroup?.events.map((e) => e.id)).toEqual(["e2", "e3"]);
    expect(collapsed[1]._chatterGroup?.senders).toEqual(["claude-1", "design"]);
    expect(collapsed[2].id).toBe("e4");
    expect(collapsed[3].id).toBe("e5");
    expect(collapsed[3]._chatterGroup).toBeUndefined();
    expect(collapsed[3]._chatterMember).toEqual({ key: "detail:e5", open: false, solo: true });

    // 单条消息直接原地展开成 1 层，不套 1 message 聚合头。
    const expandedSolo = collapseInternalAgentChatter(events, {
      enabled: true,
      choices: new Map([["detail:e5", true]]),
    });
    expect(expandedSolo.map((e) => e.id)).toEqual(["e1", "chatter:e2", "e4", "e5"]);
    expect(expandedSolo[3]._chatterGroup).toBeUndefined();
    expect(expandedSolo[3]._chatterMember).toEqual({ key: "detail:e5", open: true, solo: true });

    // 跳转到单条折叠消息时，同样原地展开这一层。
    const revealedSolo = collapseInternalAgentChatter(events, {
      enabled: true,
      keepVisibleIds: new Set(["e5"]),
    });
    expect(revealedSolo.map((e) => e.id)).toEqual(["e1", "chatter:e2", "e4", "e5"]);
    expect(revealedSolo[3]._chatterMember).toEqual({ key: "detail:e5", open: true, solo: true });
  });

  it("reveals segments that are explicitly expanded or contain a jump/highlight target", () => {
    const events = [
      msg("e1", "user", ["claude-1"]),
      msg("e2", "claude-1", ["design"]),
      msg("e3", "design", ["claude-1"]),
      msg("e4", "claude-1", ["user"]),
    ];

    const expanded = collapseInternalAgentChatter(events, {
      enabled: true,
      choices: new Map([["chatter:e2", true]]),
    });
    expect(expanded.map((e) => e.id)).toEqual(["e1", "chatter:e2", "e2", "e3", "e4"]);
    expect(expanded[1]._chatterGroup?.open).toBe(true);
    expect(expanded[2]._chatterMember?.open).toBe(false);

    const revealedByJump = collapseInternalAgentChatter(events, {
      enabled: true,
      keepVisibleIds: new Set(["e3"]),
    });
    expect(revealedByJump[1]._chatterGroup?.open).toBe(true);
    expect(revealedByJump[2]._chatterMember?.open).toBe(false);
    expect(revealedByJump[3]._chatterMember?.open).toBe(true);
  });

  it("resolves members of folded chatter segments to their stable header", () => {
    const events = [
      msg("e1", "user", ["claude-1"]),
      msg("e2", "claude-1", ["design"]),
      msg("e3", "design", ["claude-1"]),
      msg("e4", "claude-1", ["user"]),
      msg("e5", "testagy", ["claude-1"]),
    ];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(findChatterGroupIdForEvent(rows, "e3")).toBe("chatter:e2");
    expect(findChatterGroupIdForEvent(rows, "e5")).toBe("detail:e5");
    expect(findChatterGroupIdForEvent(rows, "e1")).toBeNull();
    expect(collapseInternalAgentChatter(events, { enabled: false })).toBe(events);
  });

  it("folds routine Chet progress but keeps other messages to Chet visible", () => {
    const progress = (id: string) =>
      msg(id, "agent", ["svc:chet"], { dataExtra: { progress_only: true, message_mode: "send" } });
    const plain = msg("c", "agent", ["svc:chet"], { dataExtra: { text: "Progress" } });
    const events = [
      progress("a"),
      progress("b"),
      plain,
      progress("d"),
      msg("e", "one", ["two"]),
      msg("f", "two", ["one"]),
    ];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:a", "c", "d", "chatter:e"]);
    expect(rows[1]).toBe(plain);
    expect(rows[2]._chatterMember).toEqual({ key: "detail:d", open: false, solo: true });
  });

  it.each([
    msg("b", "agent", ["peer"], { dataExtra: { message_mode: "request_reply" } }),
    msg("b", "agent", ["peer"], {
      dataExtra: { dst_group_id: "other", dst_message_mode: "request_reply" },
    }),
    msg("b", "agent", ["peer"], { dataExtra: { question: { prompt: "Which?" } } }),
    msg("b", "agent", ["peer"], { dataExtra: { stream_phase: "final_answer" } }),
    msg("b", "agent", ["peer"], { dataExtra: { pending_placeholder: true } }),
    msg("b", "agent", ["peer"], { _connect_delivery: { state: "failed" } }),
    msg("b", "agent", ["peer"], { _web_model_delivery_status: { state: "ambiguous" } }),
    msg("b", "agent", ["user"]),
    msg("b", "svc:chet", ["peer"]),
  ])("does not let a visible event join or bridge a fold ($by)", (boundary) => {
    const events = [msg("a", "agent", ["peer"]), boundary, msg("c", "agent", ["peer"])];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(rows[0]._chatterMember).toEqual({ key: "detail:a", open: false, solo: true });
    expect(rows[1]).toBe(boundary);
    expect(rows[2]._chatterMember).toEqual({ key: "detail:c", open: false, solo: true });
  });

  it("keeps a fold steady while its message waits for a busy member and is tried again", () => {
    const rows = (state: string, waiting_reason?: string) =>
      collapseInternalAgentChatter(
        [
          msg("a", "agent", ["peer"]),
          msg("b", "agent", ["peer"], {
            _obligation_status: {
              peer: {
                read: false,
                replied: false,
                reply_requested: false,
                delivery_state: state,
                waiting_reason,
              },
            } as LedgerEvent["_obligation_status"],
          }),
        ],
        { enabled: true },
      ).map((row) => row.id);
    expect(rows("failed", "actor_busy")).toEqual(["chatter:a"]);
    expect(rows("claimed", "actor_busy")).toEqual(["chatter:a"]);
    expect(rows("failed")).toEqual(["a", "b"]);
  });

  it("formats sender-to-recipient directions clearly for single, multi-recipient, fan-in, and two-way chatter", () => {
    const names = new Map([
      ["claude-1", "dev"],
      ["agy", "AGY CLI"],
    ]);

    // 单个发件人发给多个收件人（单条或多条）
    expect(
      formatInternalChatterParticipants(
        { senders: ["design"], recipients: ["claude-1", "agy"] },
        names,
      ),
    ).toBe("design → dev、AGY CLI");

    expect(
      formatInternalChatterParticipants(
        { senders: ["design"], recipients: ["claude-1", "agy", "testagy"] },
        names,
      ),
    ).toBe("design → dev、AGY CLI +1");

    // 两人互相来回协作
    expect(
      formatInternalChatterParticipants(
        { senders: ["claude-1", "design"], recipients: ["design", "claude-1"] },
        names,
      ),
    ).toBe("dev ↔ design");

    // 多人发给同一位收件人
    expect(
      formatInternalChatterParticipants(
        { senders: ["design", "agy"], recipients: ["claude-1"] },
        names,
      ),
    ).toBe("design、AGY CLI → dev");

    // 三人及以上多向互发汇总全部参与方
    expect(
      formatInternalChatterParticipants(
        { senders: ["claude-1", "design"], recipients: ["design", "agy"] },
        names,
      ),
    ).toBe("dev、design、AGY CLI");

    // 悬停明细按顺序列出每条收发方向
    expect(
      formatInternalChatterTooltip(
        { events: [msg("e1", "design", ["claude-1", "agy"]), msg("e2", "claude-1", ["design"])] },
        names,
      ),
    ).toBe("design → dev、AGY CLI\ndev → design");
  });

  it("summarizes internal chatter by latest linked task first, then cleaned first-line snippet", () => {
    const taskMap = new Map([["T1210", { id: "T1210", title: "公网链接自动走局域网" } as never]]);

    expect(
      summarizeInternalChatter(
        {
          events: [
            msg("e1", "claude-1", ["testagy"], { dataExtra: { text: "请审核" } }),
            msg("e2", "testagy", ["claude-1"], {
              dataExtra: { text: "复核通过", refs: [{ kind: "task_ref", task_id: "T1210" }] },
            }),
          ],
        },
        taskMap,
      ),
    ).toBe("T1210 · 公网链接自动走局域网");

    expect(
      summarizeInternalChatter({
        events: [
          msg("e1", "claude-1", ["design"], {
            dataExtra: { text: "### **筛选面板** 已完成 `Popover` 对齐\n第二行细节" },
          }),
        ],
      }),
    ).toBe("筛选面板 已完成 Popover 对齐");

    expect(
      summarizeInternalChatter({
        events: [msg("e1", "claude-1", ["design"], { dataExtra: { text: "   \n```ts\n```" } })],
      }),
    ).toBeNull();
  });

  it("folds other shared-group humans directing AIs in Message view while keeping local user, @all, and group_chat expanded", () => {
    const sg = { author: "waterbang", seq: 1, wire_group: "g_shared" };
    const viewer = { localUserHandle: "ethanai" };

    // 本机本人（user / user:<localUserHandle> 大小写不敏感）发出或发给本机本人、@all、公屏均保持展开
    expect(
      isInternalAgentChatter(msg("v1", "user", ["claude-1"], { dataExtra: { sg } }), viewer),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("v2", "user:ethanai", ["claude-1"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("v3", "user:EthanAI", ["claude-1"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("v4", "claude-1", ["user:ethanai"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("v5", "user:waterbang", ["user:ethanai"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(false);
    expect(
      isInternalAgentChatter(msg("v6", "user:waterbang", ["@all"], { dataExtra: { sg } }), viewer),
    ).toBe(false);
    expect(
      isInternalAgentChatter(
        msg("v7", "user:waterbang", ["claude-1"], { dataExtra: { sg, group_chat: true } }),
        viewer,
      ),
    ).toBe(false);

    // 其他真人单点指挥 AI、AI 回复其他真人均默认折叠
    expect(
      isInternalAgentChatter(
        msg("f1", "user:waterbang", ["claude-1"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("f2", "claude-1", ["user:waterbang"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(true);
    expect(
      isInternalAgentChatter(
        msg("f3", "user:waterbang", ["ethanai-developer"], { dataExtra: { sg } }),
        viewer,
      ),
    ).toBe(true);
    expect(chatterSender(msg("f1", "user:waterbang", ["claude-1"]), new Map())).toBe("waterbang");

    // 通用不折白名单保持不变（question / request_reply / delivery failure / streaming）
    expect(
      isInternalAgentChatter(
        msg("w1", "user:waterbang", ["claude-1"], {
          dataExtra: { sg, question: { prompt: "Confirm?" } },
        }),
        viewer,
      ),
    ).toBe(false);
    const reqReply = msg("w2", "user:waterbang", ["claude-1"], {
      dataExtra: { sg, message_mode: "request_reply" },
    });
    const streaming = msg("w3", "user:waterbang", ["claude-1"], {
      _streaming: true,
      dataExtra: { sg },
    });
    const failed = msg("w4", "user:waterbang", ["claude-1"], {
      _web_model_delivery_status: { state: "failed" },
      dataExtra: { sg },
    });
    const rows = collapseInternalAgentChatter(
      [
        msg("m1", "user:waterbang", ["claude-1"], { dataExtra: { sg } }),
        msg("m2", "claude-1", ["user:waterbang"], { dataExtra: { sg } }),
        reqReply,
        streaming,
        failed,
        msg("m3", "user:ethanai", ["ethanai-developer"], { dataExtra: { sg } }),
      ],
      { enabled: true, localUserHandle: "ethanai" },
    );
    expect(rows.map((r) => r.id)).toEqual(["chatter:m1", "w2", "w3", "w4", "m3"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["m1", "m2"]);
  });

  it("folds external inputs in direct actor view while keeping actor outgoing messages, local user, @all, and group_chat expanded", () => {
    const sg = { author: "waterbang", seq: 1, wire_group: "g_shared" };
    const events = [
      msg("a1", "user", ["ethanai-developer"], { dataExtra: { sg, text: "看下这个问题" } }),
      msg("a2", "ethanai-developer", ["user:ethanai"], { dataExtra: { sg, text: "好的马上查" } }),
      msg("a3", "user:waterbang", ["ethanai-developer"], {
        dataExtra: { sg, text: "顺手帮我看下 T1443" },
      }),
      msg("a4", "claude-1", ["ethanai-developer"], { dataExtra: { sg, text: "T1443 接口已对齐" } }),
      msg("a5", "connect:peer1", ["ethanai-developer"], {
        dataExtra: {
          source_platform: "cccc_connect",
          connect_message: { sender: { id: "user" } },
          text: "远程人工转达",
        },
      }),
      // 当前 Actor 自己发给外部（其他真人 / 其他 AI / 跨群）均保持展开
      msg("a6", "ethanai-developer", ["user:waterbang"], { dataExtra: { sg, text: "收到已看" } }),
      msg("a7", "ethanai-developer", ["claude-1"], { dataExtra: { sg, text: "已修复请合入" } }),
      msg("a8", "ethanai-developer", ["user"], {
        dataExtra: { dst_group_id: "g_other", dst_to: ["worker"], text: "跨群同步结果" },
      }),
      msg("a9", "user:waterbang", ["@all"], { dataExtra: { sg, text: "全员同步一下" } }),
      msg("a10", "user:waterbang", [], { dataExtra: { sg, text: "默认给领班的外部输入" } }),
      msg("a11", "user:waterbang", ["ethanai-developer"], {
        dataExtra: { sg, group_chat: true, text: "公屏讨论" },
      }),
    ];

    const rows = collapseInternalAgentChatter(events, {
      enabled: true,
      localUserHandle: "ethanai",
      directActorId: "ethanai-developer",
    });
    expect(rows.map((r) => r.id)).toEqual([
      "a1",
      "a2",
      "chatter:a3",
      "a5",
      "a6",
      "a7",
      "a8",
      "a9",
      "a10",
      "a11",
    ]);
    // 同一话题（T1443）下的外部输入聚合在一起；无关远程转达独立成单层折叠行
    expect(rows[2]._chatterGroup?.events.map((e) => e.id)).toEqual(["a3", "a4"]);
    expect(rows[2]._chatterGroup?.topicLabel).toBe("T1443");
    expect(rows[3]._chatterMember).toEqual({ key: "detail:a5", open: false, solo: true });
    // 当前 Actor 自己发出的所有消息（无论对象是谁）均不折叠
    expect(rows[4]._chatterMember).toBeUndefined();
    expect(rows[5]._chatterMember).toBeUndefined();
    expect(rows[6]._chatterMember).toBeUndefined();
    // 单条外部输入（a10）复用单条单层折叠
    expect(rows[8]._chatterGroup).toBeUndefined();
    expect(rows[8]._chatterMember).toEqual({ key: "detail:a10", open: false, solo: true });
  });

  it("falls back conservatively without folding user:* senders when localUserHandle is unavailable", () => {
    const sg = { author: "waterbang", seq: 1, wire_group: "g_shared" };
    const otherHumanMsg = msg("u1", "user:waterbang", ["ethanai-developer"], { dataExtra: { sg } });
    expect(isInternalAgentChatter(otherHumanMsg)).toBe(false);
    expect(isInternalAgentChatter(otherHumanMsg, { localUserHandle: "" })).toBe(false);
    expect(
      isInternalAgentChatter(otherHumanMsg, {
        localUserHandle: undefined,
        directActorId: "ethanai-developer",
      }),
    ).toBe(false);
  });

  it("progressively reveals large expanded folds (latest 12 first, +30 per step) and auto-expands for jump targets", () => {
    const events = Array.from({ length: 50 }, (_, idx) =>
      msg(`m${idx + 1}`, idx % 2 === 0 ? "helper-2" : "developer", [
        idx % 2 === 0 ? "developer" : "helper-2",
      ]),
    );
    const choices = new Map<string, boolean>([["chatter:m1", true]]);

    // 1. 首次展开：1 个聚合头 + 1 条渐进加载行 + 最新 12 条（m39..m50）
    const initial = collapseInternalAgentChatter(events, { enabled: true, choices });
    expect(initial).toHaveLength(14);
    expect(initial[0]._chatterGroup?.groupId).toBe("chatter:m1");
    expect(initial[1]._chatterMore).toEqual({
      groupId: "chatter:m1",
      hiddenCount: 38,
      stepCount: 30,
      nextVisibleCount: 42,
      totalCount: 50,
    });
    expect(initial[2].id).toBe("m39");
    expect(initial[initial.length - 1].id).toBe("m50");
    expect(initial[initial.length - 1]._chatterMember?.last).toBe(true);
    expect(initial[2]._chatterMember?.last).toBeUndefined();

    // 2. 点击加载更早 30 条 -> 显示 42 条（m9..m50），剩余 8 条
    const afterStep = collapseInternalAgentChatter(events, {
      enabled: true,
      choices,
      visibleCounts: new Map([["chatter:m1", 42]]),
    });
    expect(afterStep).toHaveLength(44);
    expect(afterStep[1]._chatterMore).toEqual({
      groupId: "chatter:m1",
      hiddenCount: 8,
      stepCount: 8,
      nextVisibleCount: 50,
      totalCount: 50,
    });
    expect(afterStep[2].id).toBe("m9");

    // 3. 全部展开 -> 不再出现 _chatterMore 行
    const allVisible = collapseInternalAgentChatter(events, {
      enabled: true,
      choices,
      visibleCounts: new Map([["chatter:m1", 50]]),
    });
    expect(allVisible).toHaveLength(51);
    expect(allVisible.some((row) => row._chatterMore)).toBe(false);
    expect(allVisible[1].id).toBe("m1");

    // 4. 跳转目标 m5 落在未展开区间时，自动扩窗纳入 m5..m50 且展开 m5
    const jumped = collapseInternalAgentChatter(events, {
      enabled: true,
      keepVisibleIds: new Set(["m5"]),
    });
    expect(jumped[0]._chatterGroup?.open).toBe(true);
    expect(jumped[1]._chatterMore?.hiddenCount).toBe(4);
    expect(jumped[2].id).toBe("m5");
    expect(jumped[2]._chatterMember?.open).toBe(true);
  });

  it("groups interleaved topics by reply chain, task ID, and participant pair, keeping reply chains intact and marking multi-party topics", () => {
    const sg = { author: "waterbang", seq: 1, wire_group: "g_shared" };
    const at = (minute: number) => `2026-12-30T08:${String(minute).padStart(2, "0")}:00Z`;
    const events: LedgerEvent[] = [
      // 话题 1：T1443 多人协作（dev / antigravity-1 / testagy / waterbang）
      msg("t1", "claude-1", ["antigravity-1"], {
        ts: at(1),
        dataExtra: { sg, text: "请先核对一下问题", refs: [{ kind: "task_ref", task_id: "T1443" }] },
      }),
      // 话题 2：waterbang -> antigravity-1 单条（独立无任务号）
      msg("s1", "user:waterbang", ["antigravity-1"], {
        ts: at(2),
        dataExtra: { sg, text: "单独看下这个截图" },
      }),
      // 话题 3：waterbang <-> ethanai-developer 回复链
      msg("d1", "user:waterbang", ["ethanai-developer"], {
        ts: at(3),
        dataExtra: { sg, text: "一次展开 354 条太长" },
      }),
      // 话题 1 延续：antigravity-1 提到 T1443
      msg("t2", "antigravity-1", ["claude-1"], {
        ts: at(4),
        dataExtra: { sg, text: "T1443 已定位根因" },
      }),
      // 话题 1 延续：testagy 回复 t2 且正文顺口提了其他任务号 T1438/T1442，仍留在 T1443 不拆散
      msg("t3", "testagy", ["claude-1"], {
        ts: at(5),
        dataExtra: { sg, reply_to: "t2", text: "顺便也确认了 T1438 和 T1442 没受影响" },
      }),
      // 话题 3 延续：ethanai-developer 回复 d1
      msg("d2", "ethanai-developer", ["user:waterbang"], {
        ts: at(6),
        dataExtra: { sg, reply_to: "d1", text: "已改成渐进展开并交补丁" },
      }),
      // 话题 4：dev <-> dev-foreman 两人对话
      msg("f1", "claude-1", ["dev-foreman"], {
        ts: at(7),
        dataExtra: { sg, text: "补丁已验绿合入" },
      }),
      msg("f2", "dev-foreman", ["claude-1"], {
        ts: at(8),
        dataExtra: { sg, text: "收到，我准备切版" },
      }),
      // 话题 1 末条：waterbang 提到 T1443（最后活跃）
      msg("t4", "user:waterbang", ["claude-1"], {
        ts: at(9),
        dataExtra: { sg, text: "T1443 修完再统一发版" },
      }),
    ];

    const collapsed = collapseInternalAgentChatter(events, {
      enabled: true,
      localUserHandle: "ethanai",
    });
    // 按各话题末条原始索引升序排列：s1(idx 1) -> d1..d2(idx 5) -> f1..f2(idx 7) -> t1..t4(idx 8)
    expect(collapsed.map((row) => row.id)).toEqual([
      "s1",
      "chatter:d1",
      "chatter:f1",
      "chatter:t1",
    ]);
    expect(collapsed[0]._chatterMember).toEqual({ key: "detail:s1", open: false, solo: true });
    expect(collapsed[1]._chatterGroup?.events.map((e) => e.id)).toEqual(["d1", "d2"]);
    expect(collapsed[1]._chatterGroup?.topicLabel).toBeUndefined();
    expect(collapsed[1]._chatterGroup?.multiParty).toBeUndefined();
    expect(collapsed[2]._chatterGroup?.events.map((e) => e.id)).toEqual(["f1", "f2"]);
    expect(collapsed[2]._chatterGroup?.multiParty).toBeUndefined();
    expect(collapsed[3]._chatterGroup?.events.map((e) => e.id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(collapsed[3]._chatterGroup?.topicLabel).toBe("T1443");
    expect(collapsed[3]._chatterGroup?.multiParty).toBe(true);

    // 展开后：4 人话题 T1443 的成员带 showRoute: true，2 人话题不带 showRoute
    const expanded = collapseInternalAgentChatter(events, {
      enabled: true,
      localUserHandle: "ethanai",
      choices: new Map([
        ["chatter:d1", true],
        ["chatter:t1", true],
      ]),
    });
    const d1Row = expanded.find((row) => row.id === "d1");
    const t2Row = expanded.find((row) => row.id === "t2");
    const t4Row = expanded.find((row) => row.id === "t4");
    expect(d1Row?._chatterMember?.showRoute).toBeUndefined();
    expect(t2Row?._chatterMember?.showRoute).toBe(true);
    expect(t4Row?._chatterMember?.showRoute).toBe(true);
    expect(t4Row?._chatterMember?.last).toBe(true);
  });

  it("splits sideband runs on >= 15 minute silence gaps or interrupting main-thread messages", () => {
    expect(CHATTER_TOPIC_GAP_MS).toBe(15 * 60 * 1000);
    const events: LedgerEvent[] = [
      msg("g1", "claude-1", ["design"], {
        ts: "2026-12-30T08:00:00Z",
        dataExtra: { text: "T1443 第一步" },
      }),
      // 14m59s 后：仍在同一连续旁路区内 -> 合并
      msg("g2", "design", ["claude-1"], {
        ts: "2026-12-30T08:14:59Z",
        dataExtra: { text: "T1443 第二步" },
      }),
      // 间隔正好 15m00s -> 自动隔开成新一段
      msg("g3", "claude-1", ["design"], {
        ts: "2026-12-30T08:29:59Z",
        dataExtra: { text: "T1443 十五分钟后继续" },
      }),
      msg("g4", "design", ["claude-1"], {
        ts: "2026-12-30T08:31:00Z",
        dataExtra: { text: "T1443 紧接着回复" },
      }),
      // 主线消息插在中间（即使仅隔 10 秒）也强制隔开
      msg("u1", "user", ["claude-1"], { ts: "2026-12-30T08:31:10Z", dataExtra: { text: "收到" } }),
      msg("g5", "claude-1", ["design"], {
        ts: "2026-12-30T08:31:20Z",
        dataExtra: { text: "T1443 主线之后补一句" },
      }),
    ];

    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:g1", "chatter:g3", "u1", "g5"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["g1", "g2"]);
    expect(rows[1]._chatterGroup?.events.map((e) => e.id)).toEqual(["g3", "g4"]);
    expect(rows[3]._chatterMember).toEqual({ key: "detail:g5", open: false, solo: true });
  });

  it("groups sideband replies sharing an external root and backfills task_ref onto parent reply chains", () => {
    const events: LedgerEvent[] = [
      // 同一外部主线消息 root-1 的两条旁路回复聚为一桶
      msg("r1", "claude-1", ["design"], {
        ts: "2026-12-30T09:00:00Z",
        dataExtra: { reply_to: "root-1", text: "我来查渲染" },
      }),
      msg("r2", "testagy", ["claude-1"], {
        ts: "2026-12-30T09:01:00Z",
        dataExtra: { reply_to: "root-1", text: "我来补回归" },
      }),
      // 父消息无任务号，子回复带显式 task_ref: T1500，后续直接提 T1500 的消息自动并入
      msg("p1", "claude-1", ["antigravity-1"], {
        ts: "2026-12-30T09:02:00Z",
        dataExtra: { text: "先排查下列表抖动" },
      }),
      msg("p2", "antigravity-1", ["claude-1"], {
        ts: "2026-12-30T09:03:00Z",
        dataExtra: {
          reply_to: "p1",
          text: "已建任务跟进",
          refs: [{ kind: "task_ref", task_id: "T1500" }],
        },
      }),
      msg("p3", "testagy", ["claude-1"], {
        ts: "2026-12-30T09:04:00Z",
        dataExtra: { text: "T1500 复测通过" },
      }),
    ];

    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:r1", "chatter:p1"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["r1", "r2"]);
    expect(rows[1]._chatterGroup?.events.map((e) => e.id)).toEqual(["p1", "p2", "p3"]);
    expect(rows[1]._chatterGroup?.topicLabel).toBe("T1500");
  });
});
