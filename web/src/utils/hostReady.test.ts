// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { notifyHostWorkspaceReady, resetHostWorkspaceReadyForTest } from "./hostReady";

function setHostBridge(postMessage?: (payload: { ready: true }) => void): void {
  if (!postMessage) {
    Reflect.deleteProperty(window, "webkit");
    return;
  }
  Reflect.set(window, "webkit", { messageHandlers: { ccccWorkspaceReady: { postMessage } } });
}

describe("notifyHostWorkspaceReady", () => {
  const originalWebkit = Reflect.get(window, "webkit");
  const originalRaf = window.requestAnimationFrame;

  beforeEach(() => {
    resetHostWorkspaceReadyForTest();
    setHostBridge();
  });

  afterEach(() => {
    resetHostWorkspaceReadyForTest();
    if (originalWebkit === undefined) {
      Reflect.deleteProperty(window, "webkit");
    } else {
      Reflect.set(window, "webkit", originalWebkit);
    }
    window.requestAnimationFrame = originalRaf;
    vi.restoreAllMocks();
  });

  it("普通浏览器无 webkit.messageHandlers 时静默返回 false", () => {
    expect(notifyHostWorkspaceReady()).toBe(false);
  });

  it("在双重 requestAnimationFrame 首帧绘制完成后通知宿主，且严格幂等", () => {
    const postMessage = vi.fn();
    setHostBridge(postMessage);

    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });

    // 首次调用进入排期，二次重复调用（如 StrictMode 或重渲染）被幂等忽略
    expect(notifyHostWorkspaceReady()).toBe(true);
    expect(notifyHostWorkspaceReady()).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    // 第一帧回调执行后注册第二帧，尚未发送
    frames.shift()?.(16);
    expect(postMessage).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    // 第二帧回调执行后发送 { ready: true }
    frames.shift()?.(32);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ ready: true });

    // 发送完成后的后续调用仍然幂等忽略
    expect(notifyHostWorkspaceReady()).toBe(false);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("宿主 postMessage 抛异常时静默降级不抛错", () => {
    const postMessage = vi.fn(() => {
      throw new Error("bridge torn down");
    });
    setHostBridge(postMessage);
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      cb(16);
      return 1;
    });

    expect(() => notifyHostWorkspaceReady()).not.toThrow();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
