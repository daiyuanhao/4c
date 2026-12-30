import type { Actor, ActorAvatarBadge, ChatMessageData, LedgerEvent } from "../../types";
import { getGroupBlobUrl } from "../../services/api/groups";
import { normalizeAvatarBadge } from "../../utils/actorAvatarBadge";
import { CHET_PRINCIPAL } from "../../utils/chetIdentity";
import { memberLabel } from "../../utils/memberDisplayNames";
import { getRecipientDisplayName } from "../../hooks/useActorDisplayName";

const NO_NAMES: Map<string, string> = new Map();

const INTERNAL_SOURCE_PLATFORMS = new Set(["group_bridge_session", "cccc_connect"]);

const EXTERNAL_PLATFORM_FALLBACKS: Record<string, string> = {
  dingtalk: "DingTalk",
  feishu: "Feishu",
  lark: "Lark",
  telegram: "Telegram",
  slack: "Slack",
  discord: "Discord",
  mattermost: "Mattermost",
  wecom: "WeCom",
  weixin: "Weixin",
};

/** 将外部平台标识格式化为克制可读的平台名；内部中继协议标识返回空串。 */
export function formatExternalPlatformLabel(
  platform: string,
  translate?: (key: string, options?: Record<string, unknown>) => string,
): string {
  const raw = String(platform || "").trim();
  if (!raw) return "";
  const normalized = raw.toLowerCase();
  if (INTERNAL_SOURCE_PLATFORMS.has(normalized)) return "";
  const fallback = EXTERNAL_PLATFORM_FALLBACKS[normalized] || raw;
  if (!translate) return fallback;
  const key = `settings:imBridge.platforms.${normalized}`;
  const localized = translate(key, { defaultValue: fallback });
  if (!localized || localized === key) return fallback;
  return localized;
}

/**
 * 解析外部 IM / 网关接入消息的原生发件人信息（供气泡与消息行列表共用）。
 * Connect 跨实例、group_bridge、Chet 及本群在编成员保持原有身份逻辑，不被覆盖。
 */
export function resolveExternalSender({
  senderId,
  senderActor,
  isRemoteSource,
  isChet,
  sourcePlatform,
  sourceUserName,
  sourceUserId,
  translate,
}: {
  senderId: string;
  senderActor: Actor | null;
  isRemoteSource: boolean;
  isChet: boolean;
  sourcePlatform?: string;
  sourceUserName?: string;
  sourceUserId?: string;
  translate?: (key: string, options?: Record<string, unknown>) => string;
}): { isExternal: boolean; displayName: string; platformBadge: string; accentKey: string } {
  const empty = { isExternal: false, displayName: "", platformBadge: "", accentKey: "" };
  const id = String(senderId || "").trim();
  if (!id || id === CHET_PRINCIPAL || isRemoteSource || isChet) return empty;
  // 本群在编成员保持原有身份展示；仅放开 user / system 及非本群成员的桥接 ID
  if (id !== "user" && id !== "system" && senderActor) return empty;

  const userName = String(sourceUserName || "").trim();
  const userId = String(sourceUserId || "").trim();
  const rawPlatform = String(sourcePlatform || "").trim();
  const platformLabel = formatExternalPlatformLabel(rawPlatform, translate);
  const namedSender = userName || userId;
  if (!namedSender && !platformLabel) return empty;

  // 避免主名称与平台标签大小写忽略后完全相同而出现双份平台名
  const dedupeBadge = (primary: string) =>
    platformLabel && primary.toLowerCase() !== platformLabel.toLowerCase() ? platformLabel : "";

  if (id === "user") {
    return {
      isExternal: true,
      displayName: namedSender,
      platformBadge: dedupeBadge(namedSender),
      accentKey: "",
    };
  }

  const displayName = namedSender || platformLabel;
  return {
    isExternal: true,
    displayName,
    platformBadge: namedSender ? dedupeBadge(namedSender) : "",
    accentKey: [id, rawPlatform, userId || userName].filter(Boolean).join("\u0000"),
  };
}

export function buildToLabel({
  hasDestination,
  dstTo,
  recipients,
  displayNameMap,
  destinationNames = NO_NAMES,
  userLabel,
  groupChat = false,
  sharedAllLabel = "",
}: {
  hasDestination: boolean;
  dstGroupId: string;
  dstTo: string[];
  groupLabelById: Record<string, string>;
  recipients: string[] | undefined;
  displayNameMap: Map<string, string>;
  /**
   * Names recorded for the destination's members (a Connect message keeps them). Another
   * Group's member is never named after this Group's member with the same ID.
   */
  destinationNames?: Map<string, string>;
  /** The Group's user, named as the message head names them as an author. */
  userLabel: string;
  /** 普通共享群聊消息：隐藏冗长的人类成员（user/user:*）收件列表，不回退到 @foreman。 */
  groupChat?: boolean;
  /** 仅共享组气泡里把 @all 显示为已有本地化「全体成员」（不带实时人数）；普通组保持 @all。 */
  sharedAllLabel?: string;
}): string {
  const formatRecipient = (recipient: string) => {
    if (recipient === "@all" && sharedAllLabel) return sharedAllLabel;
    return getRecipientDisplayName(recipient, displayNameMap);
  };
  if (hasDestination) {
    if (!dstTo || dstTo.length === 0) return "";
    return dstTo
      .map((recipient) => getRecipientDisplayName(recipient, destinationNames))
      .join(", ");
  }
  if (groupChat) {
    const targeted = (recipients ?? []).filter(
      (recipient) =>
        recipient !== "user" && recipient !== "@user" && !recipient.startsWith("user:"),
    );
    if (targeted.length === 0) return "";
    return targeted.map(formatRecipient).join(", ");
  }
  if (!recipients || recipients.length === 0) return "@foreman";
  // `@user` names the user too, as elsewhere in the Web; the daemon itself stores `user`.
  return recipients
    .map((recipient) =>
      recipient === "user" || recipient === "@user" ? userLabel : formatRecipient(recipient),
    )
    .join(", ");
}

/**
 * 统一解析消息发件人的头像属性（MessageBubble 展开态与 InternalChatterRow 折叠态共用）：
 * 1) 优先使用消息记录的头像快照（sender_avatar_path / sender_avatar_badge，图片路径按消息所属组 blobGroupId 解析）；
 * 2) 无快照时回退到本群成员当前的 avatar_url / avatar_badge；
 * 3) runtime 优先取消息快照 sender_runtime，再回退成员 runtime。
 */
export function resolveSenderAvatarProps({
  event,
  groupId,
  senderActor,
}: {
  event: LedgerEvent;
  groupId: string;
  senderActor: Actor | null;
}): {
  avatarUrl: string;
  avatarBadge: ActorAvatarBadge | null;
  runtime: string;
  chetId: string | null;
} {
  const data = event.data as ChatMessageData | undefined;
  const blobGroupId = String(event.group_id || "").trim() || groupId;
  const snapshotAvatarPath =
    typeof data?.sender_avatar_path === "string"
      ? String(data.sender_avatar_path || "").trim()
      : "";
  const snapshotAvatarUrl = getGroupBlobUrl(blobGroupId, snapshotAvatarPath);
  const snapshotAvatarBadge = normalizeAvatarBadge(data?.sender_avatar_badge);
  const hasEventAvatarSnapshot = Boolean(snapshotAvatarUrl || snapshotAvatarBadge);
  const avatarUrl = snapshotAvatarUrl
    ? snapshotAvatarUrl
    : hasEventAvatarSnapshot
      ? ""
      : String(senderActor?.avatar_url || "").trim();
  const avatarBadge = snapshotAvatarUrl
    ? null
    : snapshotAvatarBadge ||
      (hasEventAvatarSnapshot ? null : normalizeAvatarBadge(senderActor?.avatar_badge));
  const snapshotRuntime =
    typeof data?.sender_runtime === "string" ? String(data.sender_runtime || "").trim() : "";
  const runtime = snapshotRuntime || String(senderActor?.runtime || "").trim();
  const chetId =
    senderActor?.chet !== undefined
      ? senderActor.chet.id
      : String(event.by || "").trim() === CHET_PRINCIPAL
        ? ""
        : null;
  return { avatarUrl, avatarBadge, runtime, chetId };
}

export function getSenderDisplayName({
  senderId,
  senderActor,
  senderTitle,
  remoteSourceName,
  externalSenderName,
  groupLabelById = {},
  displayNameMap,
}: {
  senderId: string;
  senderActor: Actor | null;
  senderTitle?: string;
  remoteSourceName?: string;
  externalSenderName?: string;
  groupLabelById?: Record<string, string>;
  displayNameMap: Map<string, string>;
}): string {
  if (!senderId || senderId === "user") return senderId;
  const sourceName = String(remoteSourceName || "").trim();
  if ((senderId.startsWith("group_bridge:") || senderId.startsWith("connect:")) && sourceName)
    return sourceName;
  const [senderGroupId, senderActorId] = senderId.split("::", 2);
  const senderGroupLabel = String(groupLabelById[senderGroupId] || "").trim();
  if (senderGroupLabel && senderActorId) {
    const senderActorLabel =
      String(senderTitle || "").trim() || String(senderActor?.title || "").trim() || senderActorId;
    return `${senderGroupLabel}::${senderActorLabel}`;
  }
  // 外部平台 / 网关接入（by="system" 或非本群成员桥接 ID）优先展示原生外部发件人
  const externalName = String(externalSenderName || "").trim();
  if (externalName && !senderActor) return externalName;
  // 优先保留消息发送时记录的 sender_title 快照，后续改名不改写历史；不拼接 ID。
  const snapshot = String(senderTitle || "").trim();
  if (snapshot) {
    const title = memberLabel({ id: senderId, title: snapshot });
    if (!senderActor || memberLabel(senderActor) !== title) return title;
  }
  if (senderActor) return displayNameMap.get(senderId) || memberLabel(senderActor);
  return displayNameMap.get(senderId) || senderId;
}

export function buildVisibleReadStatusEntries(
  actors: Actor[],
  readStatus: LedgerEvent["_read_status"],
): [string, boolean][] {
  if (!readStatus) return [];
  return actors
    .map((actor) => String(actor.id || ""))
    .filter((id) => id && Object.prototype.hasOwnProperty.call(readStatus, id))
    .map((id) => [id, !!readStatus[id]] as [string, boolean]);
}

export function computeObligationSummary({
  hideDirectUserObligationSummary,
  obligationStatus,
}: {
  hideDirectUserObligationSummary: boolean;
  obligationStatus: LedgerEvent["_obligation_status"];
}): { replied: number; cancelled: number; total: number } | null {
  if (hideDirectUserObligationSummary) return null;
  if (!obligationStatus || typeof obligationStatus !== "object") return null;
  const ids = Object.keys(obligationStatus).filter((id) => obligationStatus[id]?.reply_requested);
  if (ids.length === 0) return null;
  let replied = 0;
  let cancelled = 0;
  for (const id of ids) {
    // The daemon never reports both; if stale data does, count the recipient
    // once and let cancellation win, as the recipients dialog does.
    if (obligationStatus[id]?.cancelled) cancelled += 1;
    else if (obligationStatus[id]?.replied) replied += 1;
  }
  return { replied, cancelled, total: ids.length };
}
