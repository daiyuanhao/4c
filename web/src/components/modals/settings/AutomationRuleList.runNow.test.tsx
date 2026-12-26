// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AutomationRule } from "../../../types";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { AutomationRuleList } from "./AutomationRuleList";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const notifyRule: AutomationRule = {
  id: "standup",
  enabled: false,
  scope: "group",
  to: ["@foreman"],
  trigger: { kind: "interval", every_seconds: 7200 },
  action: { kind: "notify", snippet_ref: "standup" },
};
const stateRule: AutomationRule = {
  id: "night",
  enabled: true,
  scope: "group",
  to: [],
  trigger: { kind: "at", at: "2026-11-08T00:00:00Z" },
  action: { kind: "group_state", state: "paused" },
};

async function render(
  props: Partial<React.ComponentProps<typeof AutomationRuleList>> & { rules: AutomationRule[] },
) {
  const { rules, ...rest } = props;
  await act(async () => {
    root.render(
      <AutomationRuleList
        isDark={false}
        visibleRules={rules}
        status={{}}
        rulesBusy={false}
        showCompletedRules
        completedRuleIds={[]}
        onToggleShowCompleted={vi.fn()}
        onClearCompleted={vi.fn()}
        onToggleRuleEnabled={vi.fn()}
        onEditRule={vi.fn()}
        onDeleteRule={vi.fn()}
        {...rest}
      />,
    );
  });
}

const runButtons = () =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => button.textContent === "ruleList.runNow",
  );

it("offers Run now on notification rules only, including a disabled one", async () => {
  const onRunRule = vi.fn();
  await render({ rules: [notifyRule, stateRule], onRunRule, groupState: "active" });
  const buttons = runButtons();
  expect(buttons).toHaveLength(1);
  expect(buttons[0].disabled).toBe(false);
  expect(buttons[0].title).toBe("ruleList.runNowHint");
  await act(async () => buttons[0].click());
  expect(onRunRule).toHaveBeenCalledWith("standup");
});

it.each([
  ["paused", "automation.runPaused"],
  ["stopped", "automation.runStopped"],
])("blocks Run now while the Group is %s and says why", async (groupState, hint) => {
  await render({ rules: [notifyRule], onRunRule: vi.fn(), groupState });
  const [button] = runButtons();
  expect(button.disabled).toBe(true);
  expect(button.title).toBe(hint);
});

it("shows the outcome of a run on that rule only", async () => {
  await render({
    rules: [notifyRule, { ...notifyRule, id: "other" }],
    onRunRule: vi.fn(),
    groupState: "active",
    runNotice: { ruleId: "other", text: "Sent to claude-1.", tone: "ok" },
  });
  const notices = host.querySelectorAll("[data-status-tone=ok]");
  expect(notices).toHaveLength(1);
  expect(notices[0].textContent).toBe("Sent to claude-1.");
  expect(notices[0].closest("div[class]")?.parentElement?.textContent).toContain("other");
});

it("groups active, blocked/expired, and collapsible history rules with human-readable titles and message previews", async () => {
  const longBody =
    "Check deployment smoke tests after release.\nSecond line of details.\nThird line for full expansion check.";
  const rules: AutomationRule[] = [
    {
      id: "helpers-t440-1226",
      enabled: true,
      scope: "group",
      to: ["helpers"],
      trigger: { kind: "interval", every_seconds: 900 },
      action: { kind: "notify", message: longBody },
    },
    {
      id: "expired-at-1",
      enabled: true,
      scope: "group",
      to: ["helpers"],
      trigger: { kind: "at", at: "2020-01-01T00:00:00Z" },
      action: { kind: "notify", title: "Release check", message: "Verify release" },
    },
    {
      id: "stale-off-at",
      enabled: false,
      scope: "group",
      to: ["helpers"],
      trigger: { kind: "at", at: "2020-01-01T00:00:00Z" },
      action: { kind: "notify", message: "Old reminder" },
    },
  ];
  await render({
    rules,
    showCompletedRules: false,
    completedRuleIds: ["expired-at-1", "stale-off-at"],
    status: {
      "helpers-t440-1226": { next_fire_at: "2099-01-01T00:00:00Z" },
      "expired-at-1": {
        expired: true,
        suppressed_reason: "no_recipient",
        suppressed_detail: { kind: "targets_disabled", targets: ["helpers"] },
      },
      "stale-off-at": { expired: true },
    },
    serverNow: "2026-12-26T17:00:00Z",
  });

  // 生效中置顶：用正文首句作主标题，绝不显示「输入的消息」废话，且长消息可展开。
  const activeSection = host.querySelector('[data-rule-section="active"]')!;
  expect(activeSection.textContent).toContain("Check deployment smoke tests after");
  expect(activeSection.textContent).not.toContain("ruleList.typedMessage");
  const toggleBtn = activeSection.querySelector<HTMLButtonElement>(
    '[data-rule-message-toggle="helpers-t440-1226"]',
  )!;
  expect(toggleBtn.textContent).toBe("ruleList.expandMessage");
  await act(async () => toggleBtn.click());
  expect(toggleBtn.textContent).toBe("ruleList.collapseMessage");

  // 受阻与已过期区明确标为已过期（带具体抑制原因）。
  const attentionSection = host.querySelector('[data-rule-section="attention"]')!;
  expect(attentionSection.textContent).toContain("Release check");
  expect(attentionSection.textContent).toContain("ruleList.expiredLabel");
  expect(attentionSection.textContent).toContain("ruleList.expiredWithReason");

  // 过期且已关闭规则默认折叠在历史区，且计入清理历史按钮。
  expect(host.querySelector('[data-automation-rule="stale-off-at"]')).toBeNull();
  expect(host.querySelector("[data-clear-automation-history]")).not.toBeNull();
  const historyToggle = host.querySelector<HTMLButtonElement>("[data-rule-history-toggle]")!;
  expect(historyToggle.getAttribute("aria-expanded")).toBe("false");
});
