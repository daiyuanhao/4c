import { recentSenders } from "../../utils/timelineUpdates";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import type { ChatMessageData, LedgerEvent, Task } from "../../types";
import { UpdateFoldHeader, UpdateMember, type ToggleUpdate } from "../timelineUpdates/UpdateFold";
import {
  chatterSender,
  chatterKind,
  cleanSnippetText,
  formatInternalChatterParticipants,
  formatInternalChatterTooltip,
  summarizeInternalChatter,
  type ChatDisplayEvent,
} from "../../hooks/chat/chatInternalChatter";

/** Shared by short lists and measured rows. The full bubble is mounted only when opened. */
export function InternalChatterRow({
  message,
  displayNameMap,
  taskById,
  onToggle,
  children,
}: {
  message: ChatDisplayEvent;
  displayNameMap: ReadonlyMap<string, string>;
  taskById: ReadonlyMap<string, Task>;
  onToggle: ToggleUpdate;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation("chat");
  const separator = /^(zh|ja)/i.test(i18n?.language || "") ? "、" : ", ";
  const sender = (event: LedgerEvent) => chatterSender(event, displayNameMap);
  const line = (event: LedgerEvent) =>
    cleanSnippetText(String((event.data as ChatMessageData).text || "")) ||
    summarizeInternalChatter({ events: [event] }, taskById) ||
    "";
  const group = message._chatterGroup;
  if (group) {
    const latest = group.events[group.events.length - 1];
    const participants = formatInternalChatterParticipants(group, displayNameMap, separator);
    const summaryKey = group.hasCrossGroup
      ? "internalChatter.collapsedCrossGroup"
      : group.hasSharedGroup
        ? "internalChatter.collapsedSharedGroup"
        : "internalChatter.collapsed";
    const title = [
      t(summaryKey, { participants, count: group.events.length }),
      formatInternalChatterTooltip(group, displayNameMap, separator),
    ]
      .filter(Boolean)
      .join("\n");
    return (
      <div data-internal-chatter-group={group.groupId}>
        <UpdateFoldHeader
          foldKey={group.groupId}
          kind={chatterKind(latest)}
          count={group.events.length}
          open={group.open}
          onToggle={onToggle}
          senders={recentSenders(group.events, sender)}
          preview={[participants || sender(latest), line(latest)].filter(Boolean).join(" · ")}
          title={title}
        />
      </div>
    );
  }
  const member = message._chatterMember!;
  if (member.solo) {
    return (
      <div
        data-update-member={member.key}
        className="relative ml-3 min-w-0 border-l border-[var(--glass-border-subtle)] pl-2 py-1.5 sm:pl-3 motion-safe:animate-[fade-in_160ms_ease-out]"
      >
        {children}
      </div>
    );
  }
  return (
    <UpdateMember
      detailKey={member.key}
      detailIncludesSender
      sender={sender(message)}
      preview={line(message)}
      open={member.open}
      onToggle={onToggle}
      title={formatInternalChatterTooltip({ events: [message] }, displayNameMap, separator)}
    >
      {children}
    </UpdateMember>
  );
}
