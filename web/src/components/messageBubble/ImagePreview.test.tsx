// @vitest-environment happy-dom

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ImagePreview } from "./ImagePreview";
import { ImagePreviewFailure } from "./ImagePreviewFailure";
import { MessageAttachments } from "./MessageAttachments";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("ImagePreview fixed layout", () => {
  it("keeps the grid failure state inside the fixed preview height", () => {
    const markup = renderToStaticMarkup(
      <ImagePreviewFailure
        href="/api/v1/groups/g1/blobs/missing-image"
        downloadName="missing-image.png"
        alt="a-very-long-image-name-that-must-not-overlap.png"
        isUserMessage={false}
        isDark={false}
        layout="grid"
        height={128}
        title="Download image"
        unavailableLabel="Image preview unavailable"
        openOriginalLabel="Open the original image"
      />,
    );

    expect(markup).toContain("height:128px");
    expect(markup).toContain('download="missing-image.png"');
  });

  it("lets single hero raster images fit naturally without checkerboard letterbox bands", () => {
    const markup = renderToStaticMarkup(
      <ImagePreview
        resource={{
          panelGroupId: "g1",
          blobGroupId: "g1",
          messageKey: "e1",
          eventId: "e1",
          index: 0,
          blobPath: "state/blobs/wide",
          siblings: [],
        }}
        href="/api/v1/groups/g1/blobs/wide"
        downloadHref="/api/v1/groups/g1/blobs/wide?download=1"
        downloadName="wide.png"
        alt="wide.png"
        isSvg={false}
        isUserMessage={true}
        isDark={true}
        layout="hero"
      />,
    );

    expect(markup).toContain("max-height:224px");
    expect(markup).not.toContain("linear-gradient(45deg");
  });

  it("right-aligns detached attachments on user messages", () => {
    const markup = renderToStaticMarkup(
      <MessageAttachments
        attachments={[{ path: "state/blobs/wide", title: "wide.png", mime_type: "image/png" }]}
        blobGroupId="g1"
        panelGroupId="g1"
        isUserMessage={true}
        isDark={true}
        attachmentKeyPrefix="e1"
        downloadTitle={(name) => name}
      />,
    );

    expect(markup).toContain("items-end");
  });
});
