import { useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../../types";
import { useActorDisplayNameMap } from "../../hooks/useActorDisplayName";
import { classNames } from "../../utils/classNames";
import { resolveActorAttentionIssue, type ActorAttentionIssue } from "./actorAttentionIssue";

const MAX_VISIBLE_BANNERS = 2;

/**
 * 聊天页输入框上方的克制单行成员异常/需处理提示条：
 * - 零异常时返回 null，不占任何高度；
 * - 有成员亮黄圈或报错时，直接展示具体原因并提供直达入口，支持单条临时收起。
 */
export function ActorAttentionBanner({
  actors,
  onOpenActor,
}: {
  actors: Actor[];
  onOpenActor: (actorId: string) => void;
}) {
  const { t } = useTranslation(["chat", "actors", "common"]);
  const names = useActorDisplayNameMap(actors);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = useState(false);

  const issues = useMemo(() => {
    const list: ActorAttentionIssue[] = [];
    for (const actor of actors) {
      const issue = resolveActorAttentionIssue(actor, t);
      if (issue && !dismissed.has(issue.fingerprint)) {
        list.push(issue);
      }
    }
    return list;
  }, [actors, dismissed, t]);

  if (issues.length === 0) return null;

  const visibleIssues = expanded ? issues : issues.slice(0, MAX_VISIBLE_BANNERS);
  const hiddenCount = issues.length - visibleIssues.length;

  return (
    <div
      className="flex-shrink-0 px-2 pb-1.5 sm:px-4"
      data-actor-attention-banner
      role="status"
      aria-live="polite"
    >
      <div className="chat-reading-width flex flex-col gap-1">
        {visibleIssues.map((issue) => {
          const isError = issue.tone === "error";
          const label = names.get(issue.actorId) || issue.actorLabel;
          return (
            <div
              key={issue.fingerprint}
              data-actor-attention-item={issue.actorId}
              data-actor-attention-tone={issue.tone}
              className={classNames(
                "flex min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-xs leading-4",
                isError
                  ? "bg-rose-500/[0.09] text-rose-700 dark:bg-rose-400/[0.11] dark:text-rose-200"
                  : "bg-amber-500/[0.09] text-amber-800 dark:bg-amber-400/[0.11] dark:text-amber-200",
              )}
              title={`${label} · ${issue.detail}`}
            >
              {isError ? (
                <AlertCircle size={14} aria-hidden="true" className="shrink-0 opacity-90" />
              ) : (
                <AlertTriangle size={14} aria-hidden="true" className="shrink-0 opacity-90" />
              )}
              <span className="shrink-0 font-semibold">{label}</span>
              <span className="min-w-0 flex-1 truncate opacity-90">{issue.summary}</span>
              <button
                type="button"
                data-actor-attention-open={issue.actorId}
                onClick={() => onOpenActor(issue.actorId)}
                className={classNames(
                  "shrink-0 !min-h-6 !min-w-0 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                  isError
                    ? "bg-rose-500/15 hover:bg-rose-500/25 dark:bg-rose-400/20 dark:hover:bg-rose-400/30"
                    : "bg-amber-500/15 hover:bg-amber-500/25 dark:bg-amber-400/20 dark:hover:bg-amber-400/30",
                )}
              >
                {t("chat:open", { defaultValue: "Open" })}
              </button>
              <button
                type="button"
                data-actor-attention-dismiss={issue.actorId}
                aria-label={t("common:dismiss", { defaultValue: "Dismiss" })}
                title={t("common:dismiss", { defaultValue: "Dismiss" })}
                onClick={() =>
                  setDismissed((prev) => {
                    const next = new Set(prev);
                    next.add(issue.fingerprint);
                    return next;
                  })
                }
                className="inline-flex h-5 w-5 !min-h-5 !min-w-5 shrink-0 items-center justify-center rounded opacity-65 transition-opacity hover:opacity-100"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        {hiddenCount > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="self-start px-1 text-[11px] text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]"
          >
            +{hiddenCount}
          </button>
        ) : null}
      </div>
    </div>
  );
}
