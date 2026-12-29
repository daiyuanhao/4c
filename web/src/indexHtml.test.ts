import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";

// The daemon serves the UI under /ui/ and the branded touch icon at the root.
it("links the shell assets through the registered UI base path", () => {
  const source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  expect(source).toContain('href="%BASE_URL%logo.svg"');
  expect(source).toContain('href="%BASE_URL%manifest.webmanifest"');
  expect(source).toContain('href="/apple-touch-icon.png"');
});

it("embeds a compact dark/light-aware first-paint skeleton inside #root", () => {
  const source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const styleMatch = source.match(/<style data-cccc-boot-style>([\s\S]*?)<\/style>/);
  const rootMatch = source.match(/<div id="root">([\s\S]*?)<\/div>\s*<!--/);
  expect(styleMatch).not.toBeNull();
  expect(rootMatch).not.toBeNull();

  const styleCss = styleMatch![1];
  const rootHtml = rootMatch![1];
  expect(styleCss).toContain("html.dark");
  expect(styleCss).toContain("--b0");
  expect(rootHtml).toContain("data-cccc-boot");
  expect(rootHtml).toContain('aria-hidden="true"');

  // 压缩空白后校验有效载荷体积 <= 2KB，避免内联骨架膨胀拖慢首包。
  const compactPayload = `${styleCss}${rootHtml}`
    .replace(/\s*([{:;,}])\s*/g, "$1")
    .replace(/>\s+</g, "><")
    .replace(/\s+/g, " ")
    .trim();
  expect(Buffer.byteLength(compactPayload, "utf8")).toBeLessThanOrEqual(2048);
});
