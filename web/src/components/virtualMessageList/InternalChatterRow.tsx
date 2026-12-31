import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import type { Actor, ChatMessageData, LedgerEvent, Task } from "../../types";
import { ActorAvatar } from "../ActorAvatar";
import { useHandoff } from "../../features/turnActivity/liveActivity";
import { ActiveRelay } from "../../features/turnActivity/ActiveRelay";
import { resolveSenderAvatarProps } from "../messageBubble/model";
import {
  UpdateFoldHeader,
  UpdateFoldMore,
  UpdateMember,
  type ShowMoreUpdates,
  type ToggleUpdate,
  type UpdateSenderItem,
} from "../timelineUpdates/UpdateFold";
import {
  chatterSender,
  chatterFoldKind,
  cleanSnippetText,
  formatInternalChatterParticipants,
  formatInternalChatterTooltip,
  latestChatterDirection,
  summarizeInternalChatter,
  type ChatDisplayEvent,
} from "../../hooks/chat/chatInternalChatter";

/** 按发送者真实身份生成去重键，避免同显示名成员（如都叫 dev）被合并成一个头像。 */
function chatterSenderIdentityKey(event: LedgerEvent): string {
  const by = String(event.by || "").trim();
  const data = event.data as ChatMessageData | undefined;
  const source = [
    data?.src_instance_id,
    data?.src_group_id,
    data?.source_platform,
    data?.source_user_id,
    data?.source_user_name,
    data?.connect_message?.sender?.id,
  ].map((part) => String(part || "").trim());
  return source.some(Boolean) ? [by, ...source].join("\u0000") : by;
}

function renderChatterAvatar(
  event: LedgerEvent,
  senderName: string,
  options: {
    actorById: ReadonlyMap<string, Actor>;
    groupId: string;
    isDark: boolean;
    stacked?: boolean;
  },
): ReactNode {
  const data = event.data as ChatMessageData | undefined;
  const senderId = String(event.by || "").trim();
  const senderActor =
    senderId && senderId !== "user" ? (options.actorById.get(senderId) ?? null) : null;
  const { avatarUrl, avatarBadge, runtime, chetId } = resolveSenderAvatarProps({
    event,
    groupId: options.groupId,
    senderActor,
  });

  const isExternalUser =
    senderId === "user" &&
    Boolean(
      String(data?.source_platform || "").trim() ||
      String(data?.source_user_name || "").trim() ||
      String(data?.source_user_id || "").trim(),
    );

  return (
    <ActorAvatar
      avatarUrl={avatarUrl || null}
      avatarBadge={avatarBadge}
      chetId={chetId}
      runtime={runtime || null}
      title={senderName}
      isUser={senderId === "user" && !isExternalUser}
      isDark={options.isDark}
      sizeClassName="size-[1.125rem]"
      textClassName="text-[0.625rem]"
      className={options.stacked ? "ring-1 ring-[var(--color-bg-primary)]" : undefined}
    />
  );
}

/** 取聚合段中最近最多 3 位不重复身份的发件人，并保留各自最新一条事件的真实头像/Runtime 图标。 */
function recentSenderItems(
  events: readonly LedgerEvent[],
  resolveName: (event: LedgerEvent) => string,
  renderAvatar: (event: LedgerEvent, name: string) => ReactNode,
): UpdateSenderItem[] {
  const seen = new Set<string>();
  const picked: UpdateSenderItem[] = [];
  for (let i = events.length - 1; i >= 0 && picked.length < 3; i -= 1) {
    const event = events[i];
    const name = resolveName(event);
    const identityKey = chatterSenderIdentityKey(event) || name;
    if (!name || seen.has(identityKey)) continue;
    seen.add(identityKey);
    picked.push({ key: identityKey, name, avatar: renderAvatar(event, name) });
  }
  return picked.reverse();
}

/** Shared by short lists and measured rows. The full bubble is mounted only when opened. */
export function InternalChatterRow({
  message,
  actorById,
  displayNameMap,
  groupId,
  groupLabelById,
  isDark,
  taskById,
  onToggle,
  onShowMore,
  children,
}: {
  message: ChatDisplayEvent;
  actorById: ReadonlyMap<string, Actor>;
  displayNameMap: ReadonlyMap<string, string>;
  groupId: string;
  groupLabelById: Readonly<Record<string, string>>;
  isDark: boolean;
  taskById: ReadonlyMap<string, Task>;
  onToggle: ToggleUpdate;
  onShowMore?: ShowMoreUpdates;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation("chat");
  const separator = /^(zh|ja)/i.test(i18n?.language || "") ? "、" : ", ";
  const sender = (event: LedgerEvent) => chatterSender(event, displayNameMap, groupLabelById);
  const line = (event: LedgerEvent) =>
    cleanSnippetText(String((event.data as ChatMessageData).text || "")) ||
    summarizeInternalChatter({ events: [event] }, taskById) ||
    "";
  const group = message._chatterGroup;
  const events = group?.events ?? [message];
  const live = useHandoff(events, groupId);
  const activity =
    live && (group || message._chatterMember?.solo) ? (
      <ActiveRelay
        turn={live}
        events={events}
        names={displayNameMap}
        stuck={actorById.get(live.actorId)?.effective_working_state === "stuck"}
      />
    ) : undefined;
  if (group) {
    const latest = group.events[group.events.length - 1];
    const participants = formatInternalChatterParticipants(
      group,
      displayNameMap,
      separator,
      groupLabelById,
    );
    const primaryHead =
      latestChatterDirection(group.events, displayNameMap, separator, groupLabelById) ||
      participants ||
      sender(latest);
    const rawTopic = group.topicLabel?.trim() || "";
    const topicPrefix =
      rawTopic && !primaryHead.toLowerCase().includes(rawTopic.toLowerCase()) ? rawTopic : "";
    const summaryKey = group.hasCrossGroup
      ? "internalChatter.collapsedCrossGroup"
      : group.hasSharedGroup
        ? "internalChatter.collapsedSharedGroup"
        : "internalChatter.collapsed";
    const title = [
      t(summaryKey, { participants, count: group.events.length }),
      formatInternalChatterTooltip(group, displayNameMap, separator, groupLabelById),
    ]
      .filter(Boolean)
      .join("\n");
    return (
      <div data-internal-chatter-group={group.groupId}>
        <UpdateFoldHeader
          activity={activity}
          foldKey={group.groupId}
          kind={chatterFoldKind(group.events)}
          count={group.events.length}
          open={group.open}
          onToggle={onToggle}
          senders={recentSenderItems(group.events, sender, (event, name) =>
            renderChatterAvatar(event, name, { actorById, groupId, isDark, stacked: true }),
          )}
          preview={[topicPrefix, primaryHead, line(latest)].filter(Boolean).join(" · ")}
          title={title}
        />
      </div>
    );
  }
  const more = message._chatterMore;
  if (more) {
    return (
      <UpdateFoldMore
        groupId={more.groupId}
        hiddenCount={more.hiddenCount}
        stepCount={more.stepCount}
        nextVisibleCount={more.nextVisibleCount}
        totalCount={more.totalCount}
        onShowMore={onShowMore}
      />
    );
  }
  const member = message._chatterMember!;
  const senderName = sender(message);
  const shouldShowRoute = Boolean(member.solo || member.showRoute);
  const memberParticipants = shouldShowRoute
    ? formatInternalChatterParticipants(
        { senders: [], recipients: [], events: [message] },
        displayNameMap,
        separator,
        groupLabelById,
      )
    : "";
  const memberRoute =
    shouldShowRoute && memberParticipants.startsWith(`${senderName} `)
      ? memberParticipants.slice(senderName.length).trim()
      : undefined;
  return (
    <UpdateMember
      activity={activity}
      detailKey={member.key}
      detailIncludesSender
      standalone={member.solo}
      sender={
        member.solo ? (memberRoute ? senderName : memberParticipants || senderName) : senderName
      }
      route={memberRoute}
      avatar={renderChatterAvatar(message, senderName, { actorById, groupId, isDark })}
      preview={line(message)}
      open={member.open}
      onToggle={onToggle}
      title={formatInternalChatterTooltip(
        { events: [message] },
        displayNameMap,
        separator,
        groupLabelById,
      )}
    >
      {children}
    </UpdateMember>
  );
}
