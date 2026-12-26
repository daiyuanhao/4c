import { Plus, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import type { ChetInitGoalSuggestion } from "../../services/api/chetPersonal";
import { useChetName } from "./chetScope";

const SOUL_PRESET_KEYS = ["direct", "strict", "collaborative"] as const;

/** 目标空态：工作组建议一键添加 + 切回聊天让小助手协助梳理。 */
export function GoalsEmptyStarter({
  suggestions,
  busy,
  onAddSuggestion,
  onAskChet,
}: {
  suggestions: readonly ChetInitGoalSuggestion[];
  busy: boolean;
  onAddSuggestion(goal: ChetInitGoalSuggestion): void;
  onAskChet?: (prompt: string) => void;
}) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  return (
    <div className="mt-4 space-y-3" data-chet-goals-starter>
      {suggestions.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-[var(--color-text-tertiary)]">
            {t("chet.personal.starters.goalsFromGroups")}
          </div>
          <ul className="divide-y divide-[var(--glass-border-subtle)]/70 rounded-lg border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)]/60">
            {suggestions.map((item) => (
              <li
                key={`${item.group_id}:${item.text}`}
                className="flex items-start justify-between gap-2 px-2.5 py-2"
                data-chet-goal-suggestion={item.group_id}
              >
                <div className="min-w-0 flex-1">
                  <p className="break-words text-xs leading-5 text-[var(--color-text-primary)]">
                    {item.text}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-[var(--color-text-tertiary)]">
                    {item.group_title}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAddSuggestion(item)}
                  data-chet-add-suggestion
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-[var(--glass-border-subtle)] px-2 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>{t("chet.personal.add")}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {onAskChet ? (
        <div className="flex items-center">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-lcd-key
            data-chet-goals-ask
            className="h-7 gap-1.5 px-2 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
            onClick={() => onAskChet(t("chet.personal.starters.goalsAskPrompt", { name }))}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{t("chet.personal.starters.goalsAsk", { name })}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 风格空态：极简角色/偏好点选芯片 + 聊 3 句定制入口。 */
export function SoulEmptyStarter({
  disabled,
  onPickPreset,
  onAskChet,
}: {
  disabled: boolean;
  onPickPreset(text: string): void;
  onAskChet?: (prompt: string) => void;
}) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  return (
    <div className="space-y-2" data-chet-soul-starter>
      <div className="flex flex-wrap gap-1.5">
        {SOUL_PRESET_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            disabled={disabled}
            data-chet-soul-preset={key}
            onClick={() =>
              onPickPreset(t(`chet.personal.starters.soulPresets.${key}.text`, { name }))
            }
            className="inline-flex h-7 items-center rounded-full border border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)] px-2.5 text-xs text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
          >
            {t(`chet.personal.starters.soulPresets.${key}.label`)}
          </button>
        ))}
      </div>
      {onAskChet ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-lcd-key
            data-chet-soul-ask
            className="h-7 gap-1.5 px-2 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
            onClick={() => onAskChet(t("chet.personal.starters.soulAskPrompt", { name }))}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{t("chet.personal.starters.soulAsk")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 记忆空态：一键填入当前工作组背景草稿（不露出英文默认模板）。 */
export function MemoryEmptyStarter({
  memoryDraft,
  disabled,
  onFillDraft,
}: {
  memoryDraft: string;
  disabled: boolean;
  onFillDraft(text: string): void;
}) {
  const { t } = useTranslation("modals");
  if (!memoryDraft.trim()) return null;
  return (
    <div className="flex items-center" data-chet-memory-starter>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={disabled}
        data-chet-memory-fill
        className="h-7 gap-1.5 px-2.5 text-xs"
        onClick={() => onFillDraft(memoryDraft)}
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>{t("chet.personal.starters.memoryFill")}</span>
      </Button>
    </div>
  );
}
