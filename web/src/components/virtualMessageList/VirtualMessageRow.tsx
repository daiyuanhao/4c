import { memo, useCallback } from "react";
import type { ChatDisplayEvent } from "../../hooks/chat/chatInternalChatter";
import type {
  Actor,
  AgentState,
  LedgerEvent,
  PresentationMessageRef,
  Task,
  TaskMessageRef,
} from "../../types";
import type { WebModelDeliveryStatus } from "../../utils/webModelDeliveryStatus";
import { MessageBubble, type MessageBubbleProps } from "../MessageBubble";
import type { ShowMoreUpdates, ToggleUpdate } from "../timelineUpdates/UpdateFold";
import { InternalChatterRow } from "./InternalChatterRow";
import { resolveMessageRowPaddingClass } from "./grouping";

type VirtualMessageRowProps = {
  index: number;
  start?: number;
  message: ChatDisplayEvent;
  timeDivider?: string;
  turnDuration?: string;
  resolvedReplyQuoteText?: string;
  suppressAdjacentReplyQuote?: boolean;
  suppressDirectRoute?: boolean;
  collapseHeader?: boolean;
  compactSpacing?: boolean;
  sameSender?: boolean;
  actorById: Map<string, Actor>;
  actors: Actor[];
  displayNameMap: Map<string, string>;
  sharedNames?: MessageBubbleProps["sharedNames"];
  agentState: AgentState | null;
  taskById: Map<string, Task>;
  isDark: boolean;
  readOnly?: boolean;
  groupId: string;
  groupLabelById: Record<string, string>;
  webModelDeliveryStatus?: WebModelDeliveryStatus;
  highlightEventId?: string;
  onReply: (event: LedgerEvent) => void;
  onShowRecipients: (eventId: string) => void;
  onCopyLink?: (eventId: string) => void;
  onTogglePin?: (eventId: string, pinned: boolean) => void;
  onRelay?: (event: LedgerEvent) => void;
  onBranch?: (event: LedgerEvent) => void;
  getBranchDisabledReason?: (event: LedgerEvent) => string | null;
  onOpenSource?: (srcGroupId: string, srcEventId: string) => void;
  onOpenPresentationRef?: (
    ref: PresentationMessageRef,
    event: LedgerEvent,
    refIndex: number,
  ) => void;
  onOpenTaskRef?: (ref: TaskMessageRef, event: LedgerEvent) => void;
  onOpenReplyTarget?: (replyToEventId: string) => void;
  onToggleUpdate: ToggleUpdate;
  onShowMoreUpdates?: ShowMoreUpdates;
  measureElement: (node: Element | null) => void;
};

export const VirtualMessageRow = memo(function VirtualMessageRow({
  index,
  start,
  message,
  timeDivider,
  turnDuration,
  resolvedReplyQuoteText,
  suppressAdjacentReplyQuote,
  suppressDirectRoute,
  collapseHeader,
  compactSpacing,
  sameSender,
  measureElement,
  highlightEventId,
  onReply,
  onShowRecipients,
  onToggleUpdate,
  onShowMoreUpdates,
  ...messageBubbleProps
}: VirtualMessageRowProps) {
  const attachMeasuredRow = useCallback(
    (node: HTMLDivElement | null) => measureElement(node),
    [measureElement],
  );
  const grouped = message._chatterGroup || message._chatterMore || message._chatterMember;
  const visible = !grouped || message._chatterMember?.open;
  const bubble = visible ? (
    <MessageBubble
      {...messageBubbleProps}
      event={message}
      turnDuration={turnDuration}
      resolvedReplyQuoteText={resolvedReplyQuoteText}
      suppressAdjacentReplyQuote={suppressAdjacentReplyQuote}
      suppressDirectRoute={suppressDirectRoute}
      collapseHeader={collapseHeader}
      sameSender={sameSender}
      isHighlighted={!!highlightEventId && String(message.id || "") === String(highlightEventId)}
      onReply={() => onReply(message)}
      onShowRecipients={() => {
        if (message.id) onShowRecipients(String(message.id));
      }}
    />
  ) : null;
  return (
    <div
      data-index={index}
      data-message-row="true"
      data-message-id={message.id || ""}
      data-update-preview-only={grouped && !visible ? "true" : undefined}
      data-voice-viewable={
        visible &&
        message.kind === "chat.message" &&
        message.by !== "user" &&
        !message._streaming &&
        !messageBubbleProps.readOnly
          ? "true"
          : undefined
      }
      ref={start === undefined ? undefined : attachMeasuredRow}
      style={
        start === undefined
          ? undefined
          : {
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              transform: `translateY(${start}px)`,
            }
      }
      className={resolveMessageRowPaddingClass(message, compactSpacing)}
    >
      {visible && timeDivider ? (
        <div className="preview-time-divider" aria-hidden="true">
          {timeDivider}
        </div>
      ) : null}
      {grouped ? (
        <InternalChatterRow
          message={message}
          actorById={messageBubbleProps.actorById}
          displayNameMap={
            messageBubbleProps.sharedNames?.names ?? messageBubbleProps.displayNameMap
          }
          groupId={messageBubbleProps.groupId}
          groupLabelById={messageBubbleProps.groupLabelById}
          isDark={messageBubbleProps.isDark}
          taskById={messageBubbleProps.taskById}
          onToggle={onToggleUpdate}
          onShowMore={onShowMoreUpdates}
        >
          {bubble}
        </InternalChatterRow>
      ) : (
        bubble
      )}
    </div>
  );
});
