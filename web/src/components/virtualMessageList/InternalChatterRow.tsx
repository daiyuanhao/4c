import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import type { Actor, ChatMessageData, LedgerEvent, Task } from "../../types";
import { ActorAvatar } from "../ActorAvatar";
import { resolveSenderAvatarProps } from "../messageBubble/model";
import {
  UpdateFoldHeader,
  UpdateMember,
  type ToggleUpdate,
  type UpdateSenderItem,
} from "../timelineUpdates/UpdateFold";
import {
  chatterSender,
  chatterFoldKind,
  cleanSnippetText,
  formatInternalChatterParticipants,
  formatInternalChatterTooltip,
  resolveInternalChatterRelayState,
  summarizeInternalChatter,
  type ChatDisplayEvent,
  type InternalChatterActiveHolder,
} from "../../hooks/chat/chatInternalChatter";

function ChatterRelayStatusBadge({ holder }: { holder: InternalChatterActiveHolder | null }) {
  const { t } = useTranslation("chat");
  if (!holder) return null;
  const label = holder.stuck
    ? t("internalChatter.relayStuck", {
        name: holder.label,
        defaultValue: `${holder.label} may be stuck`,
      })
    : t("internalChatter.relayWorking", {
        name: holder.label,
        defaultValue: `${holder.label} working`,
      });
  return (
    <span
      data-chatter-relay-status={holder.stuck ? "stuck" : "working"}
      data-chatter-relay-actor={holder.actorId}
      className={
        holder.stuck
          ? "inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-1.5 text-[11px] font-medium leading-none text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
          : "inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium leading-none text-[var(--color-text-secondary)]"
      }
    >
      <span
        aria-hidden="true"
        className={
          holder.stuck
            ? "h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400"
            : "h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/85 dark:bg-emerald-400/85 animate-pulse motion-reduce:animate-none"
        }
      />
      <span className="max-w-[12rem] truncate">{label}</span>
    </span>
  );
}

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
  const { avatarUrl, avatarBadge, runtime } = resolveSenderAvatarProps({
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
      runtime={runtime || null}
      title={senderName}
      isUser={senderId === "user" && !isExternalUser}
      isDark={options.isDark}
      sizeClassName="size-[18px]"
      textClassName="text-[10px]"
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
  if (group) {
    const latest = group.events[group.events.length - 1];
    const relay = resolveInternalChatterRelayState(
      group.events,
      displayNameMap,
      separator,
      groupLabelById,
      actorById,
    );
    const participants =
      relay.directionLabel ||
      formatInternalChatterParticipants(group, displayNameMap, separator, groupLabelById);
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
          foldKey={group.groupId}
          kind={chatterFoldKind(group.events)}
          count={group.events.length}
          open={group.open}
          onToggle={onToggle}
          senders={recentSenderItems(group.events, sender, (event, name) =>
            renderChatterAvatar(event, name, { actorById, groupId, isDark, stacked: true }),
          )}
          preview={[participants || sender(latest), line(latest)].filter(Boolean).join(" · ")}
          statusBadge={<ChatterRelayStatusBadge holder={relay.activeHolder} />}
          title={title}
        />
      </div>
    );
  }
  const member = message._chatterMember!;
  const senderName = sender(message);
  const soloRelay = member.solo
    ? resolveInternalChatterRelayState(
        [message],
        displayNameMap,
        separator,
        groupLabelById,
        actorById,
      )
    : null;
  const soloParticipants = member.solo
    ? soloRelay?.directionLabel ||
      formatInternalChatterParticipants(
        { senders: [], recipients: [], events: [message] },
        displayNameMap,
        separator,
        groupLabelById,
      )
    : "";
  const soloRoute =
    member.solo && soloParticipants.startsWith(`${senderName} `)
      ? soloParticipants.slice(senderName.length).trim()
      : undefined;
  return (
    <UpdateMember
      detailKey={member.key}
      detailIncludesSender
      standalone={member.solo}
      sender={soloRoute ? senderName : soloParticipants || senderName}
      route={soloRoute}
      avatar={renderChatterAvatar(message, senderName, { actorById, groupId, isDark })}
      preview={line(message)}
      statusBadge={
        soloRelay ? <ChatterRelayStatusBadge holder={soloRelay.activeHolder} /> : undefined
      }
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
