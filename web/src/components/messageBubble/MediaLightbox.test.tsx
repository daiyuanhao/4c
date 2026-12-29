// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MediaLightbox } from "./MediaLightbox";
import { AttachmentLightbox } from "./AttachmentLightbox";
import { MessageLinkPreview } from "./MessageLinkPreview";
import { useAttachmentPreviewStore } from "../../stores/useAttachmentPreviewStore";
import { groupMessagesVisible, useUIStore } from "../../stores/useUIStore";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  useUIStore.setState({
    activeTab: "chat",
    chatSessions: {},
    isSmallScreen: false,
    workspaceFileViewerGroupId: "",
    chatObscuringViews: 0,
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

it("treats chat as hidden while an image is expanded and releases it on close", () => {
  const render = (open: boolean) =>
    act(() =>
      root.render(
        <MediaLightbox open={open} onClose={() => {}} dialogLabel="Image" title="image.png" image>
          <img src="/fixture.png" alt="Fixture" />
        </MediaLightbox>,
      ),
    );
  render(false);
  expect(groupMessagesVisible("g1", useUIStore.getState())).toBe(true);
  render(true);
  expect(document.querySelector("[data-media-lightbox]")).not.toBeNull();
  expect(groupMessagesVisible("g1", useUIStore.getState())).toBe(false);
  render(false);
  expect(groupMessagesVisible("g1", useUIStore.getState())).toBe(true);
});
afterEach(() => {
  act(() => root.unmount());
  useAttachmentPreviewStore.setState({ sets: {}, viewing: null });
  host.remove();
  vi.unstubAllGlobals();
});

it.each(["attachment", "link"])(
  "keeps the %s preview open on blank canvas clicks and taps",
  async (kind) => {
    const store = useAttachmentPreviewStore;
    const close = vi.fn();
    const title = "wide.png";
    const href = "blob:example";
    const bounds = { width: 900, height: 600 };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly notify: ResizeObserverCallback) {}
        observe() {
          this.notify(
            [{ contentRect: bounds } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        disconnect() {}
      },
    );
    await act(async () => {
      if (kind === "link") {
        root.render(
          <MessageLinkPreview
            preview={{ kind: "image", href, label: title }}
            isDark={false}
            onClose={close}
          />,
        );
      } else {
        store
          .getState()
          .view(
            "g1",
            "m1",
            [
              {
                title,
                resource: {
                  kind: "attachment",
                  messageKey: "m1",
                  eventId: "m1",
                  index: 0,
                  media: "image",
                  blobGroupId: "g1",
                  blobPath: "",
                  localPreviewUrl: href,
                  isSvg: false,
                },
              },
            ],
            0,
          );
        root.render(<AttachmentLightbox groupId="g1" isDark={false} canOpenInPanel />);
      }
    });
    const viewport = document.querySelector<HTMLElement>("[data-graphic-canvas] [role=region]")!;
    viewport.setPointerCapture = vi.fn();
    Object.defineProperties(viewport, {
      clientWidth: { value: bounds.width },
      clientHeight: { value: bounds.height },
    });
    const image = viewport.querySelector("img")!;
    Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 100 } });
    await act(async () => void image.dispatchEvent(new Event("load")));
    for (const pointerType of ["mouse", "touch"]) {
      await act(async () => {
        for (const type of ["pointerdown", "pointerup", "click"]) {
          viewport.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 1,
              button: 0,
              pointerType,
              clientX: 25,
              clientY: 24,
              bubbles: true,
            }),
          );
        }
      });
      expect(close).not.toHaveBeenCalled();
      expect(document.querySelector("[data-media-lightbox]")).not.toBeNull();
    }
    expect(viewport.setPointerCapture).toHaveBeenCalledTimes(2);
    const button = document.querySelector<HTMLButtonElement>(
      '[data-media-actions] button[aria-label="common:close"]',
    )!;
    await act(async () => button.click());
    if (kind === "link") expect(close).toHaveBeenCalledOnce();
    else expect(store.getState().viewing).toBeNull();
  },
);

it("wraps focus that leaves the player forward, but lets a backward pass go through", () => {
  act(() =>
    root.render(
      <MediaLightbox
        open
        onClose={() => {}}
        dialogLabel="Video player"
        title="clip.mp4"
        downloadHref="/download/clip.mp4"
        downloadName="clip.mp4"
      >
        <video controls />
      </MediaLightbox>,
    ),
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const guard = dialog.querySelector<HTMLElement>("[data-focus-guard]")!;
  const download = dialog.querySelector<HTMLAnchorElement>('a[download="clip.mp4"]')!;
  const hint = document.getElementById(dialog.getAttribute("aria-describedby")!)!;
  expect(hint.textContent).toBe("videoPreviewHint");

  // Tabbing past the player's last control.
  act(() => guard.focus());
  expect(document.activeElement).toBe(download);

  // Shift+Tab from the start passes through toward the player's controls.
  guard.dataset.focusPassThrough = "true";
  act(() => guard.focus());
  expect(document.activeElement).toBe(guard);
  expect(guard.dataset.focusPassThrough).toBeUndefined();
});
