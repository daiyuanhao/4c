import { describe, expect, it } from "vite-plus/test";
import { getVisualViewportLayout } from "./useViewportHeight";

describe("getVisualViewportLayout", () => {
  it("follows the visual viewport when iOS pans it for the keyboard", () => {
    expect(getVisualViewportLayout(512, 684, 684, 0)).toEqual({
      height: "512px",
      offsetTop: "684px",
    });
  });

  it("rounds sub-pixel viewport metrics to avoid mobile scroll reflow jitter", () => {
    expect(getVisualViewportLayout(742.333, 0.4, 0.4, 0)).toEqual({
      height: "742px",
      offsetTop: "0px",
    });
  });

  it("ignores invalid viewport measurements", () => {
    expect(getVisualViewportLayout(0, 0, 0, 0)).toBeNull();
    expect(getVisualViewportLayout(Number.NaN, 0, 0, 0)).toBeNull();
  });
});
