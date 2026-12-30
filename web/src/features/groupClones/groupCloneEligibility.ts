import {
  isWebModelRuntime,
  supportsAcpMode,
  supportsStructuredMode,
  type Actor,
  type LedgerEvent,
} from "../../types";

export type GroupCloneDisabledCode = "remote" | "unsupported" | "missing";

export type GroupCloneEligibility =
  | { allowed: true; targetActor: Actor }
  | { allowed: false; code: GroupCloneDisabledCode };

const BROADCAST_SELECTORS = new Set(["@all", "@peers", "@foreman", "@chet", "user", "@user"]);

function isStructuredCloneableActor(actor: Actor): boolean {
  const runtime = String(actor.runtime || "")
    .trim()
    .toLowerCase();
  if (!runtime || isWebModelRuntime(runtime)) return false;
  if (String(actor.external_session_id || "").trim()) return false;
  const stateSource = String(actor.runtime_state_source || "")
    .trim()
    .toLowerCase();
  if (stateSource === "external_session") return false;
  const internalKind = String(actor.internal_kind || "")
    .trim()
    .toLowerCase();
  if (internalKind === "chet" || internalKind === "voice_secretary") return false;
  return supportsStructuredMode(runtime) || supportsAcpMode(runtime);
}

function findLocalForeman(actors: readonly Actor[]): Actor | null {
  const explicit = actors.find(
    (actor) =>
      actor.role === "foreman" &&
      actor.enabled !== false &&
      String(actor.internal_kind || "").trim() === "",
  );
  if (explicit) return explicit;
  const anyForeman = actors.find((actor) => actor.role === "foreman");
  if (anyForeman) return anyForeman;
  return (
    actors.find((actor) => actor.enabled !== false && isStructuredCloneableActor(actor)) ??
    actors[0] ??
    null
  );
}

function isRemoteEvent(event: LedgerEvent, localActorIds: ReadonlySet<string>): boolean {
  const data = (event.data ?? {}) as Record<string, unknown>;
  if (typeof data.src_group_id === "string" && data.src_group_id.trim()) return true;
  if (typeof data.src_instance_id === "string" && data.src_instance_id.trim()) return true;
  const sg = data.sg as Record<string, unknown> | undefined;
  const by = String(event.by || "").trim();
  if (by && by !== "user" && !localActorIds.has(by) && sg && typeof sg.author === "string") {
    return true;
  }
  return false;
}

/**
 * 依据契约 v1 第 3 节解析一条工作组消息是否可「分叉到新分身」，以及置灰时的精确原因。
 * 服务端创建接口仍会作为权威来源二次校验。
 */
export function resolveGroupCloneEligibility(
  event: LedgerEvent,
  actors: readonly Actor[],
  remoteActorIds?: ReadonlySet<string>,
): GroupCloneEligibility | null {
  if (event.kind !== "chat.message") return null;
  const eventId = typeof event.id === "string" ? event.id.trim() : "";
  const data = (event.data ?? {}) as Record<string, unknown>;
  if (!eventId || data._optimistic) return null;

  const localById = new Map(actors.map((actor) => [actor.id, actor]));
  const localIds = new Set(localById.keys());
  const by = String(event.by || "").trim();

  // 1. 远端共享/跨群消息：配置与凭据不在本机，禁止克隆且不悄悄换人。
  if (by !== "user" && (remoteActorIds?.has(by) || isRemoteEvent(event, localIds))) {
    return { allowed: false, code: "remote" };
  }

  // 2. 用户发的消息：按 `to` 中首个本机成员；若明确只 @ 了远端成员则返回 remote；无具体成员时退回本机 foreman。
  if (by === "user") {
    const rawTo = Array.isArray(data.to) ? data.to : [];
    const recipients = rawTo
      .map((entry) => String(entry || "").trim())
      .filter((entry) => entry.length > 0);
    const concrete = recipients.filter((entry) => !BROADCAST_SELECTORS.has(entry));

    if (concrete.length > 0) {
      for (const recipient of concrete) {
        const local = localById.get(recipient);
        if (local) {
          return isStructuredCloneableActor(local)
            ? { allowed: true, targetActor: local }
            : { allowed: false, code: "unsupported" };
        }
      }
      if (remoteActorIds && concrete.some((recipient) => remoteActorIds.has(recipient))) {
        return { allowed: false, code: "remote" };
      }
      return { allowed: false, code: "missing" };
    }

    const foreman = findLocalForeman(actors);
    if (!foreman) return { allowed: false, code: "missing" };
    return isStructuredCloneableActor(foreman)
      ? { allowed: true, targetActor: foreman }
      : { allowed: false, code: "unsupported" };
  }

  // 3. 本机成员发的消息：直接克隆该成员。
  const sender = localById.get(by);
  if (!sender) {
    return { allowed: false, code: "missing" };
  }
  return isStructuredCloneableActor(sender)
    ? { allowed: true, targetActor: sender }
    : { allowed: false, code: "unsupported" };
}
