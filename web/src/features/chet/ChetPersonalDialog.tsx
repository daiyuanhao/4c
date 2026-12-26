import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SidePanelHeader } from "../../components/layout/SidePanelHeader";
import { SettingsNotice } from "../../components/modals/settings/SettingsKit";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SmoothDisclosure } from "../../components/ui/SmoothDisclosure";
import { Textarea } from "../../components/ui/textarea";
import { UnderlineTabs } from "../../components/ui/underline-tabs";
import {
  fetchChetChangeText,
  fetchChetInitSuggestions,
  type ChetFile,
  type ChetFileChange,
  type ChetFileId,
  type ChetInitGoalSuggestion,
  type ChetInitSuggestions,
} from "../../services/api/chetPersonal";
import { useUIStore } from "../../stores";
import { classNames } from "../../utils/classNames";
import { formatFullTime, formatMessageTimestamp } from "../../utils/time";
import { addGoal, parseGoals, setGoalDone, type ChetGoal } from "./chetGoals";
import { GoalsEmptyStarter, MemoryEmptyStarter, SoulEmptyStarter } from "./ChetPersonalStarters";
import { useChetName, useChetScope } from "./chetScope";
import type { ChetPersonalState, ChetSaveError } from "./useChetPersonal";

export type ChetPersonalTab = ChetFileId | "changes";

const TABS: readonly ChetPersonalTab[] = ["goals", "soul", "memory", "changes"];
const KNOWN_ERRORS = new Set([
  "chet_file_secret",
  "chet_file_too_long",
  "chet_file_linked",
  "chet_change_not_found",
]);

/** An unsaved text and the revision it started from. */
type Draft = { text: string; base: string };
export type ChetDrafts = Partial<Record<ChetFileId, Draft>>;

/** Legacy fallback when connected to an older daemon that omits `file.is_default`. */
const LEGACY_UNTOUCHED_SOUL =
  /^# .+\n\nDescribe .+ here: what it is for, how it talks, and what it must never do\.\s*$/;

function isDefaultTemplateFile(file: ChetFile): boolean {
  if (typeof file.is_default === "boolean") return file.is_default;
  return file.file === "soul" && LEGACY_UNTOUCHED_SOUL.test(file.text);
}

function useErrorText() {
  const { t } = useTranslation("modals");
  return (error: ChetSaveError) =>
    !error
      ? ""
      : error === "chet_file_changed"
        ? t("chet.personal.conflict")
        : KNOWN_ERRORS.has(error)
          ? t(`chet.personal.errors.${error}`)
          : t("chet.personal.saveFailed");
}

/**
 * Chet 右侧边栏面板：展示并编辑 GOALS.md / SOUL.md / MEMORY.md 与变更记录，
 * 与自动化侧边栏（ChetTimersPanel）共享同一套右侧面板框架。
 */
export function ChetPersonalSidePanel({
  id,
  personal,
  tab,
  onTab,
  drafts,
  onDrafts,
  onAskChet,
  onClose,
}: {
  id: string;
  personal: ChetPersonalState;
  tab: ChetPersonalTab;
  onTab(tab: ChetPersonalTab): void;
  /** Kept by the page, so leaving this panel does not lose typed text. */
  drafts: ChetDrafts;
  onDrafts(update: (current: ChetDrafts) => ChetDrafts): void;
  /** Sends a starter prompt into Chet's chat (e.g. help organize goals or customize style). */
  onAskChet?: (prompt: string) => void;
  /** Absent where a mobile tab closes it. */
  onClose?: () => void;
}) {
  const { t } = useTranslation(["modals", "common"]);
  const name = useChetName();
  const chetId = useChetScope()?.id;
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [editingGoals, setEditingGoals] = useState(false);
  const [suggestions, setSuggestions] = useState<ChetInitSuggestions | null>(null);
  const files = personal.data?.files ?? [];
  const needsInitSuggestions =
    !readOnly &&
    Boolean(personal.data) &&
    (files.some(isDefaultTemplateFile) || (personal.data?.goals.length ?? 0) === 0);

  useEffect(() => {
    if (!needsInitSuggestions) return undefined;
    let alive = true;
    void fetchChetInitSuggestions(chetId).then((response) => {
      if (!alive) return;
      if (response.ok) setSuggestions(response.result);
    });
    return () => {
      alive = false;
    };
  }, [chetId, needsInitSuggestions]);

  const unsaved = (id: ChetPersonalTab) =>
    files.some((item) => {
      if (item.file !== id) return false;
      const shown = isDefaultTemplateFile(item) ? "" : item.text;
      return drafts[item.file] !== undefined && drafts[item.file]!.text !== shown;
    });
  const file = files.find((item) => item.file === tab);
  const setDraft = (fileId: ChetFileId, draft: Draft | undefined) =>
    onDrafts((current) => ({ ...current, [fileId]: draft }));
  const panelTitle = t("chet.personal.title", { name });

  return (
    <section
      id={id}
      aria-label={panelTitle}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-bg-secondary)]"
      data-chet-personal-panel
    >
      {onClose ? (
        <SidePanelHeader title={panelTitle} onClose={onClose} closeLabel={t("common:close")} />
      ) : null}
      <UnderlineTabs
        className="flex-none px-2"
        ariaLabel={panelTitle}
        idBase="chet-personal"
        tabs={TABS.map((tabId) => ({
          id: tabId,
          label: unsaved(tabId) ? (
            <span className="inline-flex items-center gap-1.5" data-chet-unsaved={tabId}>
              {t(`chet.personal.tabs.${tabId}`)}
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              <span className="sr-only">{t("chet.personal.unsaved")}</span>
            </span>
          ) : (
            t(`chet.personal.tabs.${tabId}`)
          ),
        }))}
        activeId={tab}
        onChange={(next) => onTab(next as ChetPersonalTab)}
      />
      {!personal.data ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-[var(--color-text-muted)]">
          {personal.failed ? (
            <>
              <span>{t("chet.personal.loadFailed")}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-lcd-key
                onClick={() => void personal.refresh()}
              >
                {t("common:retry")}
              </Button>
            </>
          ) : (
            <span>{t("common:loading")}</span>
          )}
        </div>
      ) : (
        <div
          key={tab}
          role="tabpanel"
          id={`chet-personal-panel-${tab}`}
          aria-labelledby={`chet-personal-tab-${tab}`}
          className="flex min-h-0 flex-1 flex-col"
          data-chet-personal={tab}
        >
          {tab === "changes" ? (
            <Changes personal={personal} />
          ) : !file ? null : tab === "goals" && !editingGoals && !drafts.goals ? (
            <Goals
              personal={personal}
              file={file}
              suggestions={suggestions?.goals ?? []}
              onSuggestionAdded={(addedText) =>
                setSuggestions((current) =>
                  current
                    ? { ...current, goals: current.goals.filter((g) => g.text !== addedText) }
                    : current,
                )
              }
              onAskChet={onAskChet}
              onEditText={() => setEditingGoals(true)}
            />
          ) : (
            <FileEditor
              personal={personal}
              file={file}
              draft={drafts[file.file]}
              memoryDraft={suggestions?.memory_draft ?? ""}
              onDraft={(draft) => setDraft(file.file, draft)}
              onAskChet={onAskChet}
              onBack={
                tab === "goals"
                  ? () => {
                      setDraft("goals", undefined);
                      setEditingGoals(false);
                    }
                  : undefined
              }
            />
          )}
        </div>
      )}
    </section>
  );
}

const BODY = "min-h-0 flex-1 overflow-y-auto px-3.5 py-3";
const FOOTER =
  "flex min-h-12 flex-none flex-wrap items-center gap-2 border-t border-[var(--glass-border-subtle)] px-3.5 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom,0px))]";

function Problem({ text, action }: { text: string; action?: ReactNode }) {
  if (!text) return null;
  return (
    <SettingsNotice tone="warning" role="alert" action={action} className="w-full flex-none">
      {text}
    </SettingsNotice>
  );
}

function Goals({
  personal,
  file,
  suggestions,
  onSuggestionAdded,
  onAskChet,
  onEditText,
}: {
  personal: ChetPersonalState;
  file: ChetFile;
  suggestions: readonly ChetInitGoalSuggestion[];
  onSuggestionAdded(text: string): void;
  onAskChet?: (prompt: string) => void;
  onEditText(): void;
}) {
  const { t } = useTranslation("modals");
  const errorText = useErrorText();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const name = useChetName();
  const [next, setNext] = useState("");
  const [error, setError] = useState<ChetSaveError>("");
  /** The goal being checked off, shown as the user left it until that is saved. */
  const [pending, setPending] = useState<ChetGoal | null>(null);
  const isDefault = isDefaultTemplateFile(file);
  const goals = isDefault ? [] : parseGoals(file.text);
  const held = personal.busy || readOnly;

  const toggle = async (goal: ChetGoal) => {
    setPending(goal);
    setError(await personal.editFile("goals", (text) => setGoalDone(text, goal, !goal.done)));
    setPending(null);
  };
  const writeNewGoal = async (goalText: string): Promise<ChetSaveError> => {
    // 默认模板态直接用干净列表替换英文模板，避免把新目标拼在模板文字后面。
    if (isDefault) {
      return personal.saveFile("goals", `# Goals\n\n- [ ] ${goalText}\n`, file.revision);
    }
    return personal.editFile("goals", (text) => addGoal(text, goalText));
  };
  const add = async () => {
    const goal = next.trim();
    if (!goal || held) return;
    const failure = await writeNewGoal(goal);
    setError(failure);
    if (!failure) setNext("");
  };
  const addFromSuggestion = async (suggestion: ChetInitGoalSuggestion) => {
    const goal = suggestion.text.trim();
    if (!goal || held) return;
    const failure = await writeNewGoal(goal);
    setError(failure);
    if (!failure) onSuggestionAdded(suggestion.text);
  };

  return (
    <>
      <div className={BODY}>
        <Problem text={file.has_secret ? t("chet.personal.hasSecret") : errorText(error)} />
        {goals.length ? null : (
          <p className="mb-3 text-xs leading-5 text-[var(--color-text-tertiary)]">
            {t("chet.personal.goalsHint", { name })}
          </p>
        )}
        <ul className="space-y-1">
          {goals.map((goal) => {
            const done =
              pending?.line === goal.line && pending.text === goal.text ? !goal.done : goal.done;
            return (
              <li key={`${goal.line}:${goal.text}`}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={done}
                  aria-label={t(goal.done ? "chet.personal.goalReopen" : "chet.personal.goalDone", {
                    goal: goal.text,
                  })}
                  disabled={held}
                  onClick={() => void toggle(goal)}
                  className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--glass-tab-bg)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)] pointer-coarse:min-h-11"
                  data-chet-goal={done ? "done" : "open"}
                >
                  <span
                    aria-hidden="true"
                    className={classNames(
                      "mt-1 flex h-4 w-4 flex-none items-center justify-center rounded border transition-colors",
                      done
                        ? "border-[var(--color-text-muted)] bg-[var(--color-text-muted)] text-[var(--color-bg-primary)]"
                        : "border-[var(--color-text-secondary)]",
                    )}
                  >
                    {done ? <Check size={11} strokeWidth={3} /> : null}
                  </span>
                  <span className="min-w-0 flex-1 break-words">
                    <span
                      className={classNames(
                        "block text-sm leading-6 transition-colors",
                        done
                          ? "text-[var(--color-text-muted)] line-through"
                          : "text-[var(--color-text-primary)]",
                      )}
                    >
                      {goal.text}
                    </span>
                    {done
                      ? null
                      : goal.notes.map((note, index) => (
                          <span
                            key={`${index}:${note}`}
                            className="block text-xs leading-5 text-[var(--color-text-secondary)]"
                          >
                            {note}
                          </span>
                        ))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {readOnly ? null : (
          <form
            className={classNames("flex gap-2", goals.length > 0 && "mt-3")}
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <Input
              value={next}
              maxLength={200}
              onChange={(event) => setNext(event.target.value)}
              placeholder={t("chet.personal.addGoal")}
              aria-label={t("chet.personal.addGoal")}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="secondary" disabled={!next.trim() || held}>
              {t("chet.personal.add")}
            </Button>
          </form>
        )}
        {!readOnly && goals.length === 0 ? (
          <GoalsEmptyStarter
            suggestions={suggestions}
            busy={held}
            onAddSuggestion={(suggestion) => void addFromSuggestion(suggestion)}
            onAskChet={onAskChet}
          />
        ) : null}
      </div>
      {readOnly ? null : (
        <div className={FOOTER}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-lcd-key
            className="ml-auto"
            onClick={onEditText}
          >
            {t("chet.personal.editText")}
          </Button>
        </div>
      )}
    </>
  );
}

function FileEditor({
  personal,
  file,
  draft,
  memoryDraft,
  onDraft,
  onAskChet,
  onBack,
}: {
  personal: ChetPersonalState;
  file: ChetFile;
  draft: Draft | undefined;
  memoryDraft: string;
  onDraft(draft: Draft | undefined): void;
  onAskChet?: (prompt: string) => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation("modals");
  const errorText = useErrorText();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [error, setError] = useState<ChetSaveError>("");
  const [saving, setSaving] = useState(false);
  const name = useChetName();
  const isDefault = isDefaultTemplateFile(file);
  const initialText = isDefault ? "" : file.text;
  const text = draft?.text ?? initialText;
  const changed = draft !== undefined && draft.text !== initialText;
  // Chet can write here while the user types; the typed text stays until they choose.
  const outdated = changed && draft.base !== file.revision;
  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    const failure = await personal.saveFile(file.file, draft.text, draft.base);
    setSaving(false);
    if (!failure) onDraft(undefined);
    else if (failure === "chet_file_changed") void personal.refresh();
    setError(failure === "chet_file_changed" ? "" : failure);
  };
  const applyStarterText = (starterText: string) => {
    setError("");
    onDraft({ text: starterText, base: draft?.base ?? file.revision });
  };
  const placeholder =
    file.file === "soul"
      ? t("chet.personal.soulHint", { name })
      : file.file === "memory"
        ? t("chet.personal.memoryHint", { name })
        : undefined;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-3.5 py-3">
        {outdated ? (
          <Problem
            text={t("chet.personal.conflict")}
            action={
              <Button type="button" variant="outline" size="sm" onClick={() => onDraft(undefined)}>
                {t("chet.personal.loadLatest")}
              </Button>
            }
          />
        ) : (
          <Problem
            text={errorText(error) || (file.has_secret ? t("chet.personal.hasSecret") : "")}
          />
        )}
        {!readOnly && isDefault && !text.trim() && file.file === "soul" ? (
          <SoulEmptyStarter
            disabled={saving || personal.busy}
            onPickPreset={applyStarterText}
            onAskChet={onAskChet}
          />
        ) : null}
        {!readOnly && isDefault && !text.trim() && file.file === "memory" ? (
          <MemoryEmptyStarter
            memoryDraft={memoryDraft}
            disabled={saving || personal.busy}
            onFillDraft={applyStarterText}
          />
        ) : null}
        <Textarea
          value={text}
          readOnly={readOnly}
          spellCheck={false}
          placeholder={placeholder}
          aria-label={t(`chet.personal.tabs.${file.file}`)}
          onChange={(event) => {
            setError("");
            onDraft({ text: event.target.value, base: draft?.base ?? file.revision });
          }}
          className="min-h-0 flex-1 resize-none leading-6 max-sm:text-base"
          data-chet-file={file.file}
        />
      </div>
      <div className={`${FOOTER} justify-end`}>
        {onBack ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-lcd-key
            className="mr-auto"
            onClick={() => {
              if (!changed || window.confirm(t("chet.personal.discard"))) onBack();
            }}
          >
            {t("chet.personal.showList")}
          </Button>
        ) : null}
        {readOnly ? null : (
          <Button
            type="button"
            disabled={!changed || outdated || saving}
            onClick={() => void save()}
          >
            {t(saving ? "chet.personal.saving" : "chet.personal.save")}
          </Button>
        )}
      </div>
    </>
  );
}

function Changes({ personal }: { personal: ChetPersonalState }) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  const [openId, setOpenId] = useState<string | null>(null);
  const changes = personal.data?.changes ?? [];
  if (!changes.length) {
    return (
      <div className="px-4 py-14 text-center">
        <p className="text-sm font-medium text-[var(--color-text-secondary)]">
          {t("chet.personal.noChanges")}
        </p>
        <p className="mx-auto mt-1.5 max-w-[16rem] text-xs leading-5 text-[var(--color-text-muted)]">
          {t("chet.personal.noChangesHint", { name })}
        </p>
      </div>
    );
  }
  return (
    <ul className={`${BODY} divide-y divide-[var(--glass-border-subtle)] !py-1`}>
      {changes.map((change) => (
        <ChangeRow
          key={change.id}
          personal={personal}
          change={change}
          open={openId === change.id}
          onToggle={() => setOpenId((current) => (current === change.id ? null : change.id))}
          onRestored={() => setOpenId(null)}
        />
      ))}
    </ul>
  );
}

/** A changed line without its list marks; a goal checked off keeps a tick. */
function excerptText(line: string) {
  return line.replace(/^[-*] (?:\[([ xX])\] ?)?/, (_, mark?: string) =>
    /x/i.test(mark ?? "") ? "✓ " : "",
  );
}

function ChangeRow({
  personal,
  change,
  open,
  onToggle,
  onRestored,
}: {
  personal: ChetPersonalState;
  change: ChetFileChange;
  open: boolean;
  onToggle(): void;
  onRestored(): void;
}) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  const chet = useChetScope()?.id;
  const errorText = useErrorText();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<ChetSaveError>("");
  const refused = change.origin === "refused";
  const withheld = change.withheld;
  const summaryText = withheld
    ? t(`chet.personal.withheld.${withheld}`)
    : excerptText(change.excerpt) || t("chet.personal.empty");
  const toggle = async () => {
    onToggle();
    if (withheld || open || text !== null) return;
    const response = await fetchChetChangeText(change.id, chet);
    if (response.ok) setText(response.result.text);
    setError(response.ok ? "" : response.error.code);
  };
  const restore = async () => {
    const failure = await personal.restore(change.id);
    setError(failure);
    if (!failure) onRestored();
  };
  return (
    <li data-chet-change={change.origin} data-chet-change-withheld={withheld || undefined}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => void toggle()}
        className="flex w-full items-center gap-3 rounded-md py-3 text-left focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
      >
        <span className="min-w-0 flex-1">
          <span
            className={classNames(
              "block truncate text-sm",
              withheld ? "text-[var(--color-text-secondary)]" : "text-[var(--color-text-primary)]",
            )}
          >
            {summaryText}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-x-2 text-xs text-[var(--color-text-muted)]">
            <span
              className={classNames("truncate", refused && "text-amber-700 dark:text-amber-300")}
            >
              {t(`chet.personal.tabs.${change.file}`)} ·{" "}
              {t(`chet.personal.origin.${change.origin}`, { name })}
            </span>
            <time
              dateTime={change.at}
              title={formatFullTime(change.at)}
              className="flex-none tabular-nums"
            >
              {formatMessageTimestamp(change.at)}
            </time>
          </span>
        </span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={classNames(
            "flex-none text-[var(--color-text-muted)] transition-transform duration-[160ms] motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      <SmoothDisclosure open={open}>
        <div className="space-y-3 pb-4">
          {refused ? (
            <p className="text-xs text-[var(--color-text-secondary)]">
              {t("chet.personal.refusedNote")}
            </p>
          ) : null}
          {withheld ? null : (
            <>
              <Problem text={errorText(error)} />
              {text === null ? null : (
                <div
                  role="region"
                  aria-label={t("chet.personal.restoreText")}
                  tabIndex={0}
                  className="max-h-52 overflow-y-auto rounded-md bg-[var(--glass-tab-bg)] px-3 py-2 text-xs leading-5 break-words whitespace-pre-wrap text-[var(--color-text-secondary)]"
                >
                  {text.trim() || t("chet.personal.empty")}
                </div>
              )}
              {readOnly ? null : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={text === null || personal.busy}
                  onClick={() => void restore()}
                >
                  {t(refused ? "chet.personal.accept" : "chet.personal.restore")}
                </Button>
              )}
            </>
          )}
        </div>
      </SmoothDisclosure>
    </li>
  );
}
