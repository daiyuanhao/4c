// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  tokenId: "aaaa",
  groups: vi.fn(),
  session: vi.fn(),
  setToken: vi.fn(),
  clearToken: vi.fn(),
  authRequired: null as (() => void) | null,
  translate: (key: string) => key,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: state.translate }) }));
vi.mock("./auth/AuthTokenLoginForm", () => ({
  AuthTokenLoginForm: ({ onSubmit }: { onSubmit: (token: string) => void }) => (
    <button data-login onClick={() => onSubmit("next-token")}>
      login
    </button>
  ),
}));
vi.mock("../services/api", () => ({
  shouldForceTokenLogin: () => false,
  clearAuthToken: state.clearToken,
  clearTransientAuthToken: vi.fn(),
  setAuthToken: state.setToken,
  clearForceTokenLogin: vi.fn(),
  isAuthRequiredErrorCode: (code: string) => code === "unauthorized",
  onAuthRequired: (handler: () => void) => {
    state.authRequired = handler;
    return () => {
      if (state.authRequired === handler) state.authRequired = null;
    };
  },
  fetchWebAccessSession: state.session,
  fetchGroups: state.groups,
}));

import {
  adoptPageCredential,
  resetComposerDraftKeepForTests,
  useComposerDraftKeep,
} from "../hooks/useComposerDraftKeep";
import { composerDraftEntryKey } from "../stores/composerDraftKeep";
import { useComposerStore } from "../stores/useComposerStore";
import { useUIStore } from "../stores/useUIStore";
import { resetHostWorkspaceReadyForTest } from "../utils/hostReady";
import { AuthGate } from "./AuthGate";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const frames: string[] = [];
function Workbench() {
  useComposerDraftKeep(true);
  const text = useComposerStore((s) => s.composerText);
  frames.push(text);
  return <p data-composer>{text}</p>;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  sessionStorage.clear();
  resetComposerDraftKeepForTests();
  useComposerStore.setState(useComposerStore.getInitialState(), true);
  useComposerStore.getState().switchGroup(null, "g-a");
  state.tokenId = "aaaa";
  state.setToken.mockReset();
  state.clearToken.mockReset();
  state.groups
    .mockReset()
    .mockResolvedValue({ ok: true, result: { groups: [{ group_id: "g-a" }] } });
  state.session
    .mockReset()
    .mockImplementation(async () => ({
      ok: true,
      result: {
        web_access_session: {
          login_active: true,
          current_browser_signed_in: true,
          is_admin: true,
          principal_kind: "token",
          user_id: "shared-label",
          token_id: state.tokenId,
        },
      },
    }));
  frames.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // Token A has been working in this page and left a kept entry.
  adoptPageCredential("token:aaaa");
  useUIStore.setState({ webIdentityKey: "token:aaaa" });
  useComposerStore.getState().setComposerText("A's unsent words");
  await act(async () =>
    root.render(
      <AuthGate>
        <Workbench />
      </AuthGate>,
    ),
  );
  await act(async () => {
    await Promise.resolve();
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function signInAgainAs(tokenId: string) {
  // A mid-session 401 replaces the app with the sign-in form; then the next token signs in.
  expect(state.authRequired).not.toBeNull();
  await act(async () => state.authRequired?.());
  expect(host.querySelector("[data-composer]")).toBeNull();
  state.tokenId = tokenId;
  frames.length = 0;
  await act(async () => (host.querySelector("[data-login]") as HTMLButtonElement).click());
  await act(async () => {
    await Promise.resolve();
  });
}

it("shows another token none of the previous token's unsent words, from the first frame", async () => {
  expect(host.querySelector("[data-composer]")?.textContent).toBe("A's unsent words");
  expect(sessionStorage.getItem(composerDraftEntryKey("g-a"))).not.toBeNull();

  await signInAgainAs("bbbb");

  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every((text) => text === "")).toBe(true);
  expect(useUIStore.getState().webIdentityKey).toBe("token:bbbb");
  expect(sessionStorage.getItem(composerDraftEntryKey("g-a"))).toBeNull();
});

it("keeps the same token's unsent words when it signs in again", async () => {
  await signInAgainAs("aaaa");
  expect(frames[0]).toBe("A's unsent words");
  expect(host.querySelector("[data-composer]")?.textContent).toBe("A's unsent words");
});

it("does not re-store the plaintext token when post-login cookie verification fails", async () => {
  expect(state.authRequired).not.toBeNull();
  await act(async () => state.authRequired?.());
  state.setToken.mockClear();
  state.clearToken.mockClear();
  state.groups.mockResolvedValueOnce({
    ok: false,
    error: { code: "unauthorized", message: "cookie missing" },
  });

  await act(async () => (host.querySelector("[data-login]") as HTMLButtonElement).click());
  await act(async () => {
    await Promise.resolve();
  });

  expect(state.setToken).toHaveBeenCalledTimes(1);
  expect(state.clearToken).toHaveBeenCalledTimes(1);
});

it.each([
  { label: "authenticated workbench", ok: true, selector: "[data-composer]" },
  { label: "token login form", ok: false, selector: "[data-login]" },
])(
  "renders the boot skeleton while checking and notifies iOS only after entering $label",
  async ({ ok, selector }) => {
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

    let resolveSession!: (value: unknown) => void;
    state.session.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSession = resolve;
        }),
    );

    const localHost = document.createElement("div");
    document.body.append(localHost);
    const localRoot = createRoot(localHost);
    try {
      await act(async () =>
        localRoot.render(
          <AuthGate>
            <Workbench />
          </AuthGate>,
        ),
      );

      // 鉴权期间继续渲染首屏骨架，绝不提前通知宿主撤去快照。
      expect(localHost.querySelector("[data-cccc-boot]")).not.toBeNull();
      while (frames.length > 0) {
        frames.shift()?.(16);
      }
      expect(postMessage).not.toHaveBeenCalled();

      await act(async () => {
        resolveSession(
          ok
            ? {
                ok: true,
                result: {
                  web_access_session: {
                    login_active: true,
                    current_browser_signed_in: true,
                    is_admin: true,
                    principal_kind: "token",
                    user_id: "shared-label",
                    token_id: "aaaa",
                  },
                },
              }
            : { ok: false, error: { code: "unauthorized", message: "auth required" } },
        );
        await Promise.resolve();
      });

      expect(localHost.querySelector("[data-cccc-boot]")).toBeNull();
      expect(localHost.querySelector(selector)).not.toBeNull();
      while (frames.length > 0) {
        frames.shift()?.(16);
      }
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith({ ready: true });
    } finally {
      await act(async () => localRoot.unmount());
      localHost.remove();
      if (originalWebkit === undefined) {
        Reflect.deleteProperty(window, "webkit");
      } else {
        Reflect.set(window, "webkit", originalWebkit);
      }
      window.requestAnimationFrame = originalRaf;
      resetHostWorkspaceReadyForTest();
    }
  },
);
