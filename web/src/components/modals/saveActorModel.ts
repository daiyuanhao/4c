import { updateActor } from "../../services/api/actors";
import type { Actor } from "../../types";
import { formatDaemonError } from "../../utils/daemonErrorText";
import { resumeRefusalErrorText } from "../../utils/resumeRefusal";
import { commandOverrideForRuntime } from "./runtimeProfileControlsModel";

type Result =
  | { ok: true; restart: boolean }
  | { ok: false; needsBusyConfirm: true; error?: never }
  | { ok: false; error: string; needsBusyConfirm?: never };

/** Both member pickers must get consent before interrupting work. The owner
 * checks again because a turn may start while the picker is open. */
export async function saveActorModel(
  groupId: string,
  actor: Actor,
  running: boolean,
  command: string,
  confirmed: boolean,
  t: (key: string) => string,
): Promise<Result> {
  if (running && !confirmed && actor.effective_working_state === "working") {
    return { ok: false, needsBusyConfirm: true };
  }
  const response = await updateActor(
    groupId,
    actor.id,
    undefined,
    commandOverrideForRuntime(actor.runtime || "", actor.runtime_mode || "default", command),
    undefined,
    running ? { applyLive: true, ...(confirmed ? { discardCurrentWork: true } : {}) } : undefined,
  );
  if (!response.ok) {
    if (response.error.code === "actor_model_busy") return { ok: false, needsBusyConfirm: true };
    const refusal = resumeRefusalErrorText(t, response.error, "actors:runtimeModelNotApplied");
    return { ok: false, error: refusal || formatDaemonError(response.error) };
  }
  // Older daemons report busy as a successful update that still needs a restart.
  if (running && !confirmed && response.result?.live_reason === "busy") {
    return { ok: false, needsBusyConfirm: true };
  }
  return { ok: true, restart: running && response.result?.applied_live !== true };
}
