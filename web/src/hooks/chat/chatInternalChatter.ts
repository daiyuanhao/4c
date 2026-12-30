import type { Actor, ChatMessageData, LedgerEvent, Task } from "../../types";
import {
  groupUpdates,
  updateDetailKey,
  updateFoldKey,
  type UpdateKind,
} from "../../utils/timelineUpdates";
import { CHET_PRINCIPAL, CHET_SELECTOR } from "../../utils/chetIdentity";
import { projectMessageMode } from "../../utils/crossGroupRecipients";
import type { WebModelDeliveryStatus } from "../../utils/webModelDeliveryStatus";
import { isConnectMessage, isCrossInstanceInboundMessage } from "../../utils/crossInstanceMessages";
import { isInboundCopy } from "../../utils/inboundCopy";

export interface InternalChatterGroupMeta {
  /** 基于组内首条消息 ID 生成的稳定标识，用于单组展开/收起状态追踪。 */
  groupId: string;
  open: boolean;
  /** 该连续协作段包含的全部原始消息（保持原时间顺序）。 */
  events: LedgerEvent[];
  /** 去重后的参与发言者标识（含已格式化的跨群对象，按出现顺序）。 */
  senders: string[];
  /** 去重后的收件人标识（含已格式化的跨群对象，按出现顺序）。 */
  recipients: string[];
  /** 该折叠段是否包含跨群/跨设备协同消息。 */
  hasCrossGroup?: boolean;
  /** 该折叠段是否包含共享工作组内的旁路协作消息（非发给本人/非公屏）。 */
  hasSharedGroup?: boolean;
}

export type ChatDisplayEvent = LedgerEvent & {
  /** A header keeps its own row while expanded members keep their original event IDs. */
  _chatterGroup?: InternalChatterGroupMeta;
  _chatterMember?: { key: string; open: boolean; solo?: boolean; last?: boolean };
};

export interface ChatterViewerContext {
  /** Current shared-group local member handle (`shared_group.handle`). */
  localUserHandle?: string | null;
  /** Active member Tab actor ID when viewing a 1-on-1 actor conversation. */
  directActorId?: string | null;
}

const LOCAL_USER_TARGETS = new Set(["user", "@user"]);
const BROADCAST_TARGETS = new Set(["@all", "all"]);
const INTERNAL_SOURCE_PLATFORMS = new Set(["group_bridge_session", "cccc_connect"]);

function normalizeTarget(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

function normalizeSharedUserHandle(raw: unknown): string {
  const normalized = normalizeTarget(raw);
  if (!normalized) return "";
  return normalized.startsWith("user:") ? normalized.slice(5).trim() : normalized;
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => String(item || "").trim()).filter(Boolean);
}

function isLocalUserIdentity(raw: unknown, localUserHandle: string): boolean {
  const id = normalizeTarget(raw);
  if (!id) return false;
  if (LOCAL_USER_TARGETS.has(id)) return true;
  return Boolean(localUserHandle) && id === `user:${localUserHandle}`;
}

function isOtherSharedHumanIdentity(raw: unknown, localUserHandle: string): boolean {
  if (!localUserHandle) return false;
  const id = normalizeTarget(raw);
  if (!id.startsWith("user:")) return false;
  const handle = id.slice(5).trim();
  return Boolean(handle) && handle !== localUserHandle;
}

function hasViewerVisibleTarget(targets: readonly string[], localUserHandle: string): boolean {
  return targets.some((target) => {
    const normalized = normalizeTarget(target);
    return BROADCAST_TARGETS.has(normalized) || isLocalUserIdentity(normalized, localUserHandle);
  });
}

function isHumanSenderId(raw: unknown): boolean {
  const id = String(raw || "")
    .trim()
    .toLowerCase();
  return !id || id === "user" || id === "system" || id.startsWith("user:");
}

function isCrossGroupAgentEvent(event: LedgerEvent, data: ChatMessageData): boolean {
  const sender = String(event.by || "").trim();
  return (
    sender.includes("::") ||
    INTERNAL_SOURCE_PLATFORMS.has(String(data.source_platform || "").trim()) ||
    isInboundCopy(event) ||
    isCrossInstanceInboundMessage(sender, data) ||
    isConnectMessage(data) ||
    Boolean(String(data.dst_group_id || "").trim()) ||
    Boolean(data.connect_message)
  );
}

function hasExternalSourceMetadata(sender: string, data: ChatMessageData): boolean {
  const sourcePlatform = String(data.source_platform || "").trim();
  if (sourcePlatform && !INTERNAL_SOURCE_PLATFORMS.has(sourcePlatform)) return true;
  if (isHumanSenderId(sender)) {
    const sourceUserName = String(data.source_user_name || "").trim();
    const sourceUserId = String(data.source_user_id || "").trim();
    if (sourceUserName || sourceUserId) return true;
  }
  return false;
}

/**
 * 判断消息是否属于可默认折叠收起的非主线旁路消息：
 * - Message 总窗口：展开本机本人（`user` / `@user` / `user:<localUserHandle>`）发出或发给本机本人、
 *   `@all` 以及共享群公屏（`group_chat`）；其他真人（`user:<otherHandle>`）单点指挥 AI、
 *   外部平台/派单网关、跨群/Connect 及 Agent 互聊默认折叠；
 * - 指定 Actor 窗口（`directActorId`，含 foreman）：当前 Actor 自己发出的消息（无论发给外部还是本机本人）
 *   以及本机本人发给当前 Actor、公屏与 `@all` 保持展开；其余发给当前 Actor 的外部输入
 *   （其他 AI / bridge / 外部派单 / 跨群 / Connect / 其他真人）默认折叠；
 * - `localUserHandle` 缺失或非共享群时对 `user:*` 发言保守降级不误折；待拍板问题卡片与流式输出永不折叠。
 */
export function isInternalAgentChatter(event: LedgerEvent, viewer?: ChatterViewerContext): boolean {
  if (!event || event.kind !== "chat.message") return false;
  if (event._streaming) return false;
  const sender = String(event.by || "").trim();
  const data = event.data as (ChatMessageData & { _optimistic?: unknown }) | undefined;
  if (!data || data._optimistic) return false;
  if (data.question) return false;
  // 共享群公屏群聊面向全体成员，保留展开。
  if (data.group_chat === true) return false;

  const localUserHandle = normalizeSharedUserHandle(viewer?.localUserHandle);
  const directActorId = String(viewer?.directActorId || "").trim();
  // 在指定 Actor 窗口（含 foreman）中，当前 Actor 自己对外或对 user 发出的消息均不折叠，
  // 仅折叠/聚合发给当前 Actor 的外部输入。
  if (directActorId && sender === directActorId) return false;
  const sourcePlatform = String(data.source_platform || "").trim();
  const externalInbound = hasExternalSourceMetadata(sender, data);

  const to = normalizeStringList(data.to);
  const dstTo = normalizeStringList(data.dst_to);
  const hasDestination = Boolean(
    String(data.dst_group_id || "").trim() || String(data.dst_instance_id || "").trim(),
  );

  // 普通人类发言（无外部平台/派单来源）：
  // - 本机本人（user / user:<localUserHandle>）、系统发言，或 handle 未知时的保守降级：保持展开；
  // - 已知共享群其他真人（user:<otherHandle>）单点指挥 AI 的旁路消息：非发给本人/@all 时默认折叠。
  if (isHumanSenderId(sender) && !externalInbound) {
    if (!isOtherSharedHumanIdentity(sender, localUserHandle)) {
      return false;
    }
    if (hasDestination) {
      const effectiveTargets = dstTo.length > 0 ? dstTo : to;
      return (
        effectiveTargets.length > 0 && !hasViewerVisibleTarget(effectiveTargets, localUserHandle)
      );
    }
    if (hasViewerVisibleTarget(to, localUserHandle)) return false;
    return directActorId ? true : to.length > 0;
  }

  const connectSenderId =
    data.connect_message?.sender?.id ??
    (sourcePlatform === "cccc_connect" ? data.source_user_id : undefined);
  if (connectSenderId && isHumanSenderId(connectSenderId) && !directActorId) return false;

  if (hasDestination) {
    // 跨组发送在源工作组账本里固定带本地可见性占位 to=["user"]，实际目标收件人在 dst_to 中。
    const effectiveTargets = dstTo.length > 0 ? dstTo : to;
    return (
      effectiveTargets.length > 0 && !hasViewerVisibleTarget(effectiveTargets, localUserHandle)
    );
  }

  if (hasViewerVisibleTarget(to, localUserHandle)) return false;

  // 外部接入消息省略 to 时默认投递给 @foreman，同样属于发给 Agent 的输入，默认收起。
  if (externalInbound) return true;

  return to.length > 0;
}

function shortGroupLabel(
  title: unknown,
  groupId: unknown,
  groupLabelById?: Readonly<Record<string, string>>,
): string {
  const cleanTitle = String(title || "").trim();
  if (cleanTitle) return cleanTitle;
  const cleanId = String(groupId || "").trim();
  if (cleanId && groupLabelById) {
    const mapped = String(groupLabelById[cleanId] || "").trim();
    if (mapped) return mapped;
  }
  return cleanId;
}

function formatEventSenderToken(
  event: LedgerEvent,
  groupLabelById?: Readonly<Record<string, string>>,
): string {
  const rawBy = String(event.by || "").trim();
  const data = event.data as ChatMessageData | undefined;
  const connectSender = data?.connect_message?.sender;
  const remoteSourceName = String(data?.source_user_name || "").trim();
  const remoteSenderLabel = String(
    data?.sender_title || remoteSourceName || connectSender?.id || "",
  ).trim();
  const srcGroup = shortGroupLabel(data?.src_group_title, data?.src_group_id, groupLabelById);

  if (rawBy.startsWith("connect:") || rawBy.startsWith("group_bridge:")) {
    if (remoteSourceName) return remoteSourceName;
    if (srcGroup && remoteSenderLabel) return `${srcGroup} · ${remoteSenderLabel}`;
    if (remoteSenderLabel) return remoteSenderLabel;
    if (srcGroup) return srcGroup;
  }
  if (rawBy.includes("::")) {
    const [groupPart, actorPart] = rawBy.split("::", 2);
    const label = shortGroupLabel(data?.src_group_title, groupPart, groupLabelById);
    const actorLabel = String(data?.sender_title || "").trim() || actorPart;
    if (label && actorLabel) return `${label}::${actorLabel}`;
  }
  if (data && hasExternalSourceMetadata(rawBy, data)) {
    const externalLabel = String(
      data.source_user_name ||
        data.source_user_id ||
        data.sender_title ||
        data.source_platform ||
        "",
    ).trim();
    if (externalLabel && (isHumanSenderId(rawBy) || !rawBy)) return externalLabel;
  }
  return rawBy;
}

function formatEventRecipientTokens(
  event: LedgerEvent,
  groupLabelById?: Readonly<Record<string, string>>,
): string[] {
  const data = event.data as ChatMessageData | undefined;
  const dstGroup = shortGroupLabel(data?.dst_group_title, data?.dst_group_id, groupLabelById);
  const dstTo = normalizeStringList(data?.dst_to);
  if (dstGroup) {
    if (dstTo.length > 0) {
      return dstTo.map((target) => `${dstGroup} · ${target}`);
    }
    const fallbackTo = normalizeStringList(data?.to);
    if (fallbackTo.length > 0) {
      return fallbackTo.map((target) => `${dstGroup} · ${target}`);
    }
    return [dstGroup];
  }
  return normalizeStringList(data?.to);
}

function collectParticipants(events: readonly LedgerEvent[]): {
  senders: string[];
  recipients: string[];
  hasCrossGroup: boolean;
  hasSharedGroup: boolean;
} {
  const senders: string[] = [];
  const seenSenders = new Set<string>();
  const recipients: string[] = [];
  const seenRecipients = new Set<string>();
  let hasCrossGroup = false;
  let hasSharedGroup = false;

  for (const event of events) {
    const data = event.data as ChatMessageData | undefined;
    if (data && isCrossGroupAgentEvent(event, data)) {
      hasCrossGroup = true;
    }
    if (data?.sg) {
      hasSharedGroup = true;
    }
    const by = formatEventSenderToken(event);
    if (by && !seenSenders.has(by)) {
      seenSenders.add(by);
      senders.push(by);
    }
    for (const target of formatEventRecipientTokens(event)) {
      if (target && !seenRecipients.has(target)) {
        seenRecipients.add(target);
        recipients.push(target);
      }
    }
  }
  return { senders, recipients, hasCrossGroup, hasSharedGroup };
}

function progressOnly(event: LedgerEvent): boolean {
  return (event.data as ChatMessageData | undefined)?.progress_only === true;
}

export function chatterKind(event: LedgerEvent): UpdateKind {
  if (progressOnly(event)) return "progress";
  return projectMessageMode(event.data as ChatMessageData) === "mail" ? "mail" : "send";
}

/** A fold with several kinds counts them all as messages. */
export function chatterFoldKind(events: readonly LedgerEvent[]): UpdateKind {
  const kind = chatterKind(events[0]);
  return events.every((event) => chatterKind(event) === kind) ? kind : "send";
}

/**
 * All adjacent foldable updates in the same Group share one row, regardless of
 * source (local, shared, external dispatch/bridge, cross-Group, or Connect):
 * otherwise interleaved internal chatter and external/remote inputs fragment
 * into alternating single-message folds.
 */
function chatterKey(event: LedgerEvent): string {
  return String(event.group_id || "");
}

function deliveryProblem(state?: string) {
  return state === "failed" || state === "ambiguous" || state === "unconfirmed";
}

/** Audience classification is shared with MessageBubble. Only the timeline decides what can fold. */
function canFold(
  event: LedgerEvent,
  delivery?: WebModelDeliveryStatus,
  viewer?: ChatterViewerContext,
): boolean {
  if (
    !event.id ||
    !isInternalAgentChatter(event, viewer) ||
    event._user_request ||
    event.by === CHET_PRINCIPAL
  )
    return false;
  const data = event.data as ChatMessageData;
  if (
    data.pending_placeholder ||
    data.stream_phase === "final_answer" ||
    data.message_mode === "request_reply" ||
    projectMessageMode(data) === "request_reply"
  )
    return false;
  const dstTo = normalizeStringList(data.dst_to);
  const effectiveRecipients =
    (String(data.dst_group_id || "").trim() || String(data.dst_instance_id || "").trim()) &&
    dstTo.length > 0
      ? dstTo
      : normalizeStringList(data.to);
  if (
    effectiveRecipients.some((to) => to === CHET_PRINCIPAL || to === CHET_SELECTOR) &&
    !progressOnly(event)
  )
    return false;
  return (
    !deliveryProblem(event._connect_delivery?.state) &&
    !deliveryProblem(event._connect_cancellation?.state) &&
    !deliveryProblem(event._web_model_delivery_status?.state) &&
    !deliveryProblem(delivery?.state) &&
    !Object.values(event._obligation_status ?? {}).some(
      // Queued behind a busy member is ordinary waiting, not a failure.
      (status) =>
        status.reply_requested ||
        (status.waiting_reason !== "actor_busy" && deliveryProblem(status.delivery_state)),
    )
  );
}

/**
 * Preserve the raw list for replies and navigation.
 * - A single foldable update renders as one standalone single-layer row (no `1 message` group wrapper).
 * - Two or more adjacent foldable updates aggregate under a collapsible `N messages` header.
 */
export function collapseInternalAgentChatter(
  messages: readonly LedgerEvent[],
  options: {
    enabled: boolean;
    choices?: ReadonlyMap<string, boolean>;
    keepVisibleIds?: ReadonlySet<string>;
    deliveryById?: Readonly<Record<string, WebModelDeliveryStatus>>;
    localUserHandle?: string | null;
    directActorId?: string | null;
  },
): ChatDisplayEvent[] {
  if (!options.enabled || !messages.length) return messages as ChatDisplayEvent[];
  const choices = options.choices ?? new Map<string, boolean>();
  const visible = options.keepVisibleIds;
  const viewer: ChatterViewerContext = {
    localUserHandle: options.localUserHandle,
    directActorId: options.directActorId,
  };
  return groupUpdates(
    messages,
    (event) =>
      canFold(event, event.id ? options.deliveryById?.[event.id] : undefined, viewer)
        ? event
        : undefined,
    (events): ChatDisplayEvent[] => {
      const first = events[0];
      if (events.length === 1) {
        const key = updateDetailKey(first.id!);
        return [
          {
            ...first,
            _chatterMember: {
              key,
              open: choices.get(key) ?? !!visible?.has(first.id!),
              solo: true,
            },
          },
        ];
      }
      const ids = events.map((event) => event.id!);
      const groupId = updateFoldKey(ids, choices);
      const open = choices.get(groupId) ?? (!!visible?.size && ids.some((id) => visible.has(id)));
      const group = { groupId, open, events, ...collectParticipants(events) };
      const rows: ChatDisplayEvent[] = [
        {
          id: groupId,
          ts: events[events.length - 1].ts ?? first.ts,
          kind: "chat.message",
          group_id: first.group_id,
          by: first.by,
          data: { text: "", to: group.recipients },
          _chatterGroup: group,
        },
      ];
      if (open) {
        for (let i = 0; i < events.length; i += 1) {
          const event = events[i];
          const key = updateDetailKey(event.id!);
          rows.push({
            ...event,
            _chatterMember: {
              key,
              open: choices.get(key) ?? !!visible?.has(event.id!),
              ...(i === events.length - 1 ? { last: true } : {}),
            },
          });
        }
      }
      return rows;
    },
    chatterKey,
    1,
  );
}

/** Look up the exact displayed fold key, including standalone solo rows and multi-message groups. */
export function findChatterGroupIdForEvent(
  displayed: readonly ChatDisplayEvent[],
  targetEventId: string,
): string | null {
  if (!targetEventId) return null;
  for (const row of displayed) {
    if (row._chatterGroup?.events.some((event) => event.id === targetEventId)) {
      return row._chatterGroup.groupId;
    }
    if (row._chatterMember?.solo && row.id === targetEventId) {
      return row._chatterMember.key;
    }
  }
  return null;
}

function buildEventTitleFallbackMap(
  events: readonly LedgerEvent[] | undefined,
  displayNameMap: ReadonlyMap<string, string>,
  groupLabelById?: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  if (!events || events.length === 0) return displayNameMap;
  let merged: Map<string, string> | null = null;
  const ensureMerged = () => {
    if (!merged) merged = new Map(displayNameMap);
    return merged;
  };
  for (const event of events) {
    const id = String(event.by || "").trim();
    if (!id) continue;
    const data = event.data as ChatMessageData | undefined;
    const title = String(data?.sender_title || data?.source_user_name || "").trim();
    if (!title) continue;
    if (id.includes("::")) {
      const [groupPart, actorPart] = id.split("::", 2);
      const groupLabel = shortGroupLabel(data?.src_group_title, groupPart, groupLabelById);
      if (groupLabel && actorPart) {
        const canonical = `${groupLabel}::${title}`;
        const map = ensureMerged();
        if (!map.has(`${groupLabel} · ${actorPart}`))
          map.set(`${groupLabel} · ${actorPart}`, canonical);
        if (!map.has(`${groupPart} · ${actorPart}`))
          map.set(`${groupPart} · ${actorPart}`, canonical);
      }
      continue;
    }
    if (displayNameMap.has(id)) continue;
    const map = ensureMerged();
    if (!map.has(id)) map.set(id, title);
  }
  return merged ?? displayNameMap;
}

function resolveActorLabel(id: string, displayNameMap: ReadonlyMap<string, string>): string {
  const clean = String(id || "").trim();
  if (!clean) return "";
  const mapped = displayNameMap.get(clean);
  if (mapped) return mapped;
  if (clean.startsWith("user:")) {
    const handle = clean.slice(5).trim();
    if (handle) return handle;
  }
  return clean;
}

export function chatterSender(
  event: LedgerEvent,
  names: ReadonlyMap<string, string>,
  groupLabelById?: Readonly<Record<string, string>>,
): string {
  const token = formatEventSenderToken(event, groupLabelById);
  const data = event.data as ChatMessageData;
  const fallback = token === event.by ? data.sender_title || data.source_user_name : undefined;
  return names.get(token) || fallback || resolveActorLabel(token, names);
}

function uniqueLabels(
  ids: readonly string[],
  displayNameMap: ReadonlyMap<string, string>,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const label = resolveActorLabel(id, displayNameMap);
    if (label && !seen.has(label)) {
      seen.add(label);
      result.push(label);
    }
  }
  return result;
}

function formatNameList(names: readonly string[], maxVisible: number, separator: string): string {
  if (names.length <= maxVisible) return names.join(separator);
  return `${names.slice(0, maxVisible).join(separator)} +${names.length - maxVisible}`;
}

/**
 * 格式化折叠横条上的「谁发给谁」摘要：
 * - 单发信人发给一个或多个收件人：`A → B` / `A → B、C`
 * - 多人发给同一收件人：`A、B → C`
 * - 两人互发：`A ↔ B`
 * - 多人多向协作：汇总全部参与的发/收件人（含仅收未回者）。
 */
export function formatInternalChatterParticipants(
  group: Pick<InternalChatterGroupMeta, "senders" | "recipients"> & {
    events?: readonly LedgerEvent[];
  },
  displayNameMap: ReadonlyMap<string, string>,
  separator = "、",
  groupLabelById?: Readonly<Record<string, string>>,
): string {
  const effectiveNames = buildEventTitleFallbackMap(group.events, displayNameMap, groupLabelById);
  const rawSenders = group.events?.length
    ? group.events.map((event) => formatEventSenderToken(event, groupLabelById))
    : group.senders;
  const rawRecipients = group.events?.length
    ? group.events.flatMap((event) => formatEventRecipientTokens(event, groupLabelById))
    : group.recipients;
  const senderLabels = uniqueLabels(rawSenders, effectiveNames);
  const recipientLabels = uniqueLabels(rawRecipients, effectiveNames);

  if (senderLabels.length === 1 && recipientLabels.length >= 1) {
    return `${senderLabels[0]} → ${formatNameList(recipientLabels, 2, separator)}`;
  }

  if (
    recipientLabels.length === 1 &&
    senderLabels.length >= 2 &&
    !senderLabels.includes(recipientLabels[0])
  ) {
    return `${formatNameList(senderLabels, 2, separator)} → ${recipientLabels[0]}`;
  }

  const allLabels: string[] = [];
  const seen = new Set<string>();
  for (const label of [...senderLabels, ...recipientLabels]) {
    if (!seen.has(label)) {
      seen.add(label);
      allLabels.push(label);
    }
  }

  if (allLabels.length === 2) {
    const bidirectional = senderLabels.length >= 2;
    return `${allLabels[0]} ${bidirectional ? "↔" : "→"} ${allLabels[1]}`;
  }

  return formatNameList(allLabels, 3, separator);
}

export interface InternalChatterActiveHolder {
  actorId: string;
  label: string;
  stuck: boolean;
}

export interface InternalChatterRelayState {
  /** 最新一棒的发件人可读名称。 */
  latestFrom: string;
  /** 最新一棒的收件人可读名称列表。 */
  latestTo: string[];
  /** 单向接力流向标签（如 `最牛秘书 → 灿总秘书`），彻底消除双向 `↔` 模糊感。 */
  directionLabel: string;
  /** 当前仍持球执行中的成员（若全员已收尾则为 null，界面自动降噪归档）。 */
  activeHolder: InternalChatterActiveHolder | null;
}

const RELAY_WORKING_MAX_AFTER_MESSAGE_MS = 120_000;

function parseIsoMs(raw: unknown): number | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function isActorActivelyHandlingEvent(
  actor: Actor | undefined,
  latestEventTsMs: number | null,
): boolean {
  if (!actor || actor.internal_kind || actor.enabled === false) return false;
  if (actor.running === false) return false;
  const state = String(actor.effective_working_state || "")
    .trim()
    .toLowerCase();
  if (state !== "working" && state !== "stuck") return false;
  const updatedMs = parseIsoMs(actor.effective_working_updated_at);
  // 若有时间戳，避免将更早历史折叠条误关联到当前正在跑的新回合：
  // 同一轮长任务内 working_updated_at 紧随派发消息（<= 2 分钟）或早于中间汇报消息。
  if (latestEventTsMs !== null && updatedMs !== null) {
    if (updatedMs - latestEventTsMs > RELAY_WORKING_MAX_AFTER_MESSAGE_MS) {
      return false;
    }
  }
  return true;
}

/**
 * 解析多 Agent 协作折叠段的「单向接力链与当前持球者状态」：
 * - 以段内最新一条消息为准展示清晰的单向流向 `发件人 → 收件人`，让用户一眼看清球传给了谁；
 * - 优先识别最新一棒的收件人（其次发件人）是否正在活跃执行，执行期透出活体微标，全员收尾后自动返回 null 归档降噪。
 */
export function resolveInternalChatterRelayState(
  events: readonly LedgerEvent[],
  displayNameMap: ReadonlyMap<string, string>,
  separator = "、",
  groupLabelById?: Readonly<Record<string, string>>,
  actorById?: ReadonlyMap<string, Actor>,
): InternalChatterRelayState {
  if (!events.length) {
    return { latestFrom: "", latestTo: [], directionLabel: "", activeHolder: null };
  }
  const latest = events[events.length - 1];
  const effectiveNames = buildEventTitleFallbackMap(events, displayNameMap, groupLabelById);
  const latestFrom = resolveActorLabel(
    formatEventSenderToken(latest, groupLabelById),
    effectiveNames,
  );
  const latestTo = uniqueLabels(formatEventRecipientTokens(latest, groupLabelById), effectiveNames);
  const directionLabel =
    latestFrom && latestTo.length > 0
      ? `${latestFrom} → ${formatNameList(latestTo, 2, separator)}`
      : latestFrom || formatNameList(latestTo, 2, separator);

  let activeHolder: InternalChatterActiveHolder | null = null;
  if (actorById && actorById.size > 0) {
    const latestTsMs = parseIsoMs(latest.ts);
    const data = latest.data as ChatMessageData | undefined;
    const hasRemoteDestination = Boolean(
      String(data?.dst_group_id || "").trim() || String(data?.dst_instance_id || "").trim(),
    );
    const candidateIds: string[] = [];
    if (!hasRemoteDestination) {
      for (const rawTarget of normalizeStringList(data?.to)) {
        const normalized = rawTarget.replace(/^@/, "").trim();
        if (!normalized) continue;
        if (normalized === "foreman") {
          for (const actor of actorById.values()) {
            if (actor.role === "foreman") candidateIds.push(actor.id);
          }
          continue;
        }
        if (normalized === "peers") {
          for (const actor of actorById.values()) {
            if (actor.role !== "foreman") candidateIds.push(actor.id);
          }
          continue;
        }
        candidateIds.push(normalized);
      }
    }
    const rawSenderId = String(latest.by || "").trim();
    if (rawSenderId && !rawSenderId.includes("::")) {
      candidateIds.push(rawSenderId);
    }
    const seenCandidates = new Set<string>();
    for (const actorId of candidateIds) {
      if (seenCandidates.has(actorId)) continue;
      seenCandidates.add(actorId);
      const actor = actorById.get(actorId);
      if (!isActorActivelyHandlingEvent(actor, latestTsMs)) continue;
      const workingState = String(actor?.effective_working_state || "")
        .trim()
        .toLowerCase();
      activeHolder = {
        actorId,
        label: resolveActorLabel(actorId, effectiveNames) || String(actor?.title || actorId),
        stuck: workingState === "stuck",
      };
      break;
    }
  }

  return { latestFrom, latestTo, directionLabel, activeHolder };
}

/** 构造悬停提示，按顺序列出每条折叠消息的「发件人 → 收件人」明细。 */
export function formatInternalChatterTooltip(
  group: Pick<InternalChatterGroupMeta, "events">,
  displayNameMap: ReadonlyMap<string, string>,
  separator = "、",
  groupLabelById?: Readonly<Record<string, string>>,
): string | undefined {
  const effectiveNames = buildEventTitleFallbackMap(group.events, displayNameMap, groupLabelById);
  const lines: string[] = [];
  const maxLines = 6;
  for (const event of group.events.slice(0, maxLines)) {
    const by = resolveActorLabel(formatEventSenderToken(event, groupLabelById), effectiveNames);
    const targets = uniqueLabels(formatEventRecipientTokens(event, groupLabelById), effectiveNames);
    if (by && targets.length > 0) {
      lines.push(`${by} → ${targets.join(separator)}`);
    } else if (by) {
      lines.push(by);
    }
  }
  if (group.events.length > maxLines) {
    lines.push(`+${group.events.length - maxLines}`);
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

const MAX_SUMMARY_CHARS = 42;

export function cleanSnippetText(raw: string): string {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("```") && !line.startsWith("---"));
  if (!firstLine) return "";
  const stripped = firstLine
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length <= MAX_SUMMARY_CHARS) return stripped;
  return `${stripped.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`;
}

/**
 * 为内部协作折叠横条提炼一句极简上下文预览：
 * 优先取最近一条消息关联的任务（如 `T1210 · 标题`），否则取最新一条非空正文的首句摘要。
 */
export function summarizeInternalChatter(
  group: Pick<InternalChatterGroupMeta, "events">,
  taskById?: ReadonlyMap<string, Task>,
): string | null {
  for (let i = group.events.length - 1; i >= 0; i -= 1) {
    const data = group.events[i]?.data as ChatMessageData | undefined;
    const refs = Array.isArray(data?.refs) ? data.refs : [];
    for (const ref of refs) {
      if (ref && typeof ref === "object" && (ref as { kind?: unknown }).kind === "task_ref") {
        const taskId = String((ref as { task_id?: unknown }).task_id || "").trim();
        if (!taskId) continue;
        const refTitle = String((ref as { title?: unknown }).title || "").trim();
        const taskTitle = refTitle || String(taskById?.get(taskId)?.title || "").trim();
        if (!taskTitle) return taskId;
        const trimmedTitle =
          taskTitle.length > MAX_SUMMARY_CHARS - taskId.length - 3
            ? `${taskTitle.slice(0, Math.max(8, MAX_SUMMARY_CHARS - taskId.length - 4)).trimEnd()}…`
            : taskTitle;
        return `${taskId} · ${trimmedTitle}`;
      }
    }
  }

  for (let i = group.events.length - 1; i >= 0; i -= 1) {
    const data = group.events[i]?.data as ChatMessageData | undefined;
    const text = typeof data?.text === "string" ? data.text : "";
    const snippet = cleanSnippetText(text);
    if (snippet) return snippet;
  }

  return null;
}
