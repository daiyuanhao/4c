/**
 * 将划词选中的文本格式化为 Markdown 引用块并追加到输入框草稿中，
 * 支持连续引用多段内容，并在末尾保留空行方便立即输入正文。
 */
export function formatQuotedSelectionForComposer(
  existingText: string,
  selectedText: string,
): string {
  const normalized = selectedText
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+|\n+$/g, "")
    .trim();
  if (!normalized) return existingText;
  const quoted = normalized
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  const trimmedExisting = existingText.replace(/\s+$/, "");
  if (!trimmedExisting) return `${quoted}\n\n`;
  return `${trimmedExisting}\n\n${quoted}\n\n`;
}
