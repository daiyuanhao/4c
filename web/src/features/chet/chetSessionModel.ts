import {
  readEffort,
  readModel,
  withModelSelection,
  type ModelRuntime,
} from "../../components/modals/runtimeModelCommand";
import type { ChetSessionModel, ChetSessionModelChoice } from "../../services/api/chetSessions";

/** The command a session runs: the Chet's own, with the session's model if it has one. */
export function chetSessionCommand(
  runtime: ModelRuntime,
  chetCommand: string,
  model: ChetSessionModel | null | undefined,
): string {
  // Model names belong to one Runtime; under another one the session follows the Chet.
  return model?.runtime === runtime ? withModelSelection(runtime, chetCommand, model) : chetCommand;
}

/** What to save for a session. `null` follows the Chet, as choosing the Chet's model does. */
export function chetSessionModelChoice(
  runtime: ModelRuntime,
  chetCommand: string,
  nextCommand: string,
): ChetSessionModelChoice | null {
  const model = readModel(nextCommand);
  const effort = readEffort(runtime, nextCommand);
  return model === readModel(chetCommand) && effort === readEffort(runtime, chetCommand)
    ? null
    : { model, effort };
}
