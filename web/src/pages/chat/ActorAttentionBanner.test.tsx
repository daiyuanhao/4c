// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Actor } from "../../types";
import { ActorAttentionBanner } from "./ActorAttentionBanner";
import { resolveActorAttentionIssue } from "./actorAttentionIssue";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

describe("ActorAttentionBanner", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("extracts human-readable headless error, confirmation, and fallback issues while skipping idle actors", () => {
    const t = (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key;

    expect(
      resolveActorAttentionIssue(
        {
          id: "design",
          title: "design",
          enabled: true,
          running: true,
          effective_working_state: "idle",
        },
        t,
      ),
    ).toBeNull();

    const stuckWithReason = resolveActorAttentionIssue(
      {
        id: "dev",
        title: "dev",
        enabled: true,
        running: true,
        effective_working_state: "error",
        effective_working_reason: "API rate limit exceeded (429)",
      },
      t,
    );
    expect(stuckWithReason).toMatchObject({
      actorId: "dev",
      tone: "error",
      summary: "API rate limit exceeded (429)",
    });

    // 纯内部机器码不应直接吐给用户，回退到标准多语种文案
    const machineCodeOnly = resolveActorAttentionIssue(
      {
        id: "dev",
        title: "dev",
        enabled: true,
        running: true,
        effective_working_state: "stuck",
        effective_working_reason: "headless_turn_stalled",
      },
      t,
    );
    expect(machineCodeOnly?.summary).toBe("Stuck");

    const fallbackIssue = resolveActorAttentionIssue(
      {
        id: "dev",
        title: "dev",
        enabled: true,
        running: true,
        fallback_auto_error: "Fallback profile missing API key",
      },
      t,
    );
    expect(fallbackIssue).toMatchObject({
      tone: "error",
      summary: "Fallback profile missing API key",
    });
  });

  it.each(["ECONNREFUSED", "API Error: connect ECONNREFUSED"])(
    "shows a refused connection only after the runtime reports an error (%s)",
    async (reason) => {
      const actor: Actor = {
        id: "dev",
        running: true,
        enabled: true,
        effective_working_state: "error",
        effective_working_reason: reason,
      };
      const show = async (current: Actor) =>
        act(async () =>
          root.render(<ActorAttentionBanner actors={[current]} onOpenActor={vi.fn()} />),
        );
      await show(actor);
      const item = host.querySelector('[data-actor-attention-item="dev"]');
      expect(item?.textContent).toContain("Connection refused");
      expect(item?.textContent).toContain("proxy");
      expect(item?.getAttribute("title")).toContain("ECONNREFUSED");
      await show({ ...actor, effective_working_state: "working" });
      expect(host.querySelector("[data-actor-attention-banner]")).toBeNull();
    },
  );

  it("renders banner with open action and dismisses by fingerprint until reason changes", async () => {
    const onOpenActor = vi.fn();
    const actors: Actor[] = [
      {
        id: "dev",
        title: "dev",
        enabled: true,
        running: true,
        effective_working_state: "error",
        effective_working_reason: "Connection reset by upstream",
      },
    ];

    await act(async () => {
      root.render(<ActorAttentionBanner actors={actors} onOpenActor={onOpenActor} />);
    });

    const item = host.querySelector('[data-actor-attention-item="dev"]');
    expect(item?.textContent).toContain("dev");
    expect(item?.textContent).toContain("Connection reset by upstream");

    const openBtn = host.querySelector<HTMLButtonElement>('[data-actor-attention-open="dev"]')!;
    await act(async () => openBtn.click());
    expect(onOpenActor).toHaveBeenCalledWith("dev");

    const dismissBtn = host.querySelector<HTMLButtonElement>(
      '[data-actor-attention-dismiss="dev"]',
    )!;
    await act(async () => dismissBtn.click());
    expect(host.querySelector("[data-actor-attention-banner]")).toBeNull();

    // 当出现新的不同报错时，自动重新展示
    await act(async () => {
      root.render(
        <ActorAttentionBanner
          actors={[
            { ...actors[0], effective_working_reason: "Token expired, please sign in again" },
          ]}
          onOpenActor={onOpenActor}
        />,
      );
    });
    expect(host.querySelector('[data-actor-attention-item="dev"]')?.textContent).toContain(
      "Token expired, please sign in again",
    );
  });
});
