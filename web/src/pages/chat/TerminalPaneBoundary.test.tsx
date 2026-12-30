// @vitest-environment happy-dom
import { act, lazy, Suspense, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { TerminalPaneBoundary } from "./TerminalPaneBoundary";
import { retryTerminalImport, TerminalRetry } from "./terminalRetry";
import { reloadForNewBuild } from "../../features/connect/reloadPage";
import { useComposerStore } from "../../stores/useComposerStore";
import { usePendingPageWork } from "../../stores/usePendingPageWork";
import { useUIStore } from "../../stores/useUIStore";
import { useWorkspaceNavigation } from "../../stores/workspaceNavigation";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../i18n", () => ({ default: { t: (key: string) => key } }));

let root: Root;
let host: HTMLDivElement;
let parent: { postMessage: ReturnType<typeof vi.fn> };
const webkitFailure = new TypeError("Importing a module script failed.");
function Broken({ error = webkitFailure }: { error?: Error }): never {
  throw error;
}
const reloads = () =>
  parent.postMessage.mock.calls.filter(([message]) => message.type === "reload").length;
const click = async (key: string) => {
  const button = [...host.querySelectorAll("button")].find((node) => node.textContent === key);
  if (!button) throw new Error(key);
  await act(async () => button.click());
};
const render = async (visible = true, error = webkitFailure) =>
  act(async () =>
    root.render(
      <TerminalPaneBoundary groupId="demo" visible={visible}>
        <Broken error={error} />
      </TerminalPaneBoundary>,
    ),
  );
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  parent = { postMessage: vi.fn() };
  vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
  const proof = btoa(
    JSON.stringify({
      frame_id: "frame",
      target_instance_id: "instance",
      target_device_id: "device",
      parent_origin: "https://example.test",
      expires_at: "2099-01-01T00:00:00Z",
      signature: "fixture",
    }),
  );
  window.history.replaceState(null, "", "/ui/connect?proof=" + encodeURIComponent(proof));
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  useComposerStore.setState(useComposerStore.getInitialState(), true);
  usePendingPageWork.setState({ owners: new Set(), hasUnsentReply: undefined });
  useWorkspaceNavigation.setState({ owners: new Set(), pending: null });
  useUIStore.setState(useUIStore.getInitialState(), true);
});

it("recovers a visible WebKit module error just once, even when a hidden panel becomes visible again", async () => {
  await render(false);
  expect(reloads()).toBe(0);
  await render();
  expect(reloads()).toBe(1);
  await render(false);
  await render();
  expect(reloads()).toBe(1);
  expect(host.textContent).not.toContain(webkitFailure.message);
});
it.each(["composer", "reply", "editing", "pending"])(
  "protects %s work and lets the user go back to messages",
  async (kind) => {
    if (kind === "composer") useComposerStore.setState({ composerText: "draft" });
    if (kind === "reply") usePendingPageWork.setState({ hasUnsentReply: () => true });
    if (kind === "editing") useWorkspaceNavigation.setState({ owners: new Set([Symbol()]) });
    if (kind === "pending") usePendingPageWork.setState({ owners: new Set([Symbol()]) });
    useUIStore.getState().setGroupWorkView("demo", "terminals");
    await render();
    expect(reloads()).toBe(0);
    expect(host.textContent).toContain("terminalKeepDraft");
    expect(host.textContent).not.toContain("refreshPage");
    await click("terminalBackToMessages");
    expect(useUIStore.getState().chatSessions.demo.workView).toBe("messages");
    if (kind === "composer") expect(useComposerStore.getState().composerText).toBe("draft");
  },
);
it("checks again before manual refresh and retries just the failed pane", async () => {
  window.sessionStorage.setItem("cccc_vite_preload_reload_at", String(Date.now()));
  const load = vi.fn().mockRejectedValue(webkitFailure);
  const alternate = vi.fn().mockResolvedValue({ default: () => <div>connected</div> });
  const Primary = lazy(load);
  const Retry = lazy(alternate);
  function Pane() {
    const Panel = useContext(TerminalRetry) ? Retry : Primary;
    return (
      <Suspense fallback={null}>
        <Panel />
      </Suspense>
    );
  }
  await act(async () =>
    root.render(
      <TerminalPaneBoundary visible groupId="demo">
        <Pane />
      </TerminalPaneBoundary>,
    ),
  );
  useComposerStore.setState({ composerText: "still editing" });
  await click("refreshPage");
  expect(reloads()).toBe(0);
  expect(alternate).not.toHaveBeenCalled();
  await click("terminalRetryPane");
  expect(load).toHaveBeenCalledTimes(1);
  expect(alternate).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("connected");
  expect(useComposerStore.getState().composerText).toBe("still editing");
});
it("does not loop on a persistently missing module or drop a pending reply", async () => {
  usePendingPageWork.setState({ hasUnsentReply: () => true });
  await render();
  await click("terminalRetryPane");
  expect(host.textContent).not.toContain("terminalRetryPane");
  expect(host.textContent).toContain("terminalBackToMessages");
  expect(reloads()).toBe(0);
  usePendingPageWork.setState({ hasUnsentReply: undefined });
  await render(false);
  await render(true);
  expect(reloads()).toBe(0);
  expect(host.textContent).toContain("terminalReloadHint");
  await click("refreshPage");
  expect(reloads()).toBe(1);
});

it("keeps a failed explicit retry local even when the automatic reload cooldown has elapsed", async () => {
  await render(false);
  await expect(
    retryTerminalImport(async () => {
      expect(reloadForNewBuild()).toBe(false);
      throw webkitFailure;
    }),
  ).rejects.toThrow(webkitFailure.message);
  expect(reloads()).toBe(0);
  expect(usePendingPageWork.getState().owners.size).toBe(0);
});
it("leaves ordinary errors to the existing boundary", async () => {
  await render(true, new Error("ordinary error"));
  expect(host.textContent).toContain("ordinary error");
  expect(reloads()).toBe(0);
});
