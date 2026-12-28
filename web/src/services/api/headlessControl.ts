import { apiJson } from "./base";
import type { AcpPermission } from "./codexVoice";

export type HeadlessControlState = {
  generation: string;
  permissions: AcpPermission[];
  working: boolean;
};

export type HeadlessTurnTarget = { generation: string; turnId: string };

function headlessControlUrl(groupId: string, actorId: string): string {
  return `/api/v1/groups/${encodeURIComponent(groupId)}/actors/${encodeURIComponent(actorId)}/headless/control`;
}

export async function fetchHeadlessControlState(
  groupId: string,
  actorId: string,
  signal?: AbortSignal,
) {
  return apiJson<{ state: HeadlessControlState | null }>(headlessControlUrl(groupId, actorId), {
    signal,
  });
}

export async function sendHeadlessControl(
  groupId: string,
  actorId: string,
  generation: string,
  command:
    | { action: "cancel" }
    | { action: "cancel_turn"; turn_id: string }
    | { action: "permission"; request_id: string; allow: boolean }
    | { action: "interaction"; request_id: string; response: unknown },
  options?: { idempotencyKey?: string },
) {
  const payload = options?.idempotencyKey
    ? { ...command, generation, idempotency_key: options.idempotencyKey }
    : { ...command, generation };
  return apiJson<{ cancelled?: boolean; responded?: boolean }>(
    headlessControlUrl(groupId, actorId),
    { method: "POST", body: JSON.stringify(payload) },
  );
}

/**
 * A displayed turn is bound at render time. Never retry it as an untargeted cancel.
 * The composer can also cancel an early prompt before a turn has been announced.
 */
export async function cancelHeadlessTurn(
  groupId: string,
  actorId: string,
  target?: HeadlessTurnTarget,
): Promise<{ ok: true; cancelled: boolean } | { ok: false; message: string }> {
  let generation = target?.generation;
  if (!target) {
    const stateResp = await fetchHeadlessControlState(groupId, actorId);
    if (!stateResp.ok) return { ok: false, message: stateResp.error.message };
    generation = stateResp.result.state?.generation;
  }
  if (!generation?.trim()) return { ok: true, cancelled: false };
  const cancelResp = await sendHeadlessControl(
    groupId,
    actorId,
    generation,
    target ? { action: "cancel_turn", turn_id: target.turnId } : { action: "cancel" },
  );
  if (!cancelResp.ok) {
    return { ok: false, message: cancelResp.error.message };
  }
  return { ok: true, cancelled: Boolean(cancelResp.result.cancelled) };
}
