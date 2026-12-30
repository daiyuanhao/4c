import { ArrowUpRight, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChetBriefing, ChetBriefingItem } from "../../services/api/chetPersonal";
import { classNames } from "../../utils/classNames";

// Keep the report's priority order. Only member-specific reasons name a member.
function briefingSections(items: readonly ChetBriefingItem[]) {
  const sections: ChetBriefingItem[][] = [];
  for (const item of items) {
    const last = sections[sections.length - 1];
    if (
      last &&
      last[0].group_id === item.group_id &&
      last[0].kind === item.kind &&
      (item.kind === "done" || item.kind === "waiting_for_user" || last[0].member === item.member)
    ) {
      last.push(item);
    } else {
      sections.push([item]);
    }
  }
  return sections;
}

export function ChetBriefingLines({
  briefing,
  onOpenGroup,
}: {
  briefing: ChetBriefing;
  onOpenGroup?: (groupId: string) => void;
}) {
  const { t } = useTranslation("modals");
  return (
    <div data-chet-briefing className="min-w-0 [overflow-wrap:anywhere]">
      {briefingSections(briefing.items).map((items, index, sections) => {
        const first = items[0];
        const startsGroup = first.group_id !== sections[index - 1]?.[0].group_id;
        const done = first.kind === "done";
        const group = first.group_title?.trim() || first.group_id;
        const status = t(`chet.personal.${first.kind}`, { member: first.member });
        return (
          <section
            key={`${first.group_id}:${first.task_id}`}
            data-chet-briefing-section={first.kind}
            className={classNames(
              "not-first:mt-2.5",
              startsGroup &&
                "not-first:border-t not-first:border-[var(--glass-border-subtle)] not-first:pt-2.5",
            )}
          >
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs leading-5">
              <h4
                className={classNames(
                  "flex min-w-0 items-start gap-1.5 font-medium",
                  done
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-amber-700 dark:text-amber-400",
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex h-5 w-4 shrink-0 items-center justify-center"
                >
                  {done ? (
                    <Check size={15} strokeWidth={2.3} />
                  ) : (
                    <span
                      data-status-dot="attention"
                      className="size-1.5 rounded-full bg-amber-500 ring-2 ring-amber-500/20"
                    />
                  )}
                </span>
                <span className="min-w-0 text-pretty">{status}</span>
              </h4>
              {!startsGroup ? null : onOpenGroup && first.group_id ? (
                <button
                  type="button"
                  data-chet-briefing-group={first.group_id}
                  onClick={() => onOpenGroup(first.group_id)}
                  title={group}
                  className="relative -my-0.5 ml-auto inline-flex h-6 !min-h-0 !min-w-0 max-w-full items-center gap-1 rounded-md px-1 pointer-coarse:-my-1 pointer-coarse:h-[44px] text-[var(--color-text-secondary)] transition-colors after:absolute after:right-0 after:inset-y-0 after:w-full after:min-w-[44px] after:content-[''] hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
                >
                  <span className="truncate">{group}</span>
                  <span className="sr-only"> · {t("chet.openInGroup")}</span>
                  <ArrowUpRight aria-hidden="true" size={13} className="shrink-0" />
                </button>
              ) : (
                <span
                  className="ml-auto max-w-full truncate text-[var(--color-text-secondary)]"
                  title={group}
                >
                  {group}
                </span>
              )}
            </div>
            <ol className="space-y-1.5 text-sm leading-[1.55] text-[var(--color-text-primary)]">
              {items.map((item, i) => (
                <li
                  key={item.task_id}
                  data-chet-briefing-item={item.kind}
                  className="flex items-baseline gap-1.5"
                >
                  <span
                    aria-hidden="true"
                    className="w-4 shrink-0 text-center text-xs tabular-nums text-[var(--color-text-tertiary)]"
                  >
                    {items.length > 1 ? i + 1 : null}
                  </span>
                  <span className="min-w-0 text-pretty">{item.title?.trim() || item.task_id}</span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      {briefing.more > 0 ? (
        <p
          data-chet-briefing-more
          className="mt-2 border-t border-[var(--glass-border-subtle)] pt-2 pl-[1.375rem] text-xs leading-4 tabular-nums text-[var(--color-text-secondary)]"
        >
          {t("chet.personal.more", {
            shown: briefing.items.length,
            total: briefing.items.length + briefing.more,
          })}
        </p>
      ) : null}
    </div>
  );
}
