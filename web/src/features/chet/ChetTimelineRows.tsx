import { useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  ChevronDownIcon,
  FileIcon,
  ImageIcon,
  MessageSquareQuoteIcon,
  VoiceWaveformIcon,
} from "../../components/Icons";
import { LazyMarkdownRenderer } from "../../components/LazyMarkdownRenderer";
import { StreamingMarkdownBody } from "../../components/messageBubble/StreamingMarkdownBody";
import { Button } from "../../components/ui/button";
import type { ChetLiveTurn, ChetTextRequest } from "../../services/api/chet";
import type { ChetFileId, ChetReceipt } from "../../services/api/chetPersonal";
import type { ProcessRecoveryOwner } from "../../services/api/processRecovery";
import { classNames } from "../../utils/classNames";
import { MessageReplyQuote } from "../../components/messageBubble/MessageReplyQuote";
import { MessageRowFooter } from "../../components/messageBubble/MessageRowActions";
import type { RelayTextSource } from "../../components/modals/RelayMessageModal";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import type { ChetReply } from "./chetDraft";
import { formatFullTime, formatMessageTimestamp } from "../../utils/time";
import { ActorAvatar } from "../../components/ActorAvatar";
import { ChetGroupMessageText } from "./ChetGroupMessageText";
import { ChetHead } from "./ChetHead";
import { ChetLiveTurnBlock } from "./ChetLiveTurnBlock";
import { ChetReceiptList } from "./ChetReceiptLine";
import { useChetAssistantAvatar, useChetName } from "./chetScope";
import { chetRefusalText, formatAttachmentSize, formatImPlatformLabel } from "./chetText";
import type { ChetRequestItem, ChetRequestState, ChetTranscriptItem } from "./chetTimeline";
import { ChetRequestAttachments } from "./ChetUserAttachments";
import type { ChetSendProblem } from "./useChetConversation";
import type { ChetSaveError } from "./useChetPersonal";

/** What a request entry can do; each acts on that request alone. */
export type ChetRequestActions = {
  onReply?: (target: ChetReply) => void;
  onRelay?: (source: RelayTextSource) => void;
  /** 从该条已结束轮次的记录分叉出新的独立并发会话。 */
  onBranch?: (recordId: string) => void;
  problems: ReadonlyMap<string, ChetSendProblem>;
  storageAvailable: boolean;
  /** Another unknown send exists, so a new one must wait. */
  sendAgainDisabled: boolean;
  resentIds: ReadonlySet<string>;
  onSendAgain(sourceId: string, request: ChetTextRequest): void;
  onRetry(id: string): void;
  onPutBack(id: string): void;
  onDismiss(id: string): void;
  onReviewRecovery(owners: ProcessRecoveryOwner[]): void;
};

/** Opens a Group message in its Group. */
export type OpenGroupMessage = (groupId: string, eventId: string) => void;

type DotState = "active" | "neutral" | "attention" | "failed" | "inactive";

const STATE_DOT: Record<ChetRequestState, DotState> = {
  sending: "active",
  send_unknown: "attention",
  send_conflict: "failed",
  preparing: "active",
  queued: "active",
  working: "active",
  checking: "inactive",
  waiting: "active",
  completed: "neutral",
  failed: "failed",
  cancelled: "inactive",
  too_large: "attention",
  ended: "inactive",
  not_started: "attention",
  received_unconfirmed: "attention",
  unconfirmed: "attention",
};

const DOT_CLASS: Record<DotState, string> = {
  active: "bg-emerald-400",
  neutral: "bg-[var(--color-text-secondary)]",
  attention: "bg-amber-500",
  failed: "bg-rose-500",
  inactive: "bg-[var(--color-text-tertiary)]",
};

function isLiveRhythmState(state: ChetRequestState): boolean {
  return (
    state === "queued" ||
    state === "sending" ||
    state === "preparing" ||
    state === "working" ||
    state === "waiting"
  );
}

export function Time({ value }: { value: string }) {
  if (!value) return null;
  return (
    <time dateTime={value} title={formatFullTime(value)} className="lcd-row-time tabular-nums">
      {formatMessageTimestamp(value)}
    </time>
  );
}

/** Chet 20px 圆底像素头像，与工作组 ActorAvatar (.lcd-tile h-5 w-5) 保持完全同几何。 */
function ChetAvatarTile({ working = false }: { working?: boolean }) {
  const assistantAvatar = useChetAssistantAvatar();
  if (assistantAvatar) {
    return (
      <ActorAvatar
        avatarUrl={assistantAvatar.avatarUrl}
        avatarBadge={assistantAvatar.avatarBadge}
        chetId={assistantAvatar.chetId}
        chetWorking={working}
        runtime={assistantAvatar.runtime}
        title={assistantAvatar.title}
        isDark={assistantAvatar.isDark}
        sizeClassName="h-5 w-5"
        textClassName="text-[0.6875rem]"
        className="lcd-tile"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="lcd-tile inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-visible"
    >
      <ChetHead size={24} working={working} className="h-full w-full" />
    </span>
  );
}

function ChetMessageFooter({
  id,
  role,
  text,
  attachmentTitles,
  actions,
  ready,
  branchable = false,
}: {
  id: string;
  role: ChetReply["role"];
  text: string;
  attachmentTitles?: string;
  actions: ChetRequestActions;
  ready: boolean;
  branchable?: boolean;
}) {
  const { t } = useTranslation("chat");
  const chet = useChetName();
  const copy = useCopyFeedback();
  const body = text.trim() ? text : "";
  const reference = body.trim() || attachmentTitles;
  if (!reference) return null;
  const { onBranch, onRelay, onReply } = actions;
  return (
    <MessageRowFooter
      status={null}
      actions={{
        eventId: id,
        event: { by: role },
        copyableMessageText: body,
        onCopyMessageText: () =>
          void copy(body, {
            successMessage: t("textCopied"),
            errorMessage: t("common:copyFailed"),
          }),
        canReply: ready && !!onReply,
        onReply: () => {
          // Match the host's 512-character preview without splitting a surrogate pair.
          const max = 512;
          const chars = Array.from(reference.slice(0, max * 2 + 1));
          onReply?.({
            id,
            role,
            text: chars.length > max ? chars.slice(0, max - 1).join("") + "…" : reference,
          });
        },
        onBranch: branchable && onBranch ? () => onBranch(id) : undefined,
        onRelay:
          ready && onRelay && body
            ? () => onRelay({ id, by: role === "user" ? t("modals:chet.you") : chet, text: body })
            : undefined,
      }}
    />
  );
}

/** 1:1 对齐工作组 MessageBubble 右侧用户气泡：外置紧凑元数据行 + 抬升气泡正文 + 独立附件区。 */
export function UserBlock({
  id,
  quote,
  footer,
  meta,
  text,
  note,
  attachments,
  children,
}: {
  id?: string;
  quote?: ReactNode;
  footer?: ReactNode;
  meta: ReactNode;
  text: string;
  note?: string;
  attachments?: ReactNode;
  children?: ReactNode;
}) {
  const hasBubbleContent = Boolean(quote || text.trim() || note || children);
  return (
    <div
      className="message-row lcd-row group"
      data-lcd-row
      data-lcd-user="true"
      data-message-row={id}
      data-chet-input-id={id}
      tabIndex={id ? -1 : undefined}
      data-chet-side="to-chet"
    >
      <div className="lcd-row-head">{meta}</div>
      <div className="lcd-row-body">
        {hasBubbleContent ? (
          <div className="lcd-row-content">
            {quote}
            {text ? (
              <div className="whitespace-pre-wrap break-words text-[0.875rem] leading-[1.65] text-[var(--color-text-primary)]">
                {text}
              </div>
            ) : null}
            {children}
            {note ? <p className="mt-1.5 text-[11px] text-amber-300">{note}</p> : null}
          </div>
        ) : null}
        {attachments ? <div className="lcd-row-detached-attachments">{attachments}</div> : null}
        {footer}
      </div>
    </div>
  );
}

/**
 * 1:1 对齐工作组 .lcd-row 回复行：左侧 20px ChetHead 头像 + 名称 + 时间戳，
 * 正文统一 2rem 左缩进与去框文档阅读宽度。
 */
export function ChetBlock({
  meta,
  footer,
  resultIds,
  children,
}: {
  meta: ReactNode;
  footer?: ReactNode;
  resultIds?: string[];
  children: ReactNode;
}) {
  const viewable = resultIds?.length ? resultIds : null;
  return (
    <div
      className="message-row lcd-row group"
      data-lcd-row
      data-chet-side="from-chet"
      data-chet-answer
      data-message-row={viewable?.[0]}
      tabIndex={viewable ? -1 : undefined}
      data-chet-viewable={viewable ? "true" : undefined}
      data-chet-result-ids={viewable ? viewable.join(" ") : undefined}
    >
      <div className="lcd-row-head">
        <span className="lcd-row-who">
          <ChetAvatarTile />
          {meta}
        </span>
      </div>
      <div className="lcd-row-body">
        <div className="lcd-row-content">{children}</div>
        {footer}
      </div>
    </div>
  );
}

/** 语音口述字幕：沿用 2rem 正文缩进列，视觉上比正式回复更轻柔。 */
export function SpokenBlock({ meta, children }: { meta: ReactNode; children: ReactNode }) {
  return (
    <div
      className="message-row lcd-row group"
      data-lcd-row
      data-chet-side="from-chet"
      data-chet-spoken
    >
      <div className="lcd-row-head">
        <span className="lcd-row-who">
          <ChetAvatarTile />
          {meta}
        </span>
      </div>
      <div className="lcd-row-body">
        <div className="lcd-row-content text-sm leading-6 text-[var(--color-text-muted)]">
          {children}
        </div>
      </div>
    </div>
  );
}

function ActionButton({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-lcd-key
      className="!min-h-7 !min-w-0 !px-2"
      {...props}
    >
      {children}
    </Button>
  );
}

function Chevron({ expanded }: { expanded: boolean }) {
  return (
    <ChevronDownIcon
      size={12}
      aria-hidden="true"
      className={classNames("flex-none self-center", !expanded && "-rotate-90")}
    />
  );
}

/** Marks what came from a call in place of a word; the tooltip names or explains it. */
export function VoiceMark({ label, hint = label }: { label: string; hint?: string }) {
  return (
    <span role="img" aria-label={label} title={hint} className="inline-flex flex-none self-center">
      <VoiceWaveformIcon size={12} aria-hidden="true" />
    </span>
  );
}

/** Inline in a meta line, so it adds no height. */
function MetaLink({ children, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className="relative inline-flex !min-h-0 !min-w-0 items-center rounded-sm underline-offset-2 after:absolute after:-inset-y-2.5 after:-inset-x-1 after:content-[''] hover:text-[var(--color-text-secondary)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
      {...props}
    >
      {children}
    </button>
  );
}

function GroupMessageBlock({ item, onOpen }: { item: ChetRequestItem; onOpen?: OpenGroupMessage }) {
  const { t } = useTranslation(["modals", "chat"]);
  if (!item.group) return null;
  const { input, message } = item.group;
  const shown = message?.status === "available" ? message : null;
  const isUserSender = input.sender.kind === "user";
  const sender =
    input.sender.kind === "user" ? t("chet.you") : shown?.sender_title || input.sender.actor_id;
  const senderInitial = Array.from(sender.trim())[0]?.toUpperCase() || "?";
  const notes = shown
    ? [
        shown.copy ? t("chet.groupMessageCopy") : "",
        shown.truncated ? t("chet.groupMessageTruncated") : "",
        shown.has_attachments ? t("chet.groupMessageAttachments") : "",
      ].filter(Boolean)
    : [];
  const senderMeta = (
    <>
      {shown ? (
        <span
          className="max-w-full truncate text-[var(--color-text-tertiary)]"
          title={shown.group_title}
        >
          · {shown.group_title}
        </span>
      ) : null}
      <Time value={shown?.sent_at || item.createdAt} />
      {shown && onOpen ? (
        <MetaLink
          className="relative inline-flex !min-h-0 !min-w-0 items-center rounded-sm text-[var(--color-text-tertiary)] underline-offset-2 after:absolute after:-inset-y-2.5 after:-inset-x-1 after:content-[''] hover:text-[var(--color-text-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
          onClick={() => onOpen(input.group_id, input.event_id)}
        >
          {t("chet.openInGroup")}
        </MetaLink>
      ) : null}
    </>
  );
  return (
    <div
      className="message-row lcd-row group"
      data-lcd-row
      data-lcd-user={isUserSender ? "true" : undefined}
      data-chet-side="to-chet"
      data-chet-group-sender={isUserSender ? "user" : "actor"}
      data-chet-group-message={shown ? "available" : "unavailable"}
    >
      <div className="lcd-row-head">
        {isUserSender ? (
          <>
            <span className="lcd-row-name max-w-full truncate font-semibold text-[var(--color-text-primary)]">
              {sender}
            </span>
            {senderMeta}
          </>
        ) : (
          <>
            <span className="lcd-row-who min-w-0">
              <span
                aria-hidden="true"
                className="lcd-tile inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--glass-tab-bg)] text-[10px] font-semibold text-[var(--color-text-secondary)] ring-1 ring-black/[0.06] dark:ring-white/[0.08]"
              >
                {senderInitial}
              </span>
              <span className="lcd-row-name max-w-full truncate font-semibold text-[var(--color-text-primary)]">
                {sender}
              </span>
            </span>
            {senderMeta}
          </>
        )}
      </div>
      <div className="lcd-row-body">
        <div className="lcd-row-content">
          {shown ? (
            <ChetGroupMessageText text={shown.text} />
          ) : (
            <p className="text-xs text-[var(--color-text-muted)]">
              {t("chet.groupMessageUnavailable")}
            </p>
          )}
          {notes.length ? (
            <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">{notes.join(" · ")}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function GroupReplyLine({
  item,
  onOpen,
  inBubble = false,
}: {
  item: ChetRequestItem;
  onOpen?: OpenGroupMessage;
  inBubble?: boolean;
}) {
  const { t } = useTranslation(["modals", "chat"]);
  const message = item.group?.message;
  if (!item.group || message?.status !== "available") return null;
  const replyId = message.reply_event_id;
  const baseClass = inBubble
    ? "mt-2.5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 border-t border-[var(--glass-border-subtle)]/60 pt-2 text-xs leading-5 text-[var(--color-text-tertiary)]"
    : "flex flex-wrap items-baseline gap-x-2 text-xs leading-5 text-[var(--color-text-tertiary)]";
  if (replyId) {
    const { group_id: groupId } = item.group.input;
    return (
      <p className={baseClass} data-chet-group-reply-line>
        <span>{t("chet.repliedInGroup")}</span>
        {onOpen ? (
          <MetaLink
            className="relative inline-flex h-6 !min-h-0 !min-w-0 items-center rounded-md px-1.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-y-2 after:-inset-x-0.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
            onClick={() => onOpen(groupId, replyId)}
          >
            {t("chet.openReply")}
          </MetaLink>
        ) : null}
      </p>
    );
  }
  const replyRequested =
    message.reply_requested === true || message.message_mode === "request_reply";
  return item.state === "completed" && replyRequested ? (
    <p className={baseClass} data-chet-group-reply-line>
      {t("chet.noGroupReply")}
    </p>
  ) : null;
}

function ImMessageBlock({ item }: { item: ChetRequestItem }) {
  const { t } = useTranslation(["modals", "chat"]);
  if (!item.im) return null;
  const { input } = item.im;
  const sender = input.sender_name.trim() || t("chet.you");
  const initial = Array.from(sender)[0]?.toUpperCase() || "?";
  const platformLabel = formatImPlatformLabel(input.platform, t);
  const attachments = input.attachments ?? [];
  const attachmentsFailed = input.attachments_failed ?? 0;
  const hasText = input.text.trim().length > 0;
  const showLegacyAttachmentNote =
    attachments.length === 0 && attachmentsFailed === 0 && input.has_attachments;
  return (
    <div
      className="message-row lcd-row group"
      data-lcd-row
      data-lcd-user="true"
      data-chet-side="to-chet"
      data-chet-im-message
      data-chet-im-platform={input.platform}
    >
      <div className="lcd-row-head">
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[var(--color-bg-tertiary)] text-[10px] font-semibold text-[var(--color-text-primary)] ring-1 ring-[var(--glass-border-subtle)]"
          >
            {initial}
          </span>
          <span className="min-w-0 truncate font-semibold text-[var(--color-text-primary)]">
            {sender}
          </span>
        </span>
        <span
          data-chet-im-origin-badge
          className="inline-flex max-w-full items-center gap-1 self-center rounded-full border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--color-text-secondary)]"
        >
          {t("chet.im.directChannelTitle", {
            platform: platformLabel,
            defaultValue: "{{platform}} Direct",
          })}
        </span>
        <Time value={item.createdAt} />
      </div>
      <div className="lcd-row-body">
        <div className="lcd-row-content">
          {hasText ? (
            <div className="whitespace-pre-wrap break-words text-[0.875rem] leading-[1.65] text-[var(--color-text-primary)]">
              {input.text}
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div
              data-chet-im-attachments
              className={classNames("flex flex-wrap gap-1.5", hasText ? "mt-2" : "mt-0.5")}
            >
              {attachments.map((attachment, idx) => {
                const isImage =
                  attachment.kind === "image" ||
                  attachment.mime_type.toLowerCase().startsWith("image/");
                const displayName =
                  attachment.title.trim() || attachment.path.split("/").pop() || attachment.kind;
                const sizeLabel = formatAttachmentSize(attachment.bytes);
                return (
                  <span
                    key={`${attachment.sha256 || attachment.path}-${idx}`}
                    data-chet-im-attachment={attachment.kind}
                    title={displayName}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)]/70 px-2 py-1 text-[11px] leading-4 text-[var(--color-text-secondary)]"
                  >
                    {isImage ? (
                      <ImageIcon
                        size={12}
                        aria-hidden="true"
                        className="flex-none text-[var(--color-text-muted)]"
                      />
                    ) : (
                      <FileIcon
                        size={12}
                        aria-hidden="true"
                        className="flex-none text-[var(--color-text-muted)]"
                      />
                    )}
                    <span className="max-w-[14rem] truncate text-[var(--color-text-primary)]">
                      {displayName}
                    </span>
                    {sizeLabel ? (
                      <span className="flex-none tabular-nums text-[var(--color-text-muted)]">
                        {sizeLabel}
                      </span>
                    ) : null}
                  </span>
                );
              })}
            </div>
          ) : null}
          {attachmentsFailed > 0 ? (
            <p
              data-chet-im-attachments-failed={attachmentsFailed}
              data-status-tone="warning"
              className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300"
            >
              {attachments.length > 0
                ? t("chet.im.attachmentsPartiallyFailed", {
                    count: attachmentsFailed,
                    defaultValue:
                      "{{count}} more attachment(s) failed to download and did not reach Chet",
                  })
                : t("chet.im.attachmentsFailed", {
                    count: attachmentsFailed,
                    defaultValue:
                      "{{count}} attachment(s) failed to download and did not reach Chet",
                  })}
            </p>
          ) : null}
          {showLegacyAttachmentNote ? (
            <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
              {t("chet.groupMessageAttachments")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ImReplyLine({ item, inBubble = false }: { item: ChetRequestItem; inBubble?: boolean }) {
  const { t } = useTranslation(["modals", "chat"]);
  if (!item.im?.delivery) return null;
  const { delivery, input } = item.im;
  const platformLabel = formatImPlatformLabel(input.platform, t);
  const mutedClass = inBubble
    ? "mt-2.5 border-t border-[var(--glass-border-subtle)]/60 pt-2 text-xs leading-5 text-[var(--color-text-tertiary)]"
    : "text-xs leading-5 text-[var(--color-text-tertiary)]";
  if (delivery.status === "covered") {
    return (
      <p data-chet-im-delivery="covered" className={mutedClass}>
        {t("chet.im.deliveryCovered", { defaultValue: "Covered by the stop reply" })}
      </p>
    );
  }
  if (delivery.status === "sent") {
    return (
      <p data-chet-im-delivery="sent" className={mutedClass}>
        {item.state === "cancelled"
          ? t("chet.im.stoppedNotifiedInIm", {
              platform: platformLabel,
              defaultValue: "Stopped notice sent to {{platform}}",
            })
          : t("chet.im.repliedInIm", {
              platform: platformLabel,
              defaultValue: "Replied in {{platform}}",
            })}
      </p>
    );
  }
  if (delivery.status === "pending") {
    return (
      <p data-chet-im-delivery="pending" className={mutedClass}>
        {t("chet.im.sendingToIm", {
          platform: platformLabel,
          defaultValue: "Sending reply to {{platform}}…",
        })}
      </p>
    );
  }
  return (
    <p
      data-chet-im-delivery="failed"
      data-status-tone="error"
      className={classNames(
        "break-words text-xs leading-5 text-rose-600 dark:text-rose-300",
        inBubble && "mt-2.5 border-t border-[var(--glass-border-subtle)]/60 pt-2",
      )}
    >
      {delivery.error.trim()
        ? t("chet.im.deliveryFailedWithReason", {
            platform: platformLabel,
            error: delivery.error.trim(),
            defaultValue: "Could not send reply to {{platform}}: {{error}}",
          })
        : t("chet.im.deliveryFailed", {
            platform: platformLabel,
            defaultValue: "Could not send reply to {{platform}}",
          })}
    </p>
  );
}

function VoiceDelegationNote({ item }: { item: ChetRequestItem }) {
  const { t } = useTranslation(["modals", "chat"]);
  return (
    <div
      className="ml-8 min-w-0 border-l border-dashed border-[var(--color-text-tertiary)] pl-3"
      title={t("chet.voiceDelegationHint")}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[11px] leading-5 text-[var(--color-text-muted)]">
        <span className="font-semibold">{t("chet.voiceDelegation")}</span>
        <Time value={item.createdAt} />
      </div>
      <div className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--color-text-secondary)]">
        {item.text}
      </div>
    </div>
  );
}

/**
 * 实时态与工作组 InlineLiveTurn 完全一致：
 * - 活跃态（排队/思考/处理中）：左侧 ChetHead + 名称 + 6 根 2px 呼吸声波节奏条 + 柔和微光文案 + 等宽计时；
 * - 异常/未启动态：保持 2rem 左缩进对齐线，保留所有既有重试/恢复操作与 data-* 锚点。
 */
function StateLine({
  item,
  actions,
  resultIds,
  liveTurn,
  isDark,
}: {
  item: ChetRequestItem;
  actions: ChetRequestActions;
  resultIds?: string;
  liveTurn?: ChetLiveTurn | null;
  isDark?: boolean;
}) {
  const { t } = useTranslation(["modals", "chat"]);
  const state = item.state;
  const liveRhythm = isLiveRhythmState(state);

  const dot: DotState =
    state === "not_started" && item.notStartedReason === "cancelled"
      ? "inactive"
      : STATE_DOT[state];
  const problem = actions.problems.get(item.id);
  const label =
    state === "not_started"
      ? t(
          item.notStartedReason === "wait_expired"
            ? "chet.state.notStartedWaitExpired"
            : item.notStartedReason === "cancelled"
              ? "chet.state.notStartedCancelled"
              : item.notStartedReason === "assistant_unavailable"
                ? "chet.state.notStartedUnavailable"
                : item.notStartedReason === "source_unavailable"
                  ? "chet.state.notStartedSourceUnavailable"
                  : "chet.state.notStarted",
        )
      : state === "working" && item.source === "im" && item.im
        ? t("chet.im.workingStreaming", {
            platform: formatImPlatformLabel(item.im.input.platform, t),
            defaultValue: "Working and streaming to {{platform}}…",
          })
        : state === "unconfirmed" && item.source === "voice"
          ? t("chet.state.voicePending")
          : state === "completed" && item.outcomeShownLater
            ? t("chet.state.completedLater")
            : t(`chet.state.${state}`);

  if (liveRhythm) {
    return (
      <ChetLiveTurnBlock
        live={liveTurn}
        state={state}
        dot={dot}
        fallbackLabel={label}
        createdAt={item.createdAt}
        isDark={Boolean(isDark)}
        resultIds={resultIds}
      />
    );
  }

  return (
    <div className="space-y-1 pl-0.5">
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-text-muted)]"
        data-chet-viewable={resultIds ? "true" : undefined}
        data-chet-result-ids={resultIds}
      >
        <span
          aria-hidden="true"
          data-status-dot={dot}
          className={classNames("h-2 w-2 flex-none rounded-full", DOT_CLASS[dot])}
        />
        <span
          className={classNames(
            "min-w-0 break-words",
            dot === "attention" && "text-amber-700 dark:text-amber-300",
            dot === "failed" && "text-rose-600 dark:text-rose-300",
          )}
          data-status-tone={
            dot === "attention" ? "warning" : dot === "failed" ? "error" : undefined
          }
        >
          {label}
        </span>
        {state === "not_started" && item.source === "text" ? (
          <ActionButton
            disabled={
              actions.sendAgainDisabled || actions.resentIds.has(item.id) || item.sourceMissing
            }
            title={t("chet.sendAgainHint")}
            onClick={() =>
              actions.onSendAgain(item.id, {
                text: item.text,
                ...(item.reply
                  ? {
                      reply_to: item.reply.id,
                      quote: { role: item.reply.role, text: item.reply.text },
                    }
                  : {}),
                context: item.context,
                ...(item.groups?.length ? { groups: item.groups } : {}),
                ...(item.attachments?.length ? { attachments: item.attachments } : {}),
              })
            }
          >
            {t(actions.resentIds.has(item.id) ? "chet.resent" : "chet.sendAgain")}
          </ActionButton>
        ) : null}
        {state === "send_unknown" ? (
          <ActionButton title={t("chet.retryHint")} onClick={() => actions.onRetry(item.id)}>
            {t("chet.retry")}
          </ActionButton>
        ) : null}
        {state === "send_unknown" || state === "send_conflict" ? (
          <>
            <ActionButton onClick={() => actions.onPutBack(item.id)}>
              {t("chet.putBack")}
            </ActionButton>
            <ActionButton title={t("chet.dismissHint")} onClick={() => actions.onDismiss(item.id)}>
              {t("chet.dismiss")}
            </ActionButton>
          </>
        ) : null}
      </div>
      {problem?.kind === "retry_refused" ? (
        <p
          className="flex flex-wrap items-center gap-2 pl-4 text-xs text-rose-600 dark:text-rose-300"
          data-status-tone="error"
        >
          <span>
            {t("chet.retryRefused", { error: chetRefusalText(t, problem.code, problem.message) })}
          </span>
          {problem.recoveryOwners.length ? (
            <ActionButton onClick={() => actions.onReviewRecovery(problem.recoveryOwners)}>
              {t("codexVoiceReviewRecoveryRecords")}
            </ActionButton>
          ) : null}
        </p>
      ) : null}
      {state === "send_unknown" && !actions.storageAvailable ? (
        <p className="pl-4 text-xs text-[var(--color-text-muted)]">{t("chet.notKeptHere")}</p>
      ) : null}
    </div>
  );
}

export function RequestEntry({
  item,
  onOpenReplyTarget,
  isDark,
  actions,
  liveTurn,
  receipts,
  receiptBusy,
  onRestoreReceipt,
  onOpenPersonalTab,
  onOpenGroup,
  onOpenGroupMessage,
  onBringToTerminal,
}: {
  item: ChetRequestItem;
  onOpenReplyTarget?: (id: string) => void;
  isDark: boolean;
  actions: ChetRequestActions;
  liveTurn?: ChetLiveTurn | null;
  receipts?: readonly ChetReceipt[];
  receiptBusy?: boolean;
  onRestoreReceipt?: (changeId: string) => Promise<ChetSaveError>;
  onOpenPersonalTab?: (tab: ChetFileId) => void;
  onOpenGroup?: (groupId: string) => void;
  onOpenGroupMessage?: OpenGroupMessage;
  onBringToTerminal?: (command: string) => void;
}) {
  const { t } = useTranslation(["modals", "chat"]);
  const chetName = useChetName();
  const [delegationShown, setDelegationShown] = useState(false);
  const outcome = item.outcome && !item.outcomeShownLater ? item.outcome : null;
  const answered = Boolean(outcome && (outcome.text.trim() || outcome.error.trim()));
  const folded = item.source === "voice" && answered;
  const isSystemOrigin = Boolean(item.origin);
  const showState = item.state !== "completed" || !answered;
  const stateResultIds =
    item.source === "voice" && !answered && !item.outcomeShownLater
      ? item.shownResultIds?.join(" ") || item.resultId
      : undefined;
  const requestGroups = item.groups ?? [];
  const requestAttachments = item.attachments ?? [];
  const matchedResultIds = item.shownResultIds?.length
    ? item.shownResultIds
    : item.resultId
      ? [item.resultId]
      : [];
  const entryReceipts =
    receipts?.length && matchedResultIds.length
      ? receipts.filter((receipt) => matchedResultIds.includes(receipt.result_id))
      : [];

  // 系统发起的首轮引导或定时整理若未启动、取消或失败，时间线里静默隐藏（整理失败由 last_run 展示）。
  if (
    isSystemOrigin &&
    !isLiveRhythmState(item.state) &&
    !(item.state === "completed" && answered)
  ) {
    return null;
  }

  return (
    <article
      className="space-y-1.5"
      data-chet-request={item.source}
      data-chet-origin={item.origin}
      data-chet-state={item.state}
    >
      {item.sourceMissing ? (
        <p className="text-xs text-[var(--color-text-muted)]">{t("chet.sourceMissing")}</p>
      ) : isSystemOrigin ? null : item.source === "text" ? (
        <UserBlock
          id={item.id}
          text={item.text}
          quote={
            item.reply && (
              <MessageReplyQuote
                text={item.reply.text}
                replyToEventId={item.reply.id}
                onOpenReplyTarget={onOpenReplyTarget}
              />
            )
          }
          footer={
            <ChetMessageFooter
              id={item.id}
              role="user"
              text={item.text}
              attachmentTitles={requestAttachments.map((file) => file.title).join(", ")}
              actions={actions}
              ready={
                item.state !== "sending" &&
                item.state !== "send_unknown" &&
                item.state !== "send_conflict"
              }
              branchable={
                item.state === "completed" || item.state === "failed" || item.state === "cancelled"
              }
            />
          }
          meta={
            <>
              <span className="lcd-row-name font-semibold text-[var(--color-text-primary)]">
                {t("chet.you")}
              </span>
              {!requestGroups.length && item.context ? (
                onOpenGroup ? (
                  <MetaLink
                    title={item.context.group_title}
                    onClick={() => onOpenGroup(item.context!.group_id)}
                  >
                    · {item.context.group_title}
                  </MetaLink>
                ) : (
                  <span className="max-w-full truncate" title={item.context.group_title}>
                    · {item.context.group_title}
                  </span>
                )
              ) : null}
              <Time value={item.createdAt} />
            </>
          }
          attachments={
            requestAttachments.length > 0 ? (
              <ChetRequestAttachments
                requestId={item.id}
                attachments={requestAttachments}
                hasText={false}
              />
            ) : undefined
          }
        />
      ) : item.source === "group" ? (
        <GroupMessageBlock item={item} onOpen={onOpenGroupMessage} />
      ) : item.source === "im" ? (
        <ImMessageBlock item={item} />
      ) : folded ? null : (
        <VoiceDelegationNote item={item} />
      )}

      {outcome && answered ? (
        <ChetBlock
          resultIds={matchedResultIds}
          footer={
            item.resultId && (
              <ChetMessageFooter
                id={item.resultId}
                role="assistant"
                actions={actions}
                text={outcome.text}
                ready={item.state === "completed" && outcome.status === "completed"}
                branchable={item.state === "completed" && outcome.status === "completed"}
              />
            )
          }
          meta={
            <>
              <span className="lcd-row-name">{chetName}</span>
              {item.origin === "memory_upkeep" ? (
                <span className="text-[var(--color-text-tertiary)]">
                  {t("chet.personal.upkeepBadge")}
                </span>
              ) : null}
              <Time value={item.resultAt} />
              {folded ? (
                <button
                  type="button"
                  aria-expanded={delegationShown}
                  aria-label={t("chet.voiceDelegation")}
                  title={t("chet.voiceDelegationHint")}
                  onClick={() => setDelegationShown((shown) => !shown)}
                  className="relative -my-0.5 inline-flex h-6 !min-h-0 !min-w-6 items-center justify-center gap-0.5 self-center rounded-sm px-1 after:absolute after:-inset-2 after:content-[''] hover:text-[var(--color-text-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
                >
                  <Chevron expanded={delegationShown} />
                  <MessageSquareQuoteIcon size={12} aria-hidden="true" className="flex-none" />
                </button>
              ) : null}
            </>
          }
        >
          {folded && delegationShown ? (
            <div className="mb-2">
              <VoiceDelegationNote item={item} />
            </div>
          ) : null}
          {outcome.text.trim() ? (
            item.state === "working" || item.state === "preparing" ? (
              <StreamingMarkdownBody content={outcome.text} isDark={isDark} />
            ) : (
              <LazyMarkdownRenderer
                content={outcome.text}
                isDark={isDark}
                className="max-w-full"
                onBringToTerminal={onBringToTerminal}
                fallback={<div className="whitespace-pre-wrap">{outcome.text}</div>}
              />
            )
          ) : null}
          {item.state === "failed" && outcome.error.trim() ? (
            <p
              className="mt-1 whitespace-pre-wrap text-xs text-rose-600 dark:text-rose-300"
              data-status-tone="error"
            >
              {outcome.error}
            </p>
          ) : null}
          {entryReceipts.length > 0 ? (
            <ChetReceiptList
              receipts={entryReceipts}
              busy={receiptBusy}
              onRestore={onRestoreReceipt}
              onOpenPersonalTab={onOpenPersonalTab}
            />
          ) : null}
          {item.source === "group" ? (
            <GroupReplyLine item={item} onOpen={onOpenGroupMessage} inBubble />
          ) : null}
          {item.source === "im" ? <ImReplyLine item={item} inBubble /> : null}
        </ChetBlock>
      ) : null}

      {showState ? (
        <StateLine
          item={item}
          actions={actions}
          resultIds={stateResultIds}
          liveTurn={liveTurn}
          isDark={isDark}
        />
      ) : null}
      {!(outcome && answered) && item.source === "group" ? (
        <GroupReplyLine item={item} onOpen={onOpenGroupMessage} />
      ) : null}
      {!(outcome && answered) && item.source === "im" ? <ImReplyLine item={item} /> : null}
    </article>
  );
}

export function TranscriptEntry({
  role,
  text,
  meta,
  note,
}: {
  role: "user" | "assistant";
  text: string;
  meta: ReactNode;
  note?: string;
}) {
  return role === "user" ? (
    <UserBlock meta={meta} text={text} note={note} />
  ) : (
    <SpokenBlock meta={meta}>
      <div className="whitespace-pre-wrap">{text}</div>
      {note ? <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{note}</p> : null}
    </SpokenBlock>
  );
}

/** 语音口述轮折叠行：保留 `[data-chet-voice-run] > button` 直接子结构兼容既有单测。 */
export function VoiceRun({
  turns,
  expanded,
  onToggle,
}: {
  turns: readonly ChetTranscriptItem[];
  expanded: boolean;
  onToggle(): void;
}) {
  const { t } = useTranslation(["modals", "chat"]);
  const chetName = useChetName();
  const last = turns[turns.length - 1];
  const gap = turns.some((turn) => !turn.final)
    ? "chet.transcriptUnfinished"
    : turns.some((turn) => !turn.complete)
      ? "chet.transcriptIncomplete"
      : null;
  return (
    <div
      data-chet-side="from-chet"
      className="ml-8 min-w-0 max-w-[min(100%-2rem,50rem)]"
      data-chet-voice-run
      data-chet-spoken
    >
      <button
        type="button"
        aria-expanded={expanded}
        title={t("chet.voiceRunHint")}
        onClick={onToggle}
        className="relative flex w-full !min-h-7 !min-w-0 flex-wrap items-center gap-x-1.5 rounded-sm py-0.5 text-left text-xs leading-5 text-[var(--color-text-muted)] after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] hover:text-[var(--color-text-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
      >
        <Chevron expanded={expanded} />
        <span className="font-semibold">{chetName}</span>
        <VoiceMark label={t("chet.sourceTranscript")} hint={t("chet.voiceRunHint")} />
        <Time value={last.createdAt} />
        {expanded ? null : <span className="min-w-24 flex-1 basis-0 truncate">{last.text}</span>}
      </button>
      {expanded || !gap ? null : (
        <p className="text-[11px] leading-5 text-amber-700 dark:text-amber-300">{t(gap)}</p>
      )}
      {expanded ? (
        <div className="mt-1 space-y-2 border-l border-[var(--color-border-primary)] pl-3">
          {turns.map((turn) => (
            <div key={turn.id} className="min-w-0">
              <div className="whitespace-pre-wrap break-words text-sm leading-6 text-[var(--color-text-muted)]">
                {turn.text}
              </div>
              {turn.complete ? null : (
                <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  {t(turn.final ? "chet.transcriptIncomplete" : "chet.transcriptUnfinished")}
                </p>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
