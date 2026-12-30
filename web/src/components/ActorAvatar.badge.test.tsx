// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";
import { ActorAvatar } from "./ActorAvatar";

describe("ActorAvatar badge rendering and precedence", () => {
  it("follows previewUrl > avatarUrl > avatarBadge > runtime logo precedence", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <ActorAvatar
            runtime="claude"
            avatarBadge={{ text: "Fe", color: "amber" }}
            isDark={false}
            className="lcd-tile"
          />,
        ),
      );
      const badge = host.querySelector("[data-avatar-badge]");
      expect(badge?.textContent).toBe("Fe");
      expect(badge?.getAttribute("data-avatar-badge-color")).toBe("amber");
      expect(host.querySelector("svg")).toBeNull();

      // Uploaded image beats badge, and falling back on image error reveals badge.
      await act(async () =>
        root.render(
          <ActorAvatar
            runtime="claude"
            avatarUrl="/api/v1/groups/g/blobs/abc"
            avatarBadge={{ text: "Fe", color: "amber" }}
            isDark={false}
          />,
        ),
      );
      const img = host.querySelector("img");
      expect(img).not.toBeNull();
      expect(host.querySelector("[data-avatar-badge]")).toBeNull();
      await act(async () => img!.dispatchEvent(new Event("error")));
      expect(host.querySelector("[data-avatar-badge]")?.textContent).toBe("Fe");

      // Unsaved previewUrl beats both saved image and badge.
      await act(async () =>
        root.render(
          <ActorAvatar
            runtime="claude"
            previewUrl="blob:preview"
            avatarUrl="/api/v1/groups/g/blobs/abc"
            avatarBadge={{ text: "Fe", color: "amber" }}
            isDark={false}
          />,
        ),
      );
      expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:preview");
      expect(host.querySelector("[data-avatar-badge]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("renders ChetHead for Chet members over default avatarBadge, while still respecting uploaded images", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      // 主 Chet（chetId=""）即使后端预填了默认首字徽章，也优先展示 Bloub 毛绒头像。
      await act(async () =>
        root.render(
          <ActorAvatar
            chetId=""
            chetWorking
            runtime="claude"
            title="我的 Chet"
            avatarBadge={{ text: "我", color: "slate" }}
            isDark={false}
          />,
        ),
      );
      expect(host.querySelector('[data-avatar-chet="default"]')).not.toBeNull();
      expect(host.querySelector('[data-chet-head="working"]')).not.toBeNull();
      expect(host.querySelector("[data-avatar-badge]")).toBeNull();

      // 自定义上传图片仍然高于 ChetHead；加载失败后回退到 ChetHead。
      await act(async () =>
        root.render(
          <ActorAvatar
            chetId="nn"
            runtime="claude"
            title="nn"
            avatarUrl="/api/v1/groups/g/blobs/custom"
            avatarBadge={{ text: "N", color: "amber" }}
            isDark={false}
          />,
        ),
      );
      const img = host.querySelector("img");
      expect(img).not.toBeNull();
      expect(host.querySelector("[data-chet-head]")).toBeNull();
      await act(async () => img!.dispatchEvent(new Event("error")));
      expect(host.querySelector('[data-avatar-chet="nn"]')).not.toBeNull();
      expect(host.querySelector("[data-chet-head]")).not.toBeNull();
      expect(host.querySelector("[data-avatar-badge]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
