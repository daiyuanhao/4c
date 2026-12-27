import { useTranslation } from "react-i18next";
import { CloseIcon, ReplyIcon } from "../../components/Icons";
import { classNames } from "../../utils/classNames";

/** The same cancellable preview above the Group and Chet text inputs. */
export function ComposerReplyBar({
  replyByDisplayName,
  text,
  fixedReply = false,
  isDark,
  onCancelReply,
}: {
  replyByDisplayName: string;
  text?: string;
  fixedReply?: boolean;
  isDark: boolean;
  onCancelReply: () => void;
}) {
  const { t } = useTranslation("chat");
  // 清洗引用预览里的常见 Markdown 标记，避免手机窄屏下露出原始 ** 或换行。
  const replyPreviewText = text
    ? text
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/\s+/g, " ")
        .trim() || text.trim()
    : "";

  return (
    <div
      className={classNames(
        "mx-1 mb-0.5 flex items-center gap-1.5 border-b px-2 py-1.5 text-xs",
        isDark
          ? "border-white/[0.06] text-[var(--color-text-secondary)]"
          : "border-black/[0.06] text-gray-500",
      )}
    >
      <ReplyIcon size={12} className="flex-shrink-0 opacity-50" />
      <span
        className={classNames(
          "min-w-0 flex-1",
          fixedReply ? "[overflow-wrap:anywhere]" : "truncate",
        )}
      >
        <span className="mr-1">{t("replyingTo")}</span>
        <span className={classNames("font-medium", isDark ? "text-slate-200/90" : "text-gray-700")}>
          {replyByDisplayName}
        </span>
        {replyPreviewText ? (
          <span className={fixedReply ? "block truncate" : "ml-1.5"}>{replyPreviewText}</span>
        ) : null}
      </span>
      <button
        className={classNames(
          "shrink-0 !h-7 !w-7 !min-h-7 !min-w-7 inline-flex items-center justify-center rounded-full transition-colors",
          isDark
            ? "text-[var(--color-text-secondary)] hover:bg-white/[0.08] hover:text-[var(--color-text-primary)]"
            : "text-gray-500 hover:bg-black/[0.06] hover:text-gray-600",
        )}
        type="button"
        onClick={onCancelReply}
        title={t("cancelReply")}
        aria-label={t("cancelReply")}
      >
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
