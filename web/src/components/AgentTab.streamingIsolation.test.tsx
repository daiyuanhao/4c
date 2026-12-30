// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Actor } from "../types";

const observed = vi.hoisted(() => ({ acpControls: [] as Array<{ permissionsOnly?: boolean }> }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("../hooks/useActorDisplayState", () => ({
  useActorDisplayState: () => ({ isRunning: true, workingState: "working" }),
}));
vi.mock("./agentTerminal/useAgentTerminalConnection", () => ({
  useAgentTerminalConnection: () => ({
    connectionStatus: "disconnected",
    terminalReady: false,
    terminalWritable: false,
    canSendInput: () => false,
  }),
}));
vi.mock("./headless/ActorAcpControls", () => ({
  ActorAcpControls: (props: { permissionsOnly?: boolean }) => {
    observed.acpControls.push({ permissionsOnly: props.permissionsOnly });
    return <span data-acp-permissions-only={String(Boolean(props.permissionsOnly))} />;
  },
}));
import { AgentTab } from "./AgentTab";
import { useObservabilityStore } from "../stores";

const actor = (id: string): Actor => ({
  id,
  runtime: "pi",
  enabled: true,
  running: true,
  runner_effective: "headless",
  runtime_state_source: "managed_session",
  effective_working_state: "working",
});
const noop = () => {};
let host: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;
const initialObservability = useObservabilityStore.getState();

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  observed.acpControls.length = 0;
  useObservabilityStore.setState({ loaded: initialObservability.loaded });
  vi.unstubAllGlobals();
});

it("no longer renders the standalone structured-output trace page for headless actors and keeps permission controls minimal", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: {} })));
  vi.stubGlobal("fetch", fetchSpy);
  useObservabilityStore.setState({ loaded: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <AgentTab
        actor={actor("a")}
        groupId="g"
        agentState={null}
        isVisible
        actorStatusProvisional={false}
        onQuit={noop}
        onLaunch={noop}
        onRelaunch={noop}
        onNewSession={noop}
        onEdit={noop}
        onRemove={noop}
        onInbox={noop}
        busy=""
        isDark={false}
        isSmallScreen={false}
      />,
    ),
  );
  // 结构化输出页（TOOL ACTIVITY / Cancel current task）已彻底移除，仅保留 permissionsOnly 审批兜底。
  expect(host.textContent).not.toContain("TOOL ACTIVITY");
  expect(host.textContent).not.toContain("headlessTraceToolActivity");
  expect(observed.acpControls.some((item) => item.permissionsOnly === true)).toBe(true);
  expect(fetchSpy).not.toHaveBeenCalled();
});
