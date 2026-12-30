import { expect, it } from "vite-plus/test";
import { chetSessionCommand, chetSessionModelChoice } from "./chetSessionModel";

it("gives a session its own model and follows the Chet for the Chet's model", () => {
  const chet = "agy --dangerously-skip-permissions --model neon-high";
  const own = { runtime: "antigravity", model: "neon-low", effort: "" };
  const command = chetSessionCommand("antigravity", chet, own);
  expect(command).toBe("agy --dangerously-skip-permissions --model neon-low");
  expect(chetSessionCommand("codex", "codex", own)).toBe("codex");

  expect(chetSessionModelChoice("antigravity", chet, command)).toEqual({
    model: "neon-low",
    effort: "",
  });
  expect(chetSessionModelChoice("antigravity", chet, chet)).toBeNull();
  expect(chetSessionModelChoice("codex", "codex -m a", "codex")).toEqual({ model: "", effort: "" });
});
