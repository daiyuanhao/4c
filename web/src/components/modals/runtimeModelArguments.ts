import type { ModelRuntime } from "./runtimeModelCommand";

type Word = { text: string; raw: string };
type Option = {
  kind: "model" | "effort";
  value: string;
  raw: string;
  flag: string;
  inline: boolean;
};

// The API splits shell words. Read a quoted value as one word, keeping the
// original spelling for arguments the picker does not edit.
function words(command: string) {
  const result: Word[] = [];
  let i = 0;
  while (i < command.length) {
    if (/\s/.test(command[i])) {
      i++;
      continue;
    }
    const start = i;
    if (command[i] === "#") return { result, tail: command.slice(i) };
    let text = "";
    let quote = "";
    while (i < command.length && (quote || !/\s/.test(command[i]))) {
      const ch = command[i++];
      if (ch === quote) {
        quote = "";
      } else if (!quote && (ch === "'" || ch === '"')) {
        quote = ch;
      } else if (ch === "\\" && quote !== "'" && i < command.length) {
        const escaped = command[i++];
        if (escaped === "\n") continue;
        if (quote && !'\\$"`'.includes(escaped)) text += "\\";
        text += escaped;
      } else {
        text += ch;
      }
    }
    if (quote) return null;
    if (text === "--") return { result, tail: command.slice(start) };
    result.push({ text, raw: command.slice(start, i) });
  }
  return { result, tail: "" };
}

export function runtimeModelArguments(command: string, runtime?: ModelRuntime) {
  const parsed = words(command);
  if (!parsed) return null;
  const { result: args, tail } = parsed;
  const parts: Array<string | Option> = [];
  let model: Option | undefined;
  let effort: Option | undefined;
  for (let i = 0; i < args.length; i++) {
    const { text, raw } = args[i];
    const flag = /^(--model|-m|--config|-c|--effort)(?:=(.*))?$/.exec(text);
    if (!flag) {
      parts.push(raw);
      continue;
    }
    const inline = flag[2] !== undefined;
    const value = inline ? flag[2] : args[i + 1]?.text;
    const isModel = flag[1] === "--model" || flag[1] === "-m";
    let selected: string | undefined;
    if (isModel && value && /^[^-\s"'][^\s"']*$/.test(value)) {
      selected = value;
    } else if (runtime === "codex" && (flag[1] === "-c" || flag[1] === "--config")) {
      selected = /^model_reasoning_effort\s*=\s*(["']?)([A-Za-z_-]+)\1$/.exec(
        value?.trim() ?? "",
      )?.[2];
    } else if (
      runtime === "claude" &&
      flag[1] === "--effort" &&
      /^[A-Za-z_-]+$/.test(value ?? "")
    ) {
      selected = value;
    }
    if (!selected) {
      parts.push(raw);
      continue;
    }
    const option: Option = {
      kind: isModel ? "model" : "effort",
      raw: inline ? raw : raw + " " + args[i + 1].raw,
      flag: flag[1],
      value: selected,
      inline,
    };
    if (!inline) i++;
    parts.push(option);
    // Codex takes the first model and the last effort override.
    if (isModel) model ??= option;
    else effort = option;
  }
  return { parts, model, effort, tail };
}
