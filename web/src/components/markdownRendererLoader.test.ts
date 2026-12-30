import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.doUnmock("./MarkdownRenderer");
  vi.resetModules();
});

it("loads once when requested and makes the prepared renderer available on first paint", async () => {
  const renderer = () => null;
  const load = vi.fn(() => ({ MarkdownRenderer: renderer }));
  vi.doMock("./MarkdownRenderer", load);
  const { getMarkdownRenderer, prepareMarkdownRenderer } = await import("./markdownRendererLoader");

  await vi.dynamicImportSettled();
  expect(load).not.toHaveBeenCalled();
  const cold = getMarkdownRenderer();
  prepareMarkdownRenderer();
  prepareMarkdownRenderer();
  expect(getMarkdownRenderer()).toBe(cold);
  await vi.dynamicImportSettled();
  expect(load).toHaveBeenCalledTimes(1);
  expect(getMarkdownRenderer()).toBe(renderer);
});

it("keeps the fallback and lets the next attempt retry a failed preload", async () => {
  vi.doMock("./MarkdownRenderer", () => {
    throw new Error("offline");
  });
  const { getMarkdownRenderer, prepareMarkdownRenderer } = await import("./markdownRendererLoader");
  const cold = getMarkdownRenderer();
  prepareMarkdownRenderer();
  await vi.dynamicImportSettled();
  expect(getMarkdownRenderer()).toBe(cold);

  const renderer = () => null;
  vi.doMock("./MarkdownRenderer", () => ({ MarkdownRenderer: renderer }));
  prepareMarkdownRenderer();
  await vi.dynamicImportSettled();
  expect(getMarkdownRenderer()).toBe(renderer);
});
