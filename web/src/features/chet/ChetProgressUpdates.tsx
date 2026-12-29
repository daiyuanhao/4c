import { useTranslation } from "react-i18next";
import {
  UpdateFoldHeader,
  UpdateMember,
  type ToggleUpdate,
} from "../../components/timelineUpdates/UpdateFold";
import { recentSenders, updateDetailKey } from "../../utils/timelineUpdates";
import { classNames } from "../../utils/classNames";
import { ChetGroupMessageText } from "./ChetGroupMessageText";
import { Time, type OpenGroupMessage } from "./ChetTimelineRows";
import type { ChetProgressItem } from "./chetTimeline";

function progressSender({ message, input }: ChetProgressItem, you: string) {
  return input.sender.kind === "user"
    ? you
    : (message?.status === "available" && message.sender_title) || input.sender.actor_id;
}

function progressPreview({ message }: ChetProgressItem, unavailable: string, attachments: string) {
  if (message?.status !== "available") return unavailable;
  return message.text.trim().split(/\r?\n/, 1)[0] || (message.has_attachments ? attachments : "");
}

type ProgressProps = { item: ChetProgressItem; onOpen?: OpenGroupMessage };

/** Keep a single update a direct link. A grouped one opens in place and keeps that link. */
export function GroupProgressLine({
  item,
  onOpen,
  expanded,
  onToggle,
}: ProgressProps & { expanded?: boolean; onToggle?: ToggleUpdate }) {
  const { t } = useTranslation("modals");
  const { input, message } = item;
  const shown = message?.status === "available" ? message : null;
  const sender = progressSender(item, t("chet.you"));
  const preview = progressPreview(
    item,
    t("chet.groupMessageUnavailable"),
    t("chet.groupMessageAttachments"),
  );
  const source = [sender, shown?.group_title].filter(Boolean).join(" · ");
  const openSource = () => onOpen?.(input.group_id, input.event_id);
  const time = <Time value={shown?.sent_at || item.createdAt} />;
  if (onToggle) {
    return (
      <div data-chet-progress={item.id} data-chet-input-id={item.id} tabIndex={-1}>
        <UpdateMember
          detailKey={updateDetailKey(item.id)}
          sender={sender}
          context={shown?.group_title}
          title={source}
          preview={preview}
          open={!!expanded && !!shown}
          onToggle={shown ? onToggle : undefined}
        >
          {shown ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
                {time}
                {shown.truncated ? <span>{t("chet.groupMessageTruncated")}</span> : null}
                {shown.has_attachments ? <span>{t("chet.groupMessageAttachments")}</span> : null}
                {onOpen ? (
                  <button
                    type="button"
                    onClick={openSource}
                    className="relative inline-flex !min-h-0 !min-w-0 items-center text-[var(--color-text-secondary)] underline-offset-2 after:absolute after:-inset-y-2.5 after:-inset-x-1 after:content-[''] hover:underline"
                  >
                    {t("chet.openInGroup")}
                  </button>
                ) : null}
              </div>
              <ChetGroupMessageText text={shown.text} />
            </>
          ) : null}
        </UpdateMember>
      </div>
    );
  }
  const summary = shown?.text.trim().replace(/\s+/g, " ") || preview;
  const line = (
    <>
      <span className="shrink-0 font-medium text-[var(--color-text-secondary)]">
        {t("chet.groupProgress")}
      </span>
      <span className="max-w-[28%] truncate" title={source}>
        {sender}
        {shown?.group_title ? (
          <span className="sr-only @lg/progress:not-sr-only"> · {shown.group_title}</span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1 truncate text-[var(--color-text-secondary)]">{summary}</span>
      <span className="sr-only shrink-0 @sm/progress:not-sr-only">{time}</span>
    </>
  );
  const row =
    "@container/progress flex w-full min-w-0 items-center gap-2 text-left text-xs leading-5 text-[var(--color-text-tertiary)]";
  if (!shown || !onOpen) {
    return (
      <div className={row} data-chet-progress={item.id} data-chet-input-id={item.id} tabIndex={-1}>
        {line}
      </div>
    );
  }
  return (
    <button
      type="button"
      data-chet-progress={item.id}
      data-chet-input-id={item.id}
      className={classNames(
        row,
        "!min-h-7 !min-w-0 rounded-md py-1 transition-colors hover:bg-[var(--glass-tab-bg)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]",
      )}
      title={t("chet.openInGroup")}
      aria-label={[t("chet.groupProgress"), source, summary, t("chet.openInGroup")]
        .filter(Boolean)
        .join(" · ")}
      onClick={openSource}
    >
      {line}
    </button>
  );
}

export function ChetProgressUpdates({
  updates,
  foldKey,
  choices,
  onToggle,
  onOpen,
}: {
  updates: ChetProgressItem[];
  foldKey: string;
  choices: ReadonlyMap<string, boolean>;
  onToggle: ToggleUpdate;
  onOpen?: OpenGroupMessage;
}) {
  const { t } = useTranslation("modals");
  const open = choices.get(foldKey) ?? false;
  const newest = updates[updates.length - 1];
  const you = t("chet.you");
  const sender = (item: ChetProgressItem) => progressSender(item, you);
  const preview = progressPreview(
    newest,
    t("chet.groupMessageUnavailable"),
    t("chet.groupMessageAttachments"),
  );
  return (
    <div className="min-w-0">
      <UpdateFoldHeader
        foldKey={foldKey}
        kind="progress"
        count={updates.length}
        open={open}
        onToggle={onToggle}
        senders={recentSenders(updates, sender)}
        preview={[sender(newest), preview].filter(Boolean).join(" · ")}
      />
      {open
        ? updates.map((item) => (
            <GroupProgressLine
              key={item.id}
              item={item}
              onOpen={onOpen}
              expanded={choices.get(updateDetailKey(item.id))}
              onToggle={onToggle}
            />
          ))
        : null}
    </div>
  );
}
