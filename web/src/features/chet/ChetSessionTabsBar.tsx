import { useEffect, useRef, useState } from "react";
import { CornerDownRight, History, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PlusIcon } from "../../components/Icons";
import { ScrollFade } from "../../components/ScrollFade";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import {
  isChetSessionWorking,
  MAIN_CHET_SESSION_ID,
  type ChetSessionSummary,
} from "../../services/api/chetSessions";
import { classNames } from "../../utils/classNames";

export interface ChetSessionTabsBarProps {
  chetName: string;
  openSessions: readonly ChetSessionSummary[];
  archivedSessions: readonly ChetSessionSummary[];
  activeSessionId: string;
  unreadSessionIds: ReadonlySet<string>;
  /** Chet 自己开的会话。 */
  openedByChetIds?: ReadonlySet<string>;
  mainWorking?: boolean;
  readOnly?: boolean;
  busy?: boolean;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onRenameSession: (sessionId: string, title: string) => void;
  onArchiveSession: (sessionId: string) => void;
  onRestoreSession: (sessionId: string) => void;
}

/**
 * Chet 顶部多 Session Tab 栏：沿用工作组 GroupTopTabsBar 的无边框下划线风格，
 * 支持多会话并发工作绿点、未读微点、一键新建、双击行内重命名、归档关闭与误关找回。
 */
export function ChetSessionTabsBar({
  chetName,
  openSessions,
  archivedSessions,
  activeSessionId,
  unreadSessionIds,
  openedByChetIds,
  mainWorking = false,
  readOnly = false,
  busy = false,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onArchiveSession,
  onRestoreSession,
}: ChetSessionTabsBarProps) {
  const { t } = useTranslation(["chat", "actors", "common"]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingId]);

  // 切换 Tab 时确保当前激活项滚动进可视区（窄屏横向滚动尤为关键）
  useEffect(() => {
    const activeEl = tabListRef.current?.querySelector<HTMLElement>(
      `[data-chet-session-tab="${CSS.escape(activeSessionId)}"]`,
    );
    activeEl?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [activeSessionId]);

  const startRename = (session: ChetSessionSummary) => {
    if (readOnly) return;
    setEditingId(session.id);
    setEditingDraft(session.title);
  };

  const commitRename = (session: ChetSessionSummary) => {
    const trimmed = editingDraft.trim();
    setEditingId(null);
    if (trimmed !== session.title.trim()) {
      onRenameSession(session.id, trimmed);
    }
  };

  const sessionDisplayName = (session: ChetSessionSummary) => {
    const trimmed = session.title.trim();
    if (trimmed) return trimmed;
    if (session.id === MAIN_CHET_SESSION_ID) return chetName;
    return t("chat:chetSessions.untitled");
  };

  return (
    <div
      ref={tabListRef}
      role="tablist"
      aria-label={t("chat:chetSessions.tabListLabel", { name: chetName })}
      data-chet-session-tabs=""
      className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
    >
      <ScrollFade
        className="h-full min-w-0 max-w-full shrink"
        innerClassName="flex h-full items-center gap-0.5 scrollbar-hide"
        fadeWidth={12}
      >
        {openSessions.map((session) => {
          const isMain = session.id === MAIN_CHET_SESSION_ID;
          const isActive = session.id === activeSessionId;
          const working = isMain
            ? mainWorking || isChetSessionWorking(session)
            : isChetSessionWorking(session);
          const unread = !isActive && unreadSessionIds.has(session.id);
          const label = sessionDisplayName(session);
          const isEditing = editingId === session.id;
          const openedBy = openedByChetIds?.has(session.id)
            ? t("chat:chetSessions.openedBy", { name: chetName })
            : "";

          return (
            <div
              key={session.id}
              data-chet-session-tab={session.id}
              data-chet-session-active={isActive ? "true" : undefined}
              className={classNames(
                "group/tab relative inline-flex h-full shrink-0 items-center rounded-t-md transition-colors",
                isActive
                  ? "text-[var(--color-text-primary)]"
                  : "text-[var(--color-text-secondary)] hover:bg-[var(--glass-tab-bg)]/60 hover:text-[var(--color-text-primary)]",
              )}
            >
              {isEditing ? (
                <input
                  ref={editInputRef}
                  type="text"
                  value={editingDraft}
                  maxLength={60}
                  aria-label={t("chat:chetSessions.rename")}
                  data-chet-session-rename-input={session.id}
                  onChange={(event) => setEditingDraft(event.target.value)}
                  onBlur={() => commitRename(session)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename(session);
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  className="mx-1.5 h-6 w-28 rounded border border-[var(--color-border-secondary)] bg-[var(--color-bg-primary)] px-1.5 text-xs font-medium text-[var(--color-text-primary)] outline-none"
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={openedBy ? `${label} · ${openedBy}` : label}
                  onClick={() => onSelectSession(session.id)}
                  onDoubleClick={() => startRename(session)}
                  className={classNames(
                    // 压制全局 pointer:coarse 44px 最小宽高，避免撑破顶栏/窄屏条；保持完整行高热区。
                    "inline-flex h-full !min-h-0 !min-w-0 max-w-[9.5rem] items-center gap-1.5 px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-text-secondary)] sm:max-w-[11rem]",
                    !isMain && !readOnly && (isActive ? "pr-1" : "pointer-fine:pr-1"),
                  )}
                >
                  {working ? (
                    <span
                      aria-hidden="true"
                      data-chet-session-working={session.id}
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500 dark:bg-emerald-400"
                    />
                  ) : null}
                  {openedBy ? (
                    <CornerDownRight
                      size={12}
                      strokeWidth={2}
                      role="img"
                      aria-label={openedBy}
                      data-chet-session-opened={session.id}
                      className="shrink-0 text-[var(--color-text-tertiary)]"
                    />
                  ) : null}
                  <span className="truncate leading-none">{label}</span>
                  {unread ? (
                    <span
                      aria-hidden="true"
                      data-chet-session-unread={session.id}
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent-primary)]"
                    />
                  ) : null}
                </button>
              )}

              {!isMain && !readOnly && !isEditing ? (
                <button
                  type="button"
                  data-chet-session-close={session.id}
                  aria-label={t("chat:chetSessions.closeTab", { title: label })}
                  title={t("chat:chetSessions.closeTab", { title: label })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onArchiveSession(session.id);
                  }}
                  className={classNames(
                    // 触屏下禁用全局 44px 强撑并改用伪元素扩热区；非激活 Tab 在触屏下隐藏关闭键免占空气宽度。
                    "relative mr-1 inline-flex h-5 w-5 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded text-[var(--color-text-tertiary)] transition-opacity after:absolute after:-inset-1.5 after:content-[''] hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:opacity-100",
                    isActive
                      ? "opacity-75 hover:opacity-100"
                      : "opacity-0 pointer-coarse:hidden group-hover/tab:opacity-75 group-hover/tab:hover:opacity-100",
                  )}
                >
                  <X size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              ) : null}

              {isActive ? (
                <span
                  aria-hidden="true"
                  data-tab-underline=""
                  className="pointer-events-none absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-[var(--color-text-primary)]"
                />
              ) : null}
            </div>
          );
        })}
      </ScrollFade>

      <div className="flex h-full shrink-0 items-center gap-0.5">
        {!readOnly ? (
          <button
            type="button"
            disabled={busy}
            onClick={onCreateSession}
            data-chet-session-add=""
            aria-label={t("chat:chetSessions.newTab")}
            title={t("chat:chetSessions.newTab")}
            className="relative inline-flex h-7 w-7 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors after:absolute after:-inset-1 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
          >
            <PlusIcon size={14} strokeWidth={1.65} aria-hidden="true" />
          </button>
        ) : null}

        {archivedSessions.length > 0 && !readOnly ? (
          <Popover open={archivedOpen} onOpenChange={setArchivedOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-chet-session-archived=""
                aria-label={t("chat:chetSessions.archived")}
                title={t("chat:chetSessions.archived")}
                className={classNames(
                  "relative inline-flex h-7 w-7 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-md border-0 shadow-none transition-colors after:absolute after:-inset-1 after:content-['']",
                  archivedOpen
                    ? "bg-[var(--glass-tab-bg-active)] text-[var(--color-text-primary)]"
                    : "bg-transparent text-[var(--color-text-tertiary)] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]",
                )}
              >
                <History size={14} strokeWidth={1.6} aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" side="bottom" className="w-60 p-1.5" data-lcd-menu>
              <div className="px-2 py-1 text-[11px] font-medium text-[var(--color-text-tertiary)]">
                {t("chat:chetSessions.archived")}
              </div>
              <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                {archivedSessions.map((session) => {
                  const title = session.title.trim() || t("chat:chetSessions.untitled");
                  return (
                    <button
                      key={session.id}
                      type="button"
                      data-chet-session-restore={session.id}
                      onClick={() => {
                        setArchivedOpen(false);
                        onRestoreSession(session.id);
                      }}
                      className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
                    >
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span className="shrink-0 text-[11px] text-[var(--color-text-tertiary)]">
                        {t("chat:chetSessions.restore")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </div>
  );
}
