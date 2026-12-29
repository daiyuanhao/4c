import { lazy } from "react";

type Renderer = typeof import("./MarkdownRenderer").MarkdownRenderer;
let available: Renderer | undefined;
let pending: Promise<{ default: Renderer }> | undefined;

function load() {
  return (pending ??= import("./MarkdownRenderer").then(
    ({ MarkdownRenderer }) => {
      available = MarkdownRenderer;
      return { default: MarkdownRenderer };
    },
    (error) => {
      pending = undefined;
      throw error;
    },
  ));
}

const deferred = lazy(load);

export function getMarkdownRenderer() {
  return available ?? deferred;
}

// Start after the composer mounts so a first formatted send can skip the
// plain-text fallback. A failed preload leaves normal on-demand loading intact.
export function prepareMarkdownRenderer() {
  if (!pending) void load().catch(() => {});
}
