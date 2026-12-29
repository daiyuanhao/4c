import { describe, expect, it } from "vite-plus/test";
import { formatRuntimeCommand } from "./runtimeProfileControlsModel";
import {
  formatComposerRuntimeSummary,
  groupAntigravityModelFamilies,
  matchAntigravityModel,
  parseComposerRuntimeDisplay,
  readEffort,
  readModel,
  splitAntigravityModelLabel,
  withModelSelection,
} from "./runtimeModelCommand";

const codex =
  "codex -c shell_environment_policy.inherit=all --dangerously-bypass-approvals-and-sandbox --search";

describe("Codex model arguments", () => {
  it("reads the model and effort in any supported spelling", () => {
    expect(readModel(`${codex} -m gpt-6.3-astra`)).toBe("gpt-6.3-astra");
    expect(readModel(`${codex} --model=gpt-6-luna`)).toBe("gpt-6-luna");
    expect(readModel(`${codex} --model "gpt-6-sol"`)).toBe("gpt-6-sol");
    expect(readModel(codex)).toBe("");
    expect(readEffort("codex", `${codex} -c model_reasoning_effort=high`)).toBe("high");
    expect(readEffort("codex", `${codex} -c 'model_reasoning_effort="xhigh"'`)).toBe("xhigh");
    expect(readEffort("codex", codex)).toBe("");
  });

  it.each([
    ["--config=model_reasoning_effort=high"],
    ['--config=model_reasoning_effort="high"'],
    ["--config", "model_reasoning_effort = 'high'"],
    ["-c", 'model_reasoning_effort = "high"'],
  ])("edits the existing Codex effort without appending a second one: %s", (...args) => {
    const original = formatRuntimeCommand(["codex", "--search", ...args]);
    expect(readEffort("codex", original)).toBe("high");
    expect(withModelSelection("codex", original, { model: "", effort: "max" })).toBe(
      "codex --search -c model_reasoning_effort=max",
    );
    expect(withModelSelection("codex", original, { model: "", effort: "" })).toBe("codex --search");
  });

  it("uses the last Codex override and preserves flag-like text inside quoted arguments", () => {
    const base = formatRuntimeCommand([
      "codex",
      "-c",
      'prompt="keep --model fake --config=model_reasoning_effort=low here"',
    ]);
    const command = `${base} --model=real -c model_reasoning_effort=high --config=model_reasoning_effort=max`;
    expect(readModel(command)).toBe("real");
    expect(readEffort("codex", command)).toBe("max");
    expect(withModelSelection("codex", command, { model: "next", effort: "low" })).toBe(
      `${base} --model=next -c model_reasoning_effort=low`,
    );
  });

  it("preserves unchanged selectors, their position and text after the option delimiter", () => {
    const original = "codex --model=old --search -- --model sample";
    expect(withModelSelection("codex", original, { model: "old", effort: "max" })).toBe(
      "codex --model=old --search -c model_reasoning_effort=max -- --model sample",
    );
    expect(readModel("codex -- --model sample")).toBe("");
    expect(
      withModelSelection("codex", "codex --model old --search", { model: "new", effort: "" }),
    ).toBe("codex --model new --search");
    const custom = "codex --config=model_reasoning_effort=max --search";
    expect(withModelSelection("codex", custom, { model: "new", effort: "max" })).toBe(
      custom + " -m new",
    );
  });

  it("replaces an earlier choice and keeps every other argument", () => {
    const chosen = withModelSelection(
      "codex",
      `${codex} -m gpt-6-luna -c model_reasoning_effort=low`,
      { model: "gpt-6.3-astra", effort: "medium" },
    );
    expect(chosen).toBe(`${codex} -m gpt-6.3-astra -c model_reasoning_effort=medium`);
  });

  it("returns to the Codex default when a value is cleared", () => {
    expect(
      withModelSelection("codex", `${codex} --model=gpt-6-luna -c model_reasoning_effort=high`, {
        model: "",
        effort: "",
      }),
    ).toBe(codex);
    expect(withModelSelection("codex", codex, { model: "gpt-6-sol", effort: "" })).toBe(
      `${codex} -m gpt-6-sol`,
    );
  });
});

describe("Claude model arguments", () => {
  const claude = 'claude --settings \'{"worktree":{"bgIsolation":"none"}}\'';

  it("does not edit options mentioned in a quoted system prompt", () => {
    const original = formatRuntimeCommand([
      "claude",
      "--append-system-prompt",
      "Don't edit --effort low or --model fake in this text",
    ]);
    expect(readModel(original)).toBe("");
    expect(readEffort("claude", original)).toBe("");
    expect(withModelSelection("claude", original, { model: "opus", effort: "max" })).toBe(
      original + " --model opus --effort max",
    );
  });

  it("writes --model and --effort and replaces an earlier choice", () => {
    const chosen = withModelSelection("claude", `${claude} --model sonnet --effort=low`, {
      model: "opus",
      effort: "high",
    });
    expect(chosen).toBe(`${claude} --model opus --effort high`);
    expect(readModel(chosen)).toBe("opus");
    expect(readEffort("claude", chosen)).toBe("high");
    expect(withModelSelection("claude", chosen, { model: "", effort: "" })).toBe(claude);
  });
});

describe("Antigravity model arguments", () => {
  it("writes only --model, since the effort is part of the model ID", () => {
    const base = "agy --dangerously-skip-permissions";
    const chosen = withModelSelection("antigravity", `${base} --model gemini-4-neon-low`, {
      model: "gemini-4-neon-high",
      effort: "max",
    });
    expect(chosen).toBe(`${base} --model gemini-4-neon-high`);
    expect(readEffort("antigravity", chosen)).toBe("");
  });
});

describe("formatComposerRuntimeSummary", () => {
  it("formats runtime, model, and reasoning effort for string and array commands", () => {
    expect(
      formatComposerRuntimeSummary({
        runtime: "codex",
        command: `${codex} -m gpt-5.4 -c model_reasoning_effort=high`,
      }),
    ).toBe("Codex · gpt-5.4 · high");

    expect(
      formatComposerRuntimeSummary({
        runtime: "codex",
        command: ["codex", "-m", "gpt-5.4", "-c", 'model_reasoning_effort="xhigh"'],
      }),
    ).toBe("Codex · gpt-5.4 · xhigh");

    expect(
      formatComposerRuntimeSummary({
        runtime: "claude",
        command: ["claude", "--model", "opus", "--effort", "max"],
      }),
    ).toBe("Claude Code · Opus · max");

    expect(
      formatComposerRuntimeSummary({
        runtime: "antigravity",
        command: "agy --dangerously-skip-permissions --model claude-opus-4-6-thinking",
      }),
    ).toBe("Antigravity · claude-opus-4-6-thinking");
  });

  it("splits Antigravity model labels into family + effort and groups variants for slider", () => {
    expect(splitAntigravityModelLabel("Gemini Neon (High)")).toEqual({
      family: "Gemini Neon",
      effort: "high",
    });
    expect(splitAntigravityModelLabel("Orchestrator (Neon)")).toEqual({
      family: "Orchestrator (Neon)",
      effort: "",
    });
    const families = groupAntigravityModelFamilies([
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)", is_default: false, efforts: [] },
      { id: "gemini-4-neon-low", label: "Gemini Neon (Low)", is_default: false, efforts: [] },
      { id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)", is_default: false, efforts: [] },
      {
        id: "gemini-pro-orchestrator-neon",
        label: "Orchestrator (Neon)",
        is_default: false,
        efforts: [],
      },
    ]);
    expect(families).toHaveLength(2);
    expect(families[0].family).toBe("Gemini Neon");
    expect(families[0].variants.map((v) => v.effort)).toEqual(["low", "high", "xhigh"]);
    expect(families[1].directId).toBe("gemini-pro-orchestrator-neon");

    const parsed = parseComposerRuntimeDisplay({
      runtime: "antigravity",
      command: "agy --model gemini-4-neon-high",
      models: [
        { id: "gemini-4-neon-high", label: "Gemini Neon (High)", is_default: false, efforts: [] },
      ],
      defaultText: "默认",
    });
    expect(parsed.primaryText).toBe("Gemini Neon");
    expect(parsed.secondaryText).toBe("High");
  });

  it("resolves Codex default model and default effort when command has no explicit flags", () => {
    const parsed = parseComposerRuntimeDisplay({
      runtime: "codex",
      command: "",
      models: [
        {
          id: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          is_default: true,
          default_effort: "medium",
          efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }],
        },
      ],
      defaultText: "默认",
    });
    expect(parsed.primaryText).toBe("GPT-6.3-Astra");
    expect(parsed.secondaryText).toBe("Medium");
  });

  it("omits CLI suffixes, falls back to distinct modelLabel, and handles defaults cleanly", () => {
    expect(formatComposerRuntimeSummary({ runtime: "antigravity", command: "" })).toBe(
      "Antigravity",
    );
    expect(
      formatComposerRuntimeSummary({
        runtime: "codex",
        command: "codex",
        modelLabel: "gpt-5.4-codex",
      }),
    ).toBe("Codex · gpt-5.4-codex");
    expect(
      formatComposerRuntimeSummary({ runtime: "codex", command: "codex", modelLabel: "Codex CLI" }),
    ).toBe("Codex");
    expect(formatComposerRuntimeSummary({ runtime: "" })).toBe("");
  });

  it("matches live effective_model + effective_effort for both split (agy handshake) and joined forms", () => {
    const agyModels = [
      { id: "gemini-4-neon-low", label: "Gemini Neon (Low)", is_default: false, efforts: [] },
      { id: "gemini-4-neon-high", label: "Gemini Neon (High)", is_default: false, efforts: [] },
      { id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)", is_default: false, efforts: [] },
    ];
    // 真实 agy 握手回报：effective_model="gemini-4-neon" + effective_effort="high"
    expect(matchAntigravityModel(agyModels, "gemini-4-neon", "high")?.id).toBe(
      "gemini-4-neon-high",
    );
    expect(matchAntigravityModel(agyModels, "gemini-4-neon-high", "")?.id).toBe(
      "gemini-4-neon-high",
    );

    const parsedWithModels = parseComposerRuntimeDisplay({
      runtime: "antigravity",
      command: "",
      effectiveModel: "gemini-4-neon",
      effectiveEffort: "high",
      models: agyModels,
      defaultText: "默认",
    });
    expect(parsedWithModels.primaryText).toBe("Gemini Neon");
    expect(parsedWithModels.secondaryText).toBe("High");

    // 模型列表尚未拉取时，依然直接呈现真实模型与强度，不回退「Antigravity 默认」
    const parsedWithoutModels = parseComposerRuntimeDisplay({
      runtime: "antigravity",
      command: "",
      effectiveModel: "gemini-4-neon",
      effectiveEffort: "high",
      defaultText: "默认",
    });
    expect(parsedWithoutModels.primaryText).toBe("gemini-4-neon");
    expect(parsedWithoutModels.secondaryText).toBe("High");

    // 跨运行时待重启态（command === null）下，后端上报真实运行模型也能展示
    const parsedPendingSwitch = parseComposerRuntimeDisplay({
      runtime: "claude",
      command: null,
      effectiveModel: "opus",
      effectiveEffort: "max",
      defaultText: "默认",
    });
    expect(parsedPendingSwitch.primaryText).toBe("Opus");
    expect(parsedPendingSwitch.secondaryText).toBe("Max");
  });
});
