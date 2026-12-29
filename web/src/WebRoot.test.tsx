// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

// Each branch can unmount everything under it: a sign-in prompt, or an expired Connect frame.
const shell = vi.hoisted(() => ({ open: true }));
vi.mock("./App", () => ({ default: () => <div data-app /> }));
vi.mock("./components/AuthGate", () => ({
  AuthGate: ({ children }: { children: ReactNode }) =>
    shell.open ? children : <form data-login />,
}));
vi.mock("./features/connect/ConnectEmbeddedApp", () => ({
  ConnectEmbeddedApp: () => (shell.open ? <div data-app /> : <p data-reopen />),
}));

import { WebRoot } from "./WebRoot";
import { useComposerStore } from "./stores/useComposerStore";
import { beginPendingPageWork, usePendingPageWork } from "./stores/usePendingPageWork";
import { resetHostWorkspaceReadyForTest } from "./utils/hostReady";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function leaveIsBlocked() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it.each(["/ui/", "/ui/connect"])(
  "keeps warning before a reload while sends wait after %s unmounts the app",
  async (pathname) => {
    shell.open = true;
    useComposerStore.setState({
      failedSendsByGroup: {
        "g-a": [
          {
            id: "local-1",
            originGroupId: "g-a",
            destGroupId: "g-a",
            retryKey: null,
            composerText: "waiting",
            composerFiles: [],
            toText: "",
            replyTarget: null,
            quotedPresentationRef: null,
            quotedVoiceDocumentRef: null,
            messageMode: "send",
          },
        ],
      },
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<WebRoot pathname={pathname} />));
    expect(host.querySelector("[data-app]")).not.toBeNull();
    expect(leaveIsBlocked()).toBe(true);

    shell.open = false;
    await act(async () => root.render(<WebRoot pathname={pathname} />));
    expect(host.querySelector("[data-app]")).toBeNull();
    expect(leaveIsBlocked()).toBe(true);

    act(() => useComposerStore.setState({ failedSendsByGroup: {} }));
    expect(leaveIsBlocked()).toBe(false);
    await act(async () => root.unmount());
    host.remove();
  },
);

it("protects independent in-flight work synchronously, without guarding an ordinary draft", async () => {
  shell.open = true;
  useComposerStore.setState({ failedSendsByGroup: {}, composerText: "ordinary draft" });
  usePendingPageWork.setState({ owners: new Set() });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<WebRoot pathname="/ui/" />));
  expect(leaveIsBlocked()).toBe(false);

  // The listener must be in place before React renders another frame.
  const finishSend = beginPendingPageWork();
  expect(leaveIsBlocked()).toBe(true);
  const finishRecording = beginPendingPageWork();
  finishSend();
  finishSend();
  expect(leaveIsBlocked()).toBe(true);
  finishRecording();
  expect(leaveIsBlocked()).toBe(false);
  await act(async () => root.unmount());
  host.remove();
});

it("在 Connect 嵌入页首次绘制完成后向 iOS 发送一次 ccccWorkspaceReady，普通路径交由 AuthGate 控制", async () => {
  resetHostWorkspaceReadyForTest();
  const originalWebkit = Reflect.get(window, "webkit");
  const originalRaf = window.requestAnimationFrame;
  const postMessage = vi.fn();
  Reflect.set(window, "webkit", { messageHandlers: { ccccWorkspaceReady: { postMessage } } });
  const frames: FrameRequestCallback[] = [];
  window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });

  shell.open = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    // 普通路径下 AuthGate 被 mock 且不主动发信号时，WebRoot 自身不会在 checking 阶段抢发。
    await act(async () => root.render(<WebRoot pathname="/ui/" />));
    while (frames.length > 0) {
      frames.shift()?.(16);
    }
    expect(postMessage).not.toHaveBeenCalled();

    // Connect 嵌入页首次绘制后通知宿主。
    await act(async () => root.render(<WebRoot pathname="/ui/connect" />));
    expect(host.querySelector("[data-app]")).not.toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
    while (frames.length > 0) {
      frames.shift()?.(16);
    }
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ ready: true });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (originalWebkit === undefined) {
      Reflect.deleteProperty(window, "webkit");
    } else {
      Reflect.set(window, "webkit", originalWebkit);
    }
    window.requestAnimationFrame = originalRaf;
    resetHostWorkspaceReadyForTest();
  }
});
