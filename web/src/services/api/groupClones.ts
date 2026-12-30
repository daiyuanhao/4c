import { apiJson, type ApiResponse } from "./base";
import { parseChetStatusValue, type ChetStatus } from "./chet";
import type { ChetSessionModel, ChetSessionModelChoice } from "./chetSessions";
import type { ActorAvatarBadge } from "../../types";
import { normalizeAvatarBadge } from "../../utils/actorAvatarBadge";

/** 被克隆源消息与源成员信息（与 GET /api/v1/groups/{gid}/clones 对齐）。 */
export type GroupCloneSource = {
  event_id: string;
  actor_id: string;
  actor_title: string;
  avatar_url: string | null;
  avatar_badge?: ActorAvatarBadge | null;
  runtime?: string;
  available: boolean;
};

/** 单个工作组独立分身摘要。 */
export type GroupCloneSummary = {
  id: string;
  group_id: string;
  title: string;
  created_at: string | null;
  source: GroupCloneSource;
  runtime: string;
  /** null 表示跟随源成员默认模型配置。 */
  model: ChetSessionModel | null;
  /** 仅当分叉后登记过新的用户输入时为 true，用于区分空白秒删与轻量确认。 */
  has_user_turns: boolean;
  latest_result_id: string | null;
  status: ChetStatus;
};

/** 分叉时从主群带入的上下文消息快照（独立于分身自身 history）。 */
export type GroupCloneContextMessage = {
  event_id: string;
  by: string;
  by_title: string;
  text: string;
  ts: string | null;
};

export type GroupCloneDetail = { clone: GroupCloneSummary; context: GroupCloneContextMessage[] };

export type CreateGroupCloneParams = {
  /** 前端生成的客户端 UUID，用于网络重试幂等去重。 */
  id: string;
  source_event_id: string;
  title?: string;
};

export type UpdateGroupCloneParams = {
  title?: string;
  /** null 恢复为跟随源成员默认模型。 */
  model?: ChetSessionModelChoice | null;
  /** 切模型需重启时是否放弃当前未完成回合。 */
  discardCurrentWork?: boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function groupClonesRoute(groupId: string, suffix = ""): string {
  return `/api/v1/groups/${encodeURIComponent(groupId)}/clones${suffix}`;
}

function parseCloneModel(value: unknown): ChetSessionModel | null {
  if (!isObject(value) || typeof value.runtime !== "string" || !value.runtime.trim()) return null;
  return {
    runtime: value.runtime,
    model: typeof value.model === "string" ? value.model : "",
    effort: typeof value.effort === "string" ? value.effort : "",
  };
}

function parseCloneSource(value: unknown): GroupCloneSource | null {
  if (
    !isObject(value) ||
    typeof value.event_id !== "string" ||
    typeof value.actor_id !== "string"
  ) {
    return null;
  }
  return {
    event_id: value.event_id,
    actor_id: value.actor_id,
    actor_title:
      typeof value.actor_title === "string" && value.actor_title.trim()
        ? value.actor_title
        : value.actor_id,
    avatar_url:
      typeof value.avatar_url === "string" && value.avatar_url.trim() ? value.avatar_url : null,
    avatar_badge: normalizeAvatarBadge(value.avatar_badge),
    runtime:
      typeof value.runtime === "string" && value.runtime.trim() ? value.runtime.trim() : undefined,
    available: value.available !== false,
  };
}

function parseClone(value: unknown): GroupCloneSummary | null {
  if (!isObject(value) || typeof value.id !== "string" || !value.id.trim()) return null;
  const source = parseCloneSource(value.source);
  if (!source) return null;
  const status = parseChetStatusValue(value.status);
  if (!status) return null;
  return {
    id: value.id,
    group_id: typeof value.group_id === "string" ? value.group_id : "",
    title: typeof value.title === "string" ? value.title : "",
    created_at:
      typeof value.created_at === "string" && value.created_at.trim() ? value.created_at : null,
    source,
    runtime: typeof value.runtime === "string" ? value.runtime : "",
    model: parseCloneModel(value.model),
    has_user_turns: value.has_user_turns === true,
    latest_result_id:
      typeof value.latest_result_id === "string" && value.latest_result_id.trim()
        ? value.latest_result_id
        : null,
    status,
  };
}

function parseContextMessage(value: unknown): GroupCloneContextMessage | null {
  if (!isObject(value) || typeof value.event_id !== "string") return null;
  return {
    event_id: value.event_id,
    by: typeof value.by === "string" ? value.by : "",
    by_title:
      typeof value.by_title === "string" && value.by_title.trim()
        ? value.by_title
        : typeof value.by === "string"
          ? value.by
          : "",
    text: typeof value.text === "string" ? value.text : "",
    ts: typeof value.ts === "string" && value.ts.trim() ? value.ts : null,
  };
}

function malformed(message: string): ApiResponse<never> {
  return { ok: false, error: { code: "invalid_response", message } };
}

/** 仅识别后端尚未支持工作组分身路由的 404，不把业务级 404 当旧后端。 */
export function isGroupClonesRouteMissing(
  error?: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const code = String(error.code || "")
    .trim()
    .toLowerCase();
  if (
    code === "group_not_found" ||
    code === "group_clone_not_found" ||
    code === "group_clone_source_missing" ||
    code === "group_clone_source_remote" ||
    code === "group_clone_source_unsupported" ||
    code === "group_clone_source_gone" ||
    code === "group_clone_limit" ||
    code === "group_clone_delete_failed"
  ) {
    return false;
  }
  return (
    code === "http_404" ||
    code === "not_found" ||
    code === "route_not_found" ||
    code === "404" ||
    /^http\s*404\b/i.test(String(error.message || "").trim())
  );
}

export function isGroupCloneWorking(clone: GroupCloneSummary): boolean {
  return (
    clone.status.preparing.length > 0 ||
    clone.status.queued.length > 0 ||
    clone.status.working.length > 0
  );
}

export async function fetchGroupClones(
  groupId: string,
): Promise<ApiResponse<{ clones: GroupCloneSummary[] }>> {
  const response = await apiJson<unknown>(groupClonesRoute(groupId));
  if (!response.ok) return response;
  if (!isObject(response.result) || !Array.isArray(response.result.clones)) {
    return malformed("Group clones response is malformed");
  }
  const clones = response.result.clones
    .map(parseClone)
    .filter((item): item is GroupCloneSummary => item !== null);
  return { ok: true, result: { clones } };
}

export async function createGroupClone(
  groupId: string,
  params: CreateGroupCloneParams,
): Promise<ApiResponse<{ clone: GroupCloneSummary }>> {
  const body: Record<string, unknown> = { id: params.id, source_event_id: params.source_event_id };
  if (typeof params.title === "string") body.title = params.title;
  const response = await apiJson<unknown>(groupClonesRoute(groupId), {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!response.ok) return response;
  if (!isObject(response.result)) return malformed("Group clone creation response is malformed");
  const clone = parseClone(response.result.clone);
  if (!clone) return malformed("Group clone creation response is malformed");
  return { ok: true, result: { clone } };
}

export async function fetchGroupCloneDetail(
  groupId: string,
  cloneId: string,
): Promise<ApiResponse<GroupCloneDetail>> {
  const response = await apiJson<unknown>(
    groupClonesRoute(groupId, `/${encodeURIComponent(cloneId)}`),
  );
  if (!response.ok) return response;
  if (!isObject(response.result)) return malformed("Group clone detail response is malformed");
  const clone = parseClone(response.result.clone);
  if (!clone) return malformed("Group clone detail response is malformed");
  const rawContext = Array.isArray(response.result.context) ? response.result.context : [];
  const context = rawContext
    .map(parseContextMessage)
    .filter((item): item is GroupCloneContextMessage => item !== null);
  return { ok: true, result: { clone, context } };
}

export async function updateGroupClone(
  groupId: string,
  cloneId: string,
  params: UpdateGroupCloneParams,
): Promise<ApiResponse<{ clone: GroupCloneSummary }>> {
  const body: Record<string, unknown> = {};
  if (typeof params.title === "string") body.title = params.title;
  if (params.model !== undefined) body.model = params.model;
  if (params.discardCurrentWork) body.discard_current_work = true;
  const response = await apiJson<unknown>(
    groupClonesRoute(groupId, `/${encodeURIComponent(cloneId)}`),
    { method: "PATCH", body: JSON.stringify(body) },
  );
  if (!response.ok) return response;
  if (!isObject(response.result)) return malformed("Group clone update response is malformed");
  const clone = parseClone(response.result.clone);
  if (!clone) return malformed("Group clone update response is malformed");
  return { ok: true, result: { clone } };
}

export async function deleteGroupClone(
  groupId: string,
  cloneId: string,
): Promise<ApiResponse<{ id: string; deleted: boolean }>> {
  const response = await apiJson<unknown>(
    groupClonesRoute(groupId, `/${encodeURIComponent(cloneId)}`),
    { method: "DELETE" },
  );
  if (!response.ok) return response;
  return { ok: true, result: { id: cloneId, deleted: true } };
}
