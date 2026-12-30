import { useRef, useState, type ReactNode } from "react";
import { GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LedgerEvent } from "../../types";
import { CopyIcon, MoreHorizontalIcon, MoreIcon, ReplyIcon } from "../Icons";
import { Button } from "../ui/button";
import { classNames } from "../../utils/classNames";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

export interface MessageActionsProps {
  readOnly?: boolean;
  copyableMessageText: string;
  onCopyMessageText: () => void;
  onCopyLink?: (id: string) => void;
  /** A filtered view's way into the whole conversation; first on the bar. */
  onShowInConversation?: (id: string) => void;
  onRelay?: (event: LedgerEvent) => void;
  /** 从当前消息分叉出新的独立并发分身（Chet 或工作组消息均可传入）。 */
  onBranch?: () => void;
  /** 不支持分叉（如远端成员或不支持结构化的 Runtime）时置灰并展示原因提示。 */
  branchDisabled?: boolean;
  branchDisabledReason?: string;
  /** Absent where Reply is not offered, as in a view without this Group's composer. */
  onReply?: () => void;
  canReply: boolean;
  eventId?: string;
  event: LedgerEvent;
  /** Whether the message is pinned, with the way to change it; absent where pins are not offered. */
  pinned?: boolean;
  onTogglePin?: () => void;
  /** Opens the recipient list where the message's footer offers no way to it. */
  onShowRecipients?: () => void;
  /** The footer shares the same bar on desktop and touch, with a menu for narrow columns. */
  part: "bar" | "menu";
}

type MessageAction = {
  key: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  run: () => void;
};
type MenuSection = { key: string; actions: MessageAction[] };

// The narrow-column fallback puts the inline actions first in the menu.
export function MessageActions(props: MessageActionsProps) {
  const { t } = useTranslation(["chat", "common"]);
  if (props.readOnly) return null;
  const primary: MessageAction[] = [];
  const show: MessageAction | null =
    props.eventId && props.onShowInConversation
      ? {
          key: "show",
          label: t("showInConversation"),
          run: () => props.onShowInConversation?.(props.eventId!),
        }
      : null;
  if (props.canReply && props.onReply)
    primary.push({ key: "reply", label: t("reply"), run: props.onReply });
  if (props.copyableMessageText)
    primary.push({ key: "copy", label: t("copyText"), run: props.onCopyMessageText });
  const overflow: MessageAction[] = [];
  if (props.eventId && (props.onBranch || props.branchDisabled))
    overflow.push({
      key: "branch",
      label: t("branchInNewChat"),
      icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden="true" />,
      disabled: Boolean(props.branchDisabled || !props.onBranch),
      disabledReason: props.branchDisabledReason,
      run: () => {
        if (!props.branchDisabled) props.onBranch?.();
      },
    });
  if (props.eventId && props.onRelay)
    overflow.push({ key: "relay", label: t("relay"), run: () => props.onRelay?.(props.event) });
  if (props.onShowRecipients)
    overflow.push({
      key: "recipients",
      label: t("showRecipientStatus"),
      run: props.onShowRecipients,
    });
  if (props.eventId && props.onTogglePin)
    overflow.push({
      key: "pin",
      label: t(props.pinned ? "pins.unpin" : "pins.pin"),
      run: props.onTogglePin,
    });
  if (props.eventId && props.onCopyLink)
    overflow.push({
      key: "link",
      label: t("copyLink"),
      run: () => props.onCopyLink?.(props.eventId!),
    });
  const more = { key: "more", actions: overflow };
  const align = props.event.by === "user" ? "end" : "start";
  if (props.part === "menu") {
    const compactMenu = [{ key: "main", actions: primary }, more].filter(
      (section) => section.actions.length > 0,
    );
    if (!compactMenu.length) return null;
    return (
      <div className="message-actions-menu">
        <MessageActionMenu sections={compactMenu} align={align} label={t("messageActions")}>
          <Button
            variant="ghost"
            size="sm"
            className="rounded-lg px-2 text-xs"
            aria-label={t("messageActions")}
            title={t("messageActions")}
          >
            <MoreIcon size={14} aria-hidden="true" />
          </Button>
        </MessageActionMenu>
      </div>
    );
  }
  const bar = show ? [show, ...primary] : primary;
  if (!bar.length && !overflow.length) return null;
  return (
    <div
      className={`message-actions-inline flex-wrap items-center gap-0.5 ${align === "end" ? "justify-end" : "justify-start"}`}
      data-message-actions-inline
    >
      {bar.map((action) => (
        <Button
          key={action.key}
          variant="ghost"
          size="sm"
          className="min-h-7 gap-1 rounded-lg px-2 py-1 text-xs duration-150"
          data-show-in-chat={action === show || undefined}
          data-message-action-key={action.key}
          aria-label={action.key === "copy" ? action.label : undefined}
          title={action.key === "copy" || action.key === "reply" ? action.label : undefined}
          onClick={action.run}
        >
          {action.key === "copy" ? (
            <>
              <CopyIcon size={13} aria-hidden="true" />
              <span data-action-label="copy">{t("common:copy", { defaultValue: "Copy" })}</span>
            </>
          ) : (
            <>
              {action.key === "reply" ? (
                <ReplyIcon data-action-preview-icon="" size={13} aria-hidden="true" />
              ) : null}
              <span data-action-label={action.key}>{action.label}</span>
            </>
          )}
        </Button>
      ))}
      {overflow.length ? (
        <MessageActionMenu sections={[more]} align={align} label={t("messageActions")}>
          <Button
            variant="ghost"
            size="sm"
            className="min-h-7 rounded-lg px-2 py-1 text-xs duration-150"
            aria-label={t("messageActions")}
            title={t("messageActions")}
          >
            <MoreHorizontalIcon size={14} aria-hidden="true" />
          </Button>
        </MessageActionMenu>
      ) : null}
    </div>
  );
}

function MessageActionMenu({
  sections,
  align,
  label,
  children,
}: {
  sections: MenuSection[];
  align: "start" | "end";
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const replySelected = useRef(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align={align}
        side="top"
        collisionPadding={12}
        data-lcd-menu
        className="min-w-36 max-w-[min(20rem,var(--radix-popover-content-available-width))] p-1"
        onCloseAutoFocus={(event) => {
          // Reply moves focus to the composer; keep it there.
          if (replySelected.current) {
            event.preventDefault();
            replySelected.current = false;
          }
        }}
      >
        {sections.map((section, index) => (
          <div
            key={section.key}
            className={classNames(
              "flex flex-col",
              index > 0 && "mt-1 border-t border-[var(--glass-border-subtle)] pt-1",
            )}
            role="group"
            aria-label={label}
          >
            {section.actions.map((action) => (
              <Button
                key={action.key}
                variant="ghost"
                size="sm"
                data-message-menu-action={action.key}
                aria-disabled={action.disabled || undefined}
                title={action.disabled ? action.disabledReason || action.label : undefined}
                className={classNames(
                  "h-auto min-h-8 justify-start gap-2 rounded-lg px-3 py-1.5 text-left",
                  action.disabled &&
                    "cursor-not-allowed opacity-55 hover:bg-transparent hover:text-[var(--color-text-secondary)]",
                )}
                onClick={() => {
                  if (action.disabled) return;
                  replySelected.current = action.key === "reply";
                  setOpen(false);
                  action.run();
                }}
              >
                {action.icon ? (
                  <span className="mt-0.5 shrink-0 self-start opacity-75">{action.icon}</span>
                ) : null}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{action.label}</span>
                  {action.disabled && action.disabledReason ? (
                    <span className="whitespace-normal text-[11px] font-normal leading-4 text-[var(--color-text-tertiary)]">
                      {action.disabledReason}
                    </span>
                  ) : null}
                </span>
              </Button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
