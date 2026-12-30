import { describe, expect, it } from "vite-plus/test";
import type { Actor, LedgerEvent } from "../../types";
import {
  chatterFoldKind,
  chatterSender,
  collapseInternalAgentChatter,
  findChatterGroupIdForEvent,
  formatInternalChatterParticipants,
  formatInternalChatterTooltip,
  isInternalAgentChatter,
  resolveInternalChatterRelayState,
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

  it("merges contiguous foldable traffic across local, shared, external, cross-Group and Connect sources", () => {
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
    expect(rows.map((row) => row.id)).toEqual(["chatter:0"]);
    expect(rows[0]._chatterGroup?.events).toHaveLength(entries.length);
    expect(rows[0]._chatterGroup?.hasCrossGroup).toBe(true);
    expect(rows[0]._chatterGroup?.hasSharedGroup).toBe(true);
  });

  it("merges interleaved local chatter and external bridge/dispatch inputs into one fold row", () => {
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
    expect(rows.map((row) => row.id)).toEqual(["chatter:m1", "u1", "chatter:m6"]);
    expect(rows[0]._chatterGroup?.events.map((e) => e.id)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(rows[0]._chatterGroup?.senders).toEqual([
      "developer",
      "dingtalk-bridge-949404",
      "助手-2",
    ]);
    expect(rows[2]._chatterGroup?.events.map((e) => e.id)).toEqual(["m6", "m7"]);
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
    expect(rows.map((row) => row.id)).toEqual(["chatter:x1", "x3", "x4"]);
    expect(rows[0]._chatterGroup?.senders).toEqual(["dingtalk-bridge-1febc5", "Orca · Dispatch"]);
    expect(rows[2]._chatterGroup).toBeUndefined();
    expect(rows[2]._chatterMember).toEqual({ key: "detail:x4", open: false, solo: true });
    expect(
      formatInternalChatterParticipants(
        { senders: [], recipients: [], events: [events[3]] },
        new Map(),
      ),
    ).toBe("Orca · Dispatch → @foreman");
  });

  it("merges adjacent updates across senders, tasks and delivery modes", () => {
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
      update("b", "mail", "merged", "T2"),
      update("c", "mail", "T39 is ready"),
      msg("d", "user", ["lead"]),
      update("e", "mail", "T40 is ready"),
      update("f", "mail", "T41 is ready"),
    ];
    const rows = collapseInternalAgentChatter(events, { enabled: true });
    expect(rows.map((row) => row.id)).toEqual(["chatter:a", "d", "chatter:e"]);
    expect(findChatterGroupIdForEvent(rows, "c")).toBe("chatter:a");
    expect(chatterFoldKind(rows[0]._chatterGroup!.events)).toBe("send");
    expect(chatterFoldKind(rows[2]._chatterGroup!.events)).toBe("mail");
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
    expect(rows.map((row) => row.id)).toEqual(["chatter:a", "c", "chatter:d"]);
    expect(rows[1]).toBe(plain);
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
        dataExtra: { sg, text: "顺手帮我看下" },
      }),
      msg("a4", "claude-1", ["ethanai-developer"], { dataExtra: { sg, text: "同步下接口" } }),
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
      "a6",
      "a7",
      "a8",
      "a9",
      "a10",
      "a11",
    ]);
    expect(rows[2]._chatterGroup?.events.map((e) => e.id)).toEqual(["a3", "a4", "a5"]);
    // 当前 Actor 自己发出的所有消息（无论对象是谁）均不折叠
    expect(rows[3]._chatterMember).toBeUndefined();
    expect(rows[4]._chatterMember).toBeUndefined();
    expect(rows[5]._chatterMember).toBeUndefined();
    // 单条外部输入（a10）复用单条单层折叠
    expect(rows[7]._chatterGroup).toBeUndefined();
    expect(rows[7]._chatterMember).toEqual({ key: "detail:a10", open: false, solo: true });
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

  it("resolves one-way relay direction, live holder status, idle归档, and stale-history guard", () => {
    const events: LedgerEvent[] = [
      msg("r1", "secretary", ["runner"], {
        ts: "2026-12-30T08:00:00Z",
        dataExtra: { text: "请执行第二轮压测" },
      }),
      msg("r2", "runner", ["secretary"], {
        ts: "2026-12-30T08:05:00Z",
        dataExtra: { text: "已跑完并核验" },
      }),
    ];
    const names = new Map([
      ["secretary", "最牛秘书"],
      ["runner", "灿总秘书"],
    ]);

    // 1. 球已回传给最牛秘书，且最牛秘书紧随该消息进入 working：显示单向 `灿总秘书 → 最牛秘书` + 活跃持球者
    const activeMap = new Map<string, Actor>([
      [
        "secretary",
        {
          id: "secretary",
          title: "最牛秘书",
          role: "foreman",
          running: true,
          enabled: true,
          effective_working_state: "working",
          effective_working_updated_at: "2026-12-30T08:05:02Z",
        },
      ],
      [
        "runner",
        {
          id: "runner",
          title: "灿总秘书",
          role: "peer",
          running: true,
          enabled: true,
          effective_working_state: "idle",
          effective_working_updated_at: "2026-12-30T08:05:00Z",
        },
      ],
    ]);
    const activeRelay = resolveInternalChatterRelayState(events, names, "、", {}, activeMap);
    expect(activeRelay.directionLabel).toBe("灿总秘书 → 最牛秘书");
    expect(activeRelay.activeHolder).toEqual({
      actorId: "secretary",
      label: "最牛秘书",
      stuck: false,
    });

    // 2. 全员收尾进入 idle：activeHolder 自动归零，回归极简
    const idleMap = new Map<string, Actor>([
      ["secretary", { ...activeMap.get("secretary")!, effective_working_state: "idle" }],
      ["runner", activeMap.get("runner")!],
    ]);
    const settledRelay = resolveInternalChatterRelayState(events, names, "、", {}, idleMap);
    expect(settledRelay.directionLabel).toBe("灿总秘书 → 最牛秘书");
    expect(settledRelay.activeHolder).toBeNull();

    // 3. 1 小时前的历史折叠条：即便成员当前正在跑新回合，也绝不误亮绿点
    const newerTurnMap = new Map<string, Actor>([
      [
        "secretary",
        {
          ...activeMap.get("secretary")!,
          effective_working_state: "working",
          effective_working_updated_at: "2026-12-30T09:15:00Z",
        },
      ],
    ]);
    const historicalRelay = resolveInternalChatterRelayState(events, names, "、", {}, newerTurnMap);
    expect(historicalRelay.activeHolder).toBeNull();
  });
});
