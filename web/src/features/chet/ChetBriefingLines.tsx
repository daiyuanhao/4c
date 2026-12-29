import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChetBriefing } from "../../services/api/chetPersonal";
import { classNames } from "../../utils/classNames";

/**
 * 巡检 / 主动简报卡片条目：
 * - 第一层仅展示清晰的任务标题，避免中英文混排断句出现孤字；
 * - 第二层展示紧凑元信息（状态文案 + 轻量组名跳转胶囊），压制触屏 pointer:coarse 44px 撑高并用透明伪元素保留舒适热区。
 */
export function ChetBriefingLines({
  briefing,
  onOpenGroup,
}: {
  briefing: ChetBriefing;
  onOpenGroup?: (groupId: string) => void;
}) {
  const { t } = useTranslation("modals");
  return (
    <div data-chet-briefing>
      <ul className="divide-y divide-[var(--glass-border-subtle)]/55">
        {briefing.items.map((item) => {
          const isDone = item.kind === "done";
          const groupLabel = item.group_title || item.group_id;
          return (
            <li
              key={`${item.group_id}:${item.task_id}`}
              data-chet-briefing-item={item.kind}
              className="flex items-start gap-2.5 py-2 first:pt-0.5 last:pb-0.5"
            >
              <span
                aria-hidden="true"
                className="mt-[0.2rem] flex h-4 w-4 flex-none items-center justify-center"
              >
                {isDone ? (
                  <Check
                    size={14}
                    strokeWidth={2.2}
                    className="text-emerald-600/80 dark:text-emerald-400/80"
                  />
                ) : (
                  <span
                    data-status-dot="attention"
                    className="h-2 w-2 rounded-full bg-amber-500 ring-2 ring-amber-500/20"
                  />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={classNames(
                    "break-words text-[13.5px] leading-[1.45]",
                    isDone
                      ? "font-normal text-[var(--color-text-primary)]/85"
                      : "font-medium text-[var(--color-text-primary)]",
                  )}
                >
                  {item.title || item.task_id}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4">
                  <span
                    className={
                      isDone
                        ? "text-[var(--color-text-tertiary)]"
                        : "text-amber-600/90 dark:text-amber-400/90"
                    }
                  >
                    {t(`chet.personal.${item.kind}`, { member: item.member })}
                  </span>
                  <span aria-hidden="true" className="text-[var(--color-text-tertiary)]/60">
                    ·
                  </span>
                  {onOpenGroup ? (
                    <button
                      type="button"
                      data-chet-briefing-group={item.group_id}
                      onClick={() => onOpenGroup(item.group_id)}
                      className="relative inline-flex h-5 !min-h-0 !min-w-0 max-w-full items-center rounded-md bg-[var(--glass-tab-bg)]/85 px-1.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-y-2.5 after:-inset-x-1 after:content-[''] hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
                    >
                      <span className="truncate">{groupLabel}</span>
                    </button>
                  ) : (
                    <span className="inline-flex h-5 max-w-full items-center rounded-md bg-[var(--glass-tab-bg)]/60 px-1.5 text-[11px] leading-none text-[var(--color-text-muted)]">
                      <span className="truncate">{groupLabel}</span>
                    </span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {briefing.more ? (
        <p
          data-chet-briefing-more
          className="mt-1 border-t border-[var(--glass-border-subtle)]/55 pt-2 pl-[1.625rem] text-xs leading-4 tabular-nums text-[var(--color-text-tertiary)]"
        >
          {t("chet.personal.more", { count: briefing.more })}
        </p>
      ) : null}
    </div>
  );
}
