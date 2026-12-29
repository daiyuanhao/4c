import { Suspense, useState, type ReactNode } from "react";
import type { MessageMentionToken, MessageTaskToken } from "../utils/mentionHighlight";
import { getMarkdownRenderer } from "./markdownRendererLoader";

type LazyMarkdownRendererProps = {
  content: string;
  isDark?: boolean;
  className?: string;
  invertText?: boolean;
  enableMermaid?: boolean;
  fallback?: ReactNode;
  resolveUrl?: (url: string, kind: "image" | "link") => string;
  onRendered?: () => void;
  mentionTokens?: readonly MessageMentionToken[];
  taskTokens?: readonly MessageTaskToken[];
  pathRoot?: string;
  onBringToTerminal?: (command: string) => void;
};

export function LazyMarkdownRenderer({
  content,
  isDark,
  className,
  invertText,
  enableMermaid = false,
  fallback = null,
  resolveUrl,
  onRendered,
  mentionTokens,
  taskTokens,
  pathRoot,
  onBringToTerminal,
}: LazyMarkdownRendererProps) {
  const [MarkdownRenderer] = useState(getMarkdownRenderer);
  return (
    <Suspense fallback={fallback}>
      <MarkdownRenderer
        content={content}
        isDark={isDark}
        className={className}
        invertText={invertText}
        enableMermaid={enableMermaid}
        resolveUrl={resolveUrl}
        onRendered={onRendered}
        mentionTokens={mentionTokens}
        taskTokens={taskTokens}
        pathRoot={pathRoot}
        onBringToTerminal={onBringToTerminal}
      />
    </Suspense>
  );
}
