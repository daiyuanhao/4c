import { apiJson, type ApiResponse } from "./base";
import { parseChetStatusValue, type ChetStatus } from "./chet";
import { chetRoute, MAIN_CHET_SESSION_ID } from "./chets";

export { MAIN_CHET_SESSION_ID };

/** 分叉来源：记录从哪个会话的哪条记录分叉而来。 */
export type ChetSessionBranchRef = { session_id: string; record_id: string };

/** 空字符串表示用运行时自己的默认值。 */
export type ChetSessionModelChoice = { model: string; effort: string };

/** 会话自己的模型；只在 Chet 仍使用同一运行时时生效。 */
export type ChetSessionModel = ChetSessionModelChoice & { runtime: string };

/** 单个分身独立的 Runtime 选择（二选一）：直接选默认 Runtime，或绑定已有 Runtime Profile。 */
export type ChetSessionRuntimeChoice =
  | { runtime: string }
  | { profile_id: string; profile_scope: string; profile_owner: string };

/** 单个 Chet 会话 Tab 的元数据与实时运行摘要（与 GET /api/v1/chet/sessions 对齐）。 */
export type ChetSessionSummary = {
  id: string;
  title: string;
  created_at: string | null;
  archived: boolean;
  branched_from: ChetSessionBranchRef | null;
  latest_result_id: string | null;
  /** null 或未提供表示跟随所属 Chet。 */
  runtime?: ChetSessionRuntimeChoice | null;
  /** 实际会使用的 Runtime 名；绑定的 Profile 已被删除时为 null。 */
  effective_runtime?: string | null;
  /** null 表示跟随 Chet 的设置。 */
  model?: ChetSessionModel | null;
  /** Chet 从这个会话另开的会话；目前只有主会话会有。 */
  opened?: ChetOpenedSession[];
  status: ChetStatus;
};

export type CreateChetSessionParams = {
  /** 客户端生成的 UUID，用于网络重试幂等去重。 */
  id: string;
  title?: string;
  branch_from?: ChetSessionBranchRef;
};

export type UpdateChetSessionParams = {
  title?: string;
  archived?: boolean;
  /** null 恢复为跟随所属 Chet 的 Runtime 设置。 */
  runtime?: ChetSessionRuntimeChoice | null;
  /** null 恢复为跟随 Chet 的设置。 */
  model?: ChetSessionModelChoice | null;
  /** 换模型或换 Runtime 需要重启会话时，放弃它没做完的工作。 */
  discardCurrentWork?: boolean;
};

export type ChetOpenedState =
  | "requested"
  | "running"
  | "needs_user"
  | "completed"
  | "failed"
  | "stopped";

/** 用户让 Chet 另开的会话，在主会话里显示为一张卡片。 */
export type ChetOpenedSession = {
  id: string;
  title: string;
  state: ChetOpenedState;
  created_at: string;
  ended_at: string | null;
  stop_requested: boolean;
  /** 结果开头，完整内容在该会话里。 */
  excerpt: string;
  truncated: boolean;
  error: string;
};

const OPENED_STATES: ReadonlySet<unknown> = new Set<ChetOpenedState>([
  "requested",
  "running",
  "needs_user",
  "completed",
  "failed",
  "stopped",
]);

export function isChetOpenedSessionEnded(item: Pick<ChetOpenedSession, "state">): boolean {
  return item.state === "completed" || item.state === "failed" || item.state === "stopped";
}

function parseOpened(value: unknown): ChetOpenedSession | null {
  if (!isObject(value) || typeof value.id !== "string" || typeof value.created_at !== "string") {
    return null;
  }
  if (!OPENED_STATES.has(value.state)) return null;
  return {
    id: value.id,
    title: typeof value.title === "string" ? value.title : "",
    state: value.state as ChetOpenedState,
    created_at: value.created_at,
    ended_at: typeof value.ended_at === "string" ? value.ended_at : null,
    stop_requested: value.stop_requested === true,
    excerpt: typeof value.excerpt === "string" ? value.excerpt : "",
    truncated: value.truncated === true,
    error: typeof value.error === "string" ? value.error : "",
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBranchRef(value: unknown): ChetSessionBranchRef | null {
  if (!isObject(value)) return null;
  const sessionId = typeof value.session_id === "string" ? value.session_id.trim() : "";
  const recordId = typeof value.record_id === "string" ? value.record_id.trim() : "";
  if (!sessionId || !recordId) return null;
  return { session_id: sessionId, record_id: recordId };
}

function parseSessionModel(value: unknown): ChetSessionModel | null {
  if (!isObject(value) || typeof value.runtime !== "string") return null;
  return {
    runtime: value.runtime,
    model: typeof value.model === "string" ? value.model : "",
    effort: typeof value.effort === "string" ? value.effort : "",
  };
}

function parseSessionRuntime(value: unknown): ChetSessionRuntimeChoice | null {
  if (!isObject(value)) return null;
  if (typeof value.profile_id === "string" && value.profile_id.trim()) {
    return {
      profile_id: value.profile_id.trim(),
      profile_scope:
        typeof value.profile_scope === "string" && value.profile_scope.trim()
          ? value.profile_scope.trim()
          : "global",
      profile_owner: typeof value.profile_owner === "string" ? value.profile_owner.trim() : "",
    };
  }
  if (typeof value.runtime === "string" && value.runtime.trim()) {
    return { runtime: value.runtime.trim() };
  }
  return null;
}

function parseSessionSummary(value: unknown): ChetSessionSummary | null {
  if (!isObject(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  const status = parseChetStatusValue(value.status);
  if (!status) return null;
  const hasEffectiveRuntime = Object.prototype.hasOwnProperty.call(value, "effective_runtime");
  const effectiveRuntime =
    typeof value.effective_runtime === "string" && value.effective_runtime.trim()
      ? value.effective_runtime.trim()
      : null;
  return {
    id,
    title: typeof value.title === "string" ? value.title : "",
    created_at: typeof value.created_at === "string" ? value.created_at : null,
    archived: value.archived === true,
    branched_from: parseBranchRef(value.branched_from),
    ...(Object.prototype.hasOwnProperty.call(value, "runtime")
      ? { runtime: parseSessionRuntime(value.runtime) }
      : {}),
    ...(hasEffectiveRuntime ? { effective_runtime: effectiveRuntime } : {}),
    model: parseSessionModel(value.model),
    latest_result_id:
      typeof value.latest_result_id === "string" && value.latest_result_id.trim()
        ? value.latest_result_id.trim()
        : null,
    ...(Array.isArray(value.opened)
      ? {
          opened: value.opened
            .map(parseOpened)
            .filter((item): item is ChetOpenedSession => item !== null),
        }
      : {}),
    status,
  };
}

function invalid<T>(message: string): ApiResponse<T> {
  return { ok: false, error: { code: "invalid_response", message } };
}

/** 读取某个 Chet 下的全部会话摘要（main 永远排第一位）。 */
export async function fetchChetSessions(
  chet?: string,
  signal?: AbortSignal,
): Promise<ApiResponse<ChetSessionSummary[]>> {
  const response = await apiJson<unknown>(chetRoute("/chet/sessions", chet), { signal });
  if (!response.ok) return response;
  const raw = isObject(response.result) ? response.result.sessions : undefined;
  if (!Array.isArray(raw)) return invalid("Chet sessions response is malformed");
  const parsed: ChetSessionSummary[] = [];
  for (const item of raw) {
    const entry = parseSessionSummary(item);
    if (!entry) return invalid("Chet session item is malformed");
    parsed.push(entry);
  }
  return { ok: true, result: parsed };
}

/** 停止 Chet 另开的会话；对话保留。 */
export async function stopChetOpenedSession(id: string): Promise<ApiResponse<ChetOpenedSession>> {
  const response = await apiJson<unknown>(`/api/v1/chet/children/${encodeURIComponent(id)}/stop`, {
    method: "POST",
  });
  if (!response.ok) return response;
  const child = parseOpened(isObject(response.result) ? response.result.child : undefined);
  return child ? { ok: true, result: child } : invalid("Chet session response is malformed");
}

/** 新建空白会话或从指定历史记录分叉新会话（仅建记录，首次发言才拉起进程）。 */
export async function createChetSession(
  params: CreateChetSessionParams,
  chet?: string,
): Promise<ApiResponse<ChetSessionSummary>> {
  const response = await apiJson<unknown>(chetRoute("/chet/sessions", chet), {
    method: "POST",
    body: JSON.stringify({
      id: params.id,
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.branch_from ? { branch_from: params.branch_from } : {}),
    }),
  });
  if (!response.ok) return response;
  const raw = isObject(response.result) ? response.result.session : undefined;
  const parsed = parseSessionSummary(raw);
  return parsed ? { ok: true, result: parsed } : invalid("Chet session response is malformed");
}

/** 重命名或归档/恢复会话（归档会停掉该会话进程并保留历史，main 不可归档）。 */
export async function updateChetSession(
  sessionId: string,
  params: UpdateChetSessionParams,
  chet?: string,
): Promise<ApiResponse<ChetSessionSummary>> {
  const response = await apiJson<unknown>(
    chetRoute(`/chet/sessions/${encodeURIComponent(sessionId)}`, chet),
    {
      method: "PATCH",
      body: JSON.stringify({
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.archived !== undefined ? { archived: params.archived } : {}),
        ...(params.runtime !== undefined ? { runtime: params.runtime } : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.discardCurrentWork ? { discard_current_work: true } : {}),
      }),
    },
  );
  if (!response.ok) return response;
  const raw = isObject(response.result) ? response.result.session : undefined;
  const parsed = parseSessionSummary(raw);
  return parsed ? { ok: true, result: parsed } : invalid("Chet session response is malformed");
}

/** 判断某个会话当前是否正在干活（准备中 / 排队中 / 执行中）。 */
export function isChetSessionWorking(session: Pick<ChetSessionSummary, "status">): boolean {
  return (
    session.status.working.length > 0 ||
    session.status.preparing.length > 0 ||
    session.status.queued.length > 0
  );
}
