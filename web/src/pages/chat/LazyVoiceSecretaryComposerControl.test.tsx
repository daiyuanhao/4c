// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { VoiceSecretaryComposerControlProps } from "./VoiceSecretaryComposerControl";

const mountedProps = vi.hoisted(() => [] as VoiceSecretaryComposerControlProps[]);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

vi.mock("./VoiceSecretaryComposerControl", () => ({
  VoiceSecretaryComposerControl: (props: VoiceSecretaryComposerControlProps) => {
    mountedProps.push(props);
    return (
      <div
        data-full-voice-secretary
        data-initial-action={props.initialAction ?? ""}
        data-initially-open={String(Boolean(props.initiallyOpen))}
      />
    );
  },
}));

import { LazyVoiceSecretaryComposerControl } from "./LazyVoiceSecretaryComposerControl";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mountedProps.length = 0;
  window.sessionStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.sessionStorage.clear();
});

describe("LazyVoiceSecretaryComposerControl", () => {
  it("stays on the lightweight shell on initial render and activates with the clicked action", async () => {
    await act(async () =>
      root.render(
        <LazyVoiceSecretaryComposerControl
          isDark={false}
          selectedGroupId="g_alpha"
          busy=""
          variant="assistantRow"
        />,
      ),
    );

    expect(host.querySelector("[data-full-voice-secretary]")).toBeNull();
    expect(mountedProps).toHaveLength(0);

    const recordButton = host.querySelector<HTMLButtonElement>("[data-voice-row-record]");
    expect(recordButton).not.toBeNull();

    await act(async () => {
      recordButton!.click();
    });

    const full = host.querySelector("[data-full-voice-secretary]");
    expect(full).not.toBeNull();
    expect(full?.getAttribute("data-initial-action")).toBe("record");
  });

  it("mounts the full control immediately when an active voice ask notice exists in sessionStorage", async () => {
    window.sessionStorage.setItem(
      "cccc_voice_ask_notice:g_beta",
      JSON.stringify({ requestId: "req-1", hidden: false }),
    );

    await act(async () =>
      root.render(
        <LazyVoiceSecretaryComposerControl
          isDark={false}
          selectedGroupId="g_beta"
          busy=""
          variant="assistantRow"
        />,
      ),
    );

    expect(host.querySelector("[data-full-voice-secretary]")).not.toBeNull();
  });
});
