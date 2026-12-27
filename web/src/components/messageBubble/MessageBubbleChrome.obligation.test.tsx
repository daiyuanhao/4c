// @vitest-environment happy-dom
import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import chatEn from "../../i18n/locales/en/chat.json";
import commonEn from "../../i18n/locales/en/common.json";
import { MessageBubble } from "../MessageBubble";

const i18n = createInstance();

beforeAll(async () => {
  await i18n
    .use(initReactI18next)
    .init({
      lng: "en",
      fallbackLng: "en",
      defaultNS: "chat",
      resources: { en: { chat: chatEn, common: commonEn } },
      interpolation: { escapeValue: false },
    });
});

type Outcome = { replied: boolean; cancelled: boolean };

function renderSummary(outcomes: Record<string, Outcome>, readOnly = false) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MessageBubble
        actorById={new Map()}
        actors={[]}
        displayNameMap={new Map()}
        agentState={null}
        taskById={new Map()}
        isDark={false}
        readOnly={readOnly}
        groupId="g"
        groupLabelById={{}}
        onReply={vi.fn()}
        onShowRecipients={vi.fn()}
        event={{
          id: "event-1",
          kind: "chat.message",
          by: "worker",
          data: { text: "Question", to: Object.keys(outcomes), message_mode: "request_reply" },
          _obligation_status: Object.fromEntries(
            Object.entries(outcomes).map(([id, outcome]) => [
              id,
              { reply_requested: true, delivery_state: "", ...outcome },
            ]),
          ),
        }}
      />
    </I18nextProvider>,
  );
  const label = Array.from(host.querySelectorAll("span")).find((span) =>
    /^Reply \d+\/\d+/.test(span.textContent ?? ""),
  );
  const button = host.querySelector<HTMLButtonElement>('button[aria-label^="Show reply status"]');
  const pill = label?.parentElement;
  const text = label?.textContent;
  return {
    text,
    name: button?.getAttribute("aria-label") ?? null,
    tone: pill?.getAttribute("data-obligation-state"),
  };
}

const cancelled = { replied: false, cancelled: true };

describe("reply progress summary", () => {
  it("reads the same counts as plain text in a read-only view", () => {
    expect(renderSummary({ a: cancelled }, true)).toEqual({
      text: "Reply 0/1 · 1 cancelled",
      name: null,
      tone: "closed",
    });
  });
});

describe("undelivered message", () => {
  function renderDelivery(
    states: Record<
      string,
      { state: string; reason?: string; code?: string; waitingReason?: string }
    >,
    options: { readOnly?: boolean; mode?: string } = {},
  ) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MessageBubble
          actorById={new Map()}
          actors={[]}
          displayNameMap={new Map([["peer1", "Reviewer"]])}
          agentState={null}
          taskById={new Map()}
          isDark={false}
          readOnly={options.readOnly}
          groupId="g"
          groupLabelById={{}}
          onReply={vi.fn()}
          onShowRecipients={vi.fn()}
          event={{
            id: "event-1",
            kind: "chat.message",
            by: "user",
            data: { text: "Hello", to: Object.keys(states), message_mode: options.mode ?? "send" },
            _obligation_status: Object.fromEntries(
              Object.entries(states).map(([id, { state, reason, code, waitingReason }]) => [
                id,
                {
                  replied: false,
                  reply_requested: false,
                  cancelled: false,
                  delivery_state: state,
                  delivery_reason: reason,
                  delivery_reason_code: code,
                  waiting_reason: waitingReason,
                },
              ]),
            ),
          }}
        />
      </I18nextProvider>,
    );
    return Array.from(host.querySelectorAll<HTMLElement>('[data-status-tone="error"]'));
  }

  it("offers no action in a read-only view", () => {
    const [label] = renderDelivery({ peer1: { state: "failed" } }, { readOnly: true });

    expect(label.tagName).toBe("SPAN");
    expect(label.textContent).toBe("Delivery failed for Reviewer");
  });
});

describe("queued busy delivery", () => {
  function renderHost(
    states: Record<string, { state: string; waitingReason?: string }>,
    options: { readOnly?: boolean; mode?: string } = {},
  ) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MessageBubble
          actorById={new Map()}
          actors={[]}
          displayNameMap={
            new Map([
              ["peer1", "Reviewer"],
              ["peer2", "Builder"],
            ])
          }
          agentState={null}
          taskById={new Map()}
          isDark={false}
          readOnly={options.readOnly}
          groupId="g"
          groupLabelById={{}}
          onReply={vi.fn()}
          onShowRecipients={vi.fn()}
          event={{
            id: "event-1",
            kind: "chat.message",
            by: "user",
            data: { text: "Hello", to: Object.keys(states), message_mode: options.mode ?? "send" },
            _obligation_status: Object.fromEntries(
              Object.entries(states).map(([id, { state, waitingReason }]) => [
                id,
                {
                  replied: false,
                  reply_requested: false,
                  cancelled: false,
                  delivery_state: state,
                  waiting_reason: waitingReason,
                },
              ]),
            ),
          }}
        />
      </I18nextProvider>,
    );
    return host;
  }

  it("shows a subtle queued note while waiting on actor_busy and clears it once accepted", () => {
    const queuedHost = renderHost({ peer1: { state: "", waitingReason: "actor_busy" } });
    const note = queuedHost.querySelector<HTMLElement>("[data-delivery-queued-busy]");
    expect(note?.textContent).toBe("Queued · sends after this turn");
    expect(
      queuedHost
        .querySelector("[data-delivery-prioritize]")
        ?.getAttribute("data-delivery-prioritize"),
    ).toBe("peer1");
    for (const options of [{ readOnly: true }, { mode: "mail" }]) {
      expect(
        renderHost(
          { peer1: { state: "failed", waitingReason: "actor_busy" } },
          options,
        ).querySelector("[data-delivery-prioritize]"),
      ).toBeNull();
    }
    expect(queuedHost.querySelector('[data-status-tone="error"]')).toBeNull();

    const acceptedHost = renderHost({ peer1: { state: "accepted" } });
    expect(acceptedHost.querySelector("[data-delivery-queued-busy]")).toBeNull();
    expect(acceptedHost.querySelector("[data-delivery-prioritize]")).toBeNull();
  });

  it("names the queued recipient when a multi-recipient message is partially queued", () => {
    const host = renderHost({
      peer1: { state: "accepted" },
      peer2: { state: "", waitingReason: "actor_busy" },
    });
    expect(host.querySelectorAll("[data-delivery-prioritize]")).toHaveLength(1);
    expect(
      host.querySelector("[data-delivery-prioritize]")?.getAttribute("data-delivery-prioritize"),
    ).toBe("peer2");
    expect(host.querySelector("[data-delivery-queued-busy]")?.textContent).toBe(
      "Queued (Builder) · sends after this turn",
    );
  });
});
