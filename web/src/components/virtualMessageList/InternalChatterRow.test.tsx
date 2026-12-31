// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Actor, LedgerEvent } from "../../types";
import { collapseInternalAgentChatter } from "../../hooks/chat/chatInternalChatter";
import { InternalChatterRow } from "./InternalChatterRow";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count !== undefined ? `${options.count} ${key}` : key,
    i18n: { language: "zh" },
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("InternalChatterRow", () => {
  it("renders real runtime avatars and consistent cross-group sender names in both fold header and member rows", async () => {
    const events: LedgerEvent[] = [
      {
        id: "m1",
        kind: "chat.message",
        ts: "2026-12-29T11:35:00Z",
        by: "developer",
        group_id: "g_local",
        data: {
          dst_group_id: "g_270b888bc63e",
          dst_to: ["developer"],
          dst_message_mode: "mail",
          message_mode: "send",
          to: ["user"],
          text: "查过了，d2f 没受影响",
        },
      },
      {
        id: "m2",
        kind: "chat.message",
        ts: "2026-12-29T11:42:00Z",
        by: "g_270b888bc63e::developer",
        group_id: "g_local",
        data: {
          message_mode: "mail",
          src_group_id: "g_270b888bc63e",
          sender_title: "网关开发",
          sender_runtime: "claude",
          to: ["developer"],
          text: "敏感字段的新规则已合入网关的 develop",
        },
      },
    ];
    const choices = new Map<string, boolean>([["chatter:m1", true]]);
    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });
    const actorById = new Map<string, Actor>([
      [
        "developer",
        {
          id: "developer",
          title: "d2f 开发",
          runtime: "claude",
          role: "peer",
          enabled: true,
          running: true,
        },
      ],
    ]);
    const displayNameMap = new Map([["developer", "d2f 开发"]]);
    const groupLabelById = { g_270b888bc63e: "approval-gateway" };

    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={actorById}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={groupLabelById}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            />
          ))}
        </>,
      ),
    );

    const header = host.querySelector('[data-update-fold="chatter:m1"]')!;
    const member1 = host.querySelector('[data-update-member="detail:m1"]')!;
    const member2 = host.querySelector('[data-update-member="detail:m2"]')!;

    // 聚合头与展开行均显示解析后的跨组名，绝不退回裸 groupId
    expect(header.textContent).toContain("approval-gateway::网关开发");
    expect(header.textContent).not.toContain("g_270b888bc63e");
    expect(member2.textContent).toContain("approval-gateway::网关开发");
    expect(member2.textContent).not.toContain("g_270b888bc63e");

    // 聚合头（2 位发件人）与单行成员均使用真实 Claude SVG 图标而非首字母圆圈 .lcd-tile
    expect(header.querySelectorAll(".lcd-tile")).toHaveLength(0);
    expect(member1.querySelectorAll(".lcd-tile")).toHaveLength(0);
    expect(member2.querySelectorAll(".lcd-tile")).toHaveLength(0);
    // 每个 Claude ActorAvatar 都渲染了内联 ClaudeLogo SVG（加上右侧折叠箭头 SVG）
    expect(header.querySelectorAll("svg").length).toBeGreaterThanOrEqual(3);
    expect(member1.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
    expect(member2.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps distinct avatars for same-display-name actors and supports custom image/badge avatars", async () => {
    const events: LedgerEvent[] = [
      {
        id: "a1",
        kind: "chat.message",
        ts: "2026-12-29T12:00:00Z",
        by: "claude-1",
        group_id: "g_origin",
        data: {
          to: ["dev"],
          sender_avatar_path: "state/blobs/custom.png",
          text: "自定义图片头像消息",
        },
      },
      {
        id: "a2",
        kind: "chat.message",
        ts: "2026-12-29T12:01:00Z",
        by: "dev",
        group_id: "g_origin",
        data: {
          to: ["claude-1"],
          sender_avatar_badge: { text: "核", color: "amber" },
          text: "自定义文字徽章消息",
        },
      },
    ];
    const choices = new Map<string, boolean>([["chatter:a1", true]]);
    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });
    const displayNameMap = new Map([
      ["claude-1", "dev"],
      ["dev", "dev"],
    ]);

    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={new Map()}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            />
          ))}
        </>,
      ),
    );

    const header = host.querySelector('[data-update-fold="chatter:a1"]')!;
    // 同名（都叫 dev）但不同身份的两个成员分别保留各自头像：1 张自定义图片 + 1 个文字徽章
    const imgs = header.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toContain("/api/v1/groups/g_origin/blobs/");
    const badges = header.querySelectorAll('div[data-avatar-badge-color="amber"]');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe("核");
  });

  it("separates interleaved external dispatch and local chatter into clean topic rows with distinct avatars", async () => {
    const events: LedgerEvent[] = [
      {
        id: "f1",
        kind: "chat.message",
        ts: "2026-12-29T11:30:00Z",
        by: "developer",
        group_id: "g_local",
        data: { to: ["helper-2"], text: "Thank you for T-5548" },
      },
      {
        id: "f2",
        kind: "chat.message",
        ts: "2026-12-29T11:31:00Z",
        by: "dingtalk-bridge-949404",
        group_id: "g_local",
        data: {
          source_platform: "dispatch",
          source_user_name: "Orca · Dispatch",
          to: ["@foreman"],
          text: "From: Orca · Dispatch",
        },
      },
      {
        id: "f3",
        kind: "chat.message",
        ts: "2026-12-29T11:32:00Z",
        by: "helper-2",
        group_id: "g_local",
        data: { to: ["developer"], text: "All three OK" },
      },
    ];
    const choices = new Map<string, boolean>([["chatter:f1", true]]);
    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });
    const actorById = new Map<string, Actor>([
      [
        "developer",
        {
          id: "developer",
          title: "developer",
          runtime: "claude",
          role: "peer",
          enabled: true,
          running: true,
        },
      ],
      [
        "helper-2",
        {
          id: "helper-2",
          title: "助手-2",
          runtime: "antigravity",
          role: "peer",
          enabled: true,
          running: true,
        },
      ],
    ]);
    const displayNameMap = new Map([
      ["developer", "developer"],
      ["helper-2", "助手-2"],
    ]);

    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={actorById}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            />
          ))}
        </>,
      ),
    );

    const preview = host.querySelector("[data-update-preview]")?.textContent;
    expect(preview).toContain("助手-2 → developer");
    expect(preview).not.toContain("↔");
    // 外部派单 f2 单层独立显示，本群 developer ↔ 助手-2 聚成 1 个 2 条折叠头
    expect(host.querySelectorAll("[data-update-fold]")).toHaveLength(1);
    expect(host.querySelectorAll("[data-update-member]")).toHaveLength(3);
    const soloDispatch = host.querySelector('[data-update-member="detail:f2"]')!;
    expect(soloDispatch.textContent).toContain("Orca · Dispatch");
    const header = host.querySelector('[data-update-fold="chatter:f1"]')!;
    expect(header.textContent).toContain("2 timelineUpdates.send");
    expect(header.textContent).toContain("All three OK");
    // 两人对话展开后的子行不重复展示 → 收件人
    const member1 = host.querySelector('[data-update-member="detail:f1"]')!;
    expect(member1.textContent).not.toContain("→");
  });

  it("renders a single foldable message as one flat layer without a '1 message' group wrapper", async () => {
    const events: LedgerEvent[] = [
      {
        id: "solo1",
        kind: "chat.message",
        ts: "2026-12-29T00:50:00Z",
        by: "ethanai-developer",
        group_id: "g_local",
        data: { to: ["user:waterbang"], text: "你好，在线的！现在用显式回复已经正常啦。" },
      },
    ];
    const actorById = new Map<string, Actor>([
      [
        "ethanai-developer",
        {
          id: "ethanai-developer",
          title: "developer",
          runtime: "antigravity",
          role: "peer",
          enabled: true,
          running: true,
        },
      ],
    ]);
    const displayNameMap = new Map([["ethanai-developer", "developer"]]);

    // 1. 折叠态：只有 1 层，没有 1 message 聚合头，也没有嵌套竖线缩进
    const collapsedRows = collapseInternalAgentChatter(events, { enabled: true });
    await act(async () =>
      root.render(
        <>
          {collapsedRows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={actorById}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            />
          ))}
        </>,
      ),
    );

    expect(host.querySelectorAll("[data-update-fold]")).toHaveLength(0);
    const collapsedRow = host.querySelector('[data-update-member="detail:solo1"]')!;
    expect(collapsedRow.className).not.toContain("border-l");
    expect(collapsedRow.className).not.toContain("ml-3");
    expect(collapsedRow.textContent).toContain("developer");
    expect(collapsedRow.textContent).toContain("→ waterbang");
    expect(collapsedRow.textContent).toContain("你好，在线的！");
    expect(collapsedRow.textContent).not.toContain("timelineUpdates.send");
    expect(collapsedRow.querySelector("button")?.className).toContain("text-[0.8125rem]");
    expect(collapsedRow.querySelector("button")?.className).toContain("-mx-1");
    expect(collapsedRow.querySelector(".size-\\[1\\.125rem\\]")).not.toBeNull();

    // 2. 展开态：原地替换成消息正文，不重复显示发件人/预览行，仅保留收起按钮
    const expandedRows = collapseInternalAgentChatter(events, {
      enabled: true,
      choices: new Map([["detail:solo1", true]]),
    });
    await act(async () =>
      root.render(
        <>
          {expandedRows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={actorById}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            >
              <div data-solo-bubble>完整消息体</div>
            </InternalChatterRow>
          ))}
        </>,
      ),
    );

    expect(host.querySelectorAll("[data-update-fold]")).toHaveLength(0);
    const expandedRow = host.querySelector('[data-update-member="detail:solo1"]')!;
    expect(expandedRow.className).not.toContain("border-l");
    expect(expandedRow.querySelector("[data-solo-bubble]")?.textContent).toBe("完整消息体");
    const toggleBtn = expandedRow.querySelector("button")!;
    expect(toggleBtn.textContent?.trim()).toBe("");
    // 展开态整行头部都可悬停高亮与点击收起，且与收起态共享相同的左基准线（-inset-x-1）
    expect(toggleBtn.className).toContain("-inset-x-1");
    expect(toggleBtn.className).toContain("hover:bg-[var(--glass-tab-bg-hover)]");
    expect(toggleBtn.className).not.toContain("max-w-8");
  });

  it("keeps the full header row hoverable and clickable to collapse on expanded multi-message member rows", async () => {
    const events: LedgerEvent[] = [
      {
        id: "n1",
        kind: "chat.message",
        ts: "2026-12-29T03:59:00Z",
        by: "ethanai-developer",
        group_id: "g_local",
        data: { to: ["claude-1"], text: "第一条协作消息" },
      },
      {
        id: "n2",
        kind: "chat.message",
        ts: "2026-12-29T04:00:00Z",
        by: "claude-1",
        group_id: "g_local",
        data: { to: ["ethanai-developer"], text: "第二条协作消息" },
      },
    ];
    const onToggle = vi.fn();
    const choices = new Map<string, boolean>([
      ["chatter:n1", true],
      ["detail:n1", true],
    ]);
    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });

    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={new Map()}
              displayNameMap={new Map([["ethanai-developer", "developer"]])}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={onToggle}
            >
              <div data-expanded-body>展开正文</div>
            </InternalChatterRow>
          ))}
        </>,
      ),
    );

    const expandedMember = host.querySelector('[data-update-member="detail:n1"]')!;
    const toggleBtn = expandedMember.querySelector("button")!;
    expect(toggleBtn.className).toContain("inset-x-0");
    expect(toggleBtn.className).toContain("w-full");
    expect(toggleBtn.className).toContain("hover:bg-[var(--glass-tab-bg-hover)]");
    expect(toggleBtn.className).not.toContain("max-w-8");

    await act(async () => {
      toggleBtn.click();
    });
    expect(onToggle).toHaveBeenCalledWith("detail:n1", false);
  });

  it("uses matching rem units and keeps expanded fold sender color stable across textScale", () => {
    const previewMessageCss = readFileSync(
      resolve(__dirname, "../../styles/previewMessage.css"),
      "utf8",
    );
    // 展开态 .lcd-row-head 与 [data-update-member] 头像采用 rem（0.8125rem / 1.125rem），
    // 收起态必须同样使用 rem 才能在默认 90% 等 textScale 下保持零缩放跳动，且展开后锁定发件人字色。
    expect(previewMessageCss).toMatch(
      /\[data-update-member\]\s+\.lcd-row-who\s*>\s*\.lcd-tile\s*\{[\s\S]*?width:\s*1\.125rem;[\s\S]*?height:\s*1\.125rem;/,
    );
    expect(previewMessageCss).toMatch(
      /:root\[data-ui-style="preview"\]\s+\[data-update-member\]\s+\.lcd-row\s+\.lcd-row-name\s*\{\s*color:\s*var\(--color-text-primary\);\s*\}/,
    );
  });

  it("renders a progressive load-earlier bar for large expanded folds and triggers step/all callbacks", async () => {
    const events: LedgerEvent[] = Array.from({ length: 50 }, (_, idx) => ({
      id: `p${idx + 1}`,
      kind: "chat.message",
      ts: `2026-12-30T07:00:${String(idx % 60).padStart(2, "0")}Z`,
      by: idx % 2 === 0 ? "helper-2" : "developer",
      group_id: "g_local",
      data: { to: [idx % 2 === 0 ? "developer" : "helper-2"], text: `step ${idx + 1}` },
    }));
    const onShowMore = vi.fn();
    const choices = new Map<string, boolean>([["chatter:p1", true]]);

    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });
    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={new Map()}
              displayNameMap={new Map()}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
              onShowMore={onShowMore}
            />
          ))}
        </>,
      ),
    );

    const stepBtn = host.querySelector<HTMLButtonElement>(
      '[data-update-fold-more-step="chatter:p1"]',
    )!;
    const allBtn = host.querySelector<HTMLButtonElement>(
      '[data-update-fold-more-all="chatter:p1"]',
    )!;
    expect(stepBtn).not.toBeNull();
    expect(allBtn).not.toBeNull();
    expect(host.querySelectorAll("[data-update-member]")).toHaveLength(12);

    await act(async () => stepBtn.click());
    expect(onShowMore).toHaveBeenCalledWith("chatter:p1", 42);
    await act(async () => allBtn.click());
    expect(onShowMore).toHaveBeenCalledWith("chatter:p1", 50);

    // 剩余条数不超过步长（8 <= 30）时，只保留单一步进按钮，不重复渲染 Show all
    const almostDone = collapseInternalAgentChatter(events, {
      enabled: true,
      choices,
      visibleCounts: new Map([["chatter:p1", 42]]),
    });
    await act(async () =>
      root.render(
        <>
          {almostDone.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={new Map()}
              displayNameMap={new Map()}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
              onShowMore={onShowMore}
            />
          ))}
        </>,
      ),
    );
    expect(host.querySelector('[data-update-fold-more-step="chatter:p1"]')).not.toBeNull();
    expect(host.querySelector('[data-update-fold-more-all="chatter:p1"]')).toBeNull();
  });

  it("prefixes fold headers with topicLabel without duplicating channel names and shows member routes only for >2-party topics", async () => {
    const events: LedgerEvent[] = [
      // 3 人任务话题 T1443：折叠头应前置 T1443，展开后二级子行显示 → 收件人
      {
        id: "t1",
        kind: "chat.message",
        ts: "2026-12-30T08:00:00Z",
        by: "claude-1",
        group_id: "g_local",
        data: {
          to: ["antigravity-1"],
          text: "请先看下 T1443 渲染",
          refs: [{ kind: "task_ref", task_id: "T1443" }],
        },
      },
      {
        id: "t2",
        kind: "chat.message",
        ts: "2026-12-30T08:01:00Z",
        by: "antigravity-1",
        group_id: "g_local",
        data: { to: ["testagy"], text: "T1443 已修完请复测" },
      },
      {
        id: "t3",
        kind: "chat.message",
        ts: "2026-12-30T08:02:00Z",
        by: "testagy",
        group_id: "g_local",
        data: { to: ["claude-1"], reply_to: "t2", text: "复测通过" },
      },
      // 外部派单多条话题：participants 已含 Orca · Dispatch，不应重复前缀
      {
        id: "o1",
        kind: "chat.message",
        ts: "2026-12-30T08:03:00Z",
        by: "user",
        group_id: "g_local",
        data: {
          source_platform: "dispatch",
          source_user_name: "Orca · Dispatch",
          to: ["@foreman"],
          text: "派单 1",
        },
      },
      {
        id: "o2",
        kind: "chat.message",
        ts: "2026-12-30T08:04:00Z",
        by: "user",
        group_id: "g_local",
        data: {
          source_platform: "dispatch",
          source_user_name: "Orca · Dispatch",
          to: ["@foreman"],
          text: "派单 2",
        },
      },
    ];
    const choices = new Map<string, boolean>([["chatter:t1", true]]);
    const rows = collapseInternalAgentChatter(events, { enabled: true, choices });
    const displayNameMap = new Map([
      ["claude-1", "dev"],
      ["antigravity-1", "antigravity-1"],
      ["testagy", "testagy"],
    ]);

    await act(async () =>
      root.render(
        <>
          {rows.map((row) => (
            <InternalChatterRow
              key={row.id}
              message={row}
              actorById={new Map()}
              displayNameMap={displayNameMap}
              groupId="g_local"
              groupLabelById={{}}
              isDark
              taskById={new Map()}
              onToggle={vi.fn()}
            />
          ))}
        </>,
      ),
    );

    const taskHeader = host.querySelector('[data-update-fold="chatter:t1"]')!;
    const taskPreview = taskHeader.querySelector("[data-update-preview]")?.textContent || "";
    expect(taskPreview.startsWith("T1443 · ")).toBe(true);
    expect(taskPreview).toContain("testagy → dev");
    expect(taskPreview).toContain("复测通过");

    // 多人话题展开后二级子行显示 → 收件人
    const m1 = host.querySelector('[data-update-member="detail:t1"]')!;
    const m2 = host.querySelector('[data-update-member="detail:t2"]')!;
    const m3 = host.querySelector('[data-update-member="detail:t3"]')!;
    expect(m1.textContent).toContain("→ antigravity-1");
    expect(m2.textContent).toContain("→ testagy");
    expect(m3.textContent).toContain("→ dev");

    // 外部派单折叠头去重：Orca · Dispatch 只出现一次
    const dispatchHeader = host.querySelector('[data-update-fold="chatter:o1"]')!;
    const dispatchPreview =
      dispatchHeader.querySelector("[data-update-preview]")?.textContent || "";
    expect(dispatchPreview.split("Orca · Dispatch").length - 1).toBe(1);
    expect(dispatchPreview).toContain("派单 2");
  });
});
