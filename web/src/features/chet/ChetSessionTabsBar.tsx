import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CornerDownRight, Cpu, PencilLine, SlidersHorizontal, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "../../components/ActorAvatar";
import { MoreIcon, PlusIcon } from "../../components/Icons";
import { useGroupMenu, type GroupMenuActionItem } from "../../components/layout/useGroupMenu";
import { ScrollFade } from "../../components/ScrollFade";
import {
  isChetSessionWorking,
  MAIN_CHET_SESSION_ID,
  type ChetSessionSummary,
} from "../../services/api/chetSessions";
import { classNames } from "../../utils/classNames";
import { structuredVoiceRuntimeLabel } from "../voice/voiceRuntimeOptions";

export interface ChetSessionTabsBarProps {
  chetName: string;
  /** 所属 Chet 的默认生效 Runtime，用于菜单头提示「跟随 {{chetName}}（{{runtime}}）」。 */
  chetDefaultRuntime?: string;
  isDark?: boolean;
  openSessions: readonly ChetSessionSummary[];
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
  /** 主分身 ⋮ 菜单「编辑 {{name}} 设置」回调。 */
  onEditMainSettings?: () => void;
  /** 非主分身 ⋮ 菜单「切换 Runtime」回调。 */
  onChangeSessionRuntime?: (session: ChetSessionSummary) => void;
}

function ChetSessionTabItem({
  session,
  chetName,
  chetDefaultRuntime,
  isDark,
  isActive,
  working,
  unread,
  openedBy,
  readOnly,
  busy,
  onSelect,
  onRename,
  onArchive,
  onEditMainSettings,
  onChangeRuntime,
}: {
  session: ChetSessionSummary;
  chetName: string;
  chetDefaultRuntime?: string;
  isDark: boolean;
  isActive: boolean;
  working: boolean;
  unread: boolean;
  openedBy: string;
  readOnly: boolean;
  busy: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onArchive: () => void;
  onEditMainSettings?: () => void;
  onChangeRuntime?: () => void;
}) {
  const { t } = useTranslation(["chat", "actors", "common"]);
  const isMain = session.id === MAIN_CHET_SESSION_ID;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const commitGuardRef = useRef(false);
  const composingRef = useRef(false);

  const label = (() => {
    const trimmed = session.title.trim();
    if (trimmed) return trimmed;
    if (isMain) return chetName;
    return t("chat:chetSessions.untitled");
  })();

  const hasCustomRuntime = !isMain && Boolean(session.runtime);
  const effectiveRuntime = session.effective_runtime ?? null;
  const runtimeMissing = hasCustomRuntime && effectiveRuntime === null;
  const effectiveRuntimeLabel = effectiveRuntime
    ? structuredVoiceRuntimeLabel(effectiveRuntime, "chet")
    : "";
  const defaultRuntimeLabel = chetDefaultRuntime
    ? structuredVoiceRuntimeLabel(chetDefaultRuntime, "chet")
    : "";

  const startRename = useCallback(() => {
    if (readOnly) return;
    commitGuardRef.current = false;
    composingRef.current = false;
    setDraft(session.title);
    setEditing(true);
  }, [readOnly, session.title]);

  const cancelRename = useCallback(() => {
    commitGuardRef.current = true;
    setEditing(false);
    setDraft("");
  }, []);

  const commitRename = useCallback(() => {
    if (commitGuardRef.current) return;
    commitGuardRef.current = true;
    const trimmed = draft.trim();
    setEditing(false);
    if (trimmed !== session.title.trim()) {
      onRename(trimmed);
    }
  }, [draft, onRename, session.title]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const menuActions = useMemo<GroupMenuActionItem[]>(() => {
    if (readOnly) return [];
    const actions: GroupMenuActionItem[] = [
      {
        label: t("common:rename"),
        icon: <PencilLine size={14} strokeWidth={1.65} />,
        disabled: busy,
        section: "edit",
        itemKey: "rename-session",
        // 等待菜单收起并归还焦点后再聚焦内联输入框，避免 focus-restore 提前触发 blur。
        onClick: () => {
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(() => startRename());
          } else {
            startRename();
          }
        },
      },
    ];
    if (isMain && onEditMainSettings) {
      actions.push({
        label: t("chat:chetSessions.editChetSettings", { name: chetName }),
        icon: <SlidersHorizontal size={14} strokeWidth={1.65} />,
        disabled: busy,
        section: "edit",
        itemKey: "edit-chet-settings",
        onClick: onEditMainSettings,
      });
    }
    if (!isMain && onChangeRuntime) {
      actions.push({
        label: t("chat:chetSessions.switchRuntime"),
        icon: <Cpu size={14} strokeWidth={1.65} />,
        disabled: busy,
        section: "edit",
        itemKey: "switch-runtime",
        onClick: onChangeRuntime,
      });
    }
    if (!isMain) {
      actions.push({
        label: t("chat:chetSessions.closeClone"),
        icon: <X size={14} strokeWidth={1.8} />,
        disabled: busy,
        tone: "danger",
        section: "danger",
        itemKey: "close-session",
        onClick: onArchive,
      });
    }
    return actions;
  }, [
    busy,
    chetName,
    isMain,
    onArchive,
    onChangeRuntime,
    onEditMainSettings,
    readOnly,
    startRename,
    t,
  ]);

  const menuSubtitle = runtimeMissing
    ? t("chat:chetSessions.profileMissing")
    : hasCustomRuntime && effectiveRuntimeLabel
      ? effectiveRuntimeLabel
      : defaultRuntimeLabel
        ? t("chat:chetSessions.followsChetWithRuntime", {
            name: chetName,
            runtime: defaultRuntimeLabel,
          })
        : t("chat:chetSessions.followsChet", { name: chetName });

  const menuHeader = (
    <div className="flex items-center gap-2">
      {hasCustomRuntime && effectiveRuntime ? (
        <ActorAvatar
          runtime={effectiveRuntime}
          title={effectiveRuntimeLabel}
          isDark={isDark}
          sizeClassName="h-6 w-6"
          textClassName="text-[10px]"
        />
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold leading-tight text-[var(--color-text-primary)]">
          {label}
        </div>
        <div
          className={classNames(
            "mt-0.5 truncate text-[11px] leading-tight",
            runtimeMissing
              ? "text-amber-600 dark:text-amber-300"
              : "text-[var(--color-text-tertiary)]",
          )}
        >
          {menuSubtitle}
        </div>
      </div>
    </div>
  );

  const menuLabel = `${label} · ${t("chat:chetSessions.actions")}`;
  const menu = useGroupMenu(menuLabel, menuActions, {
    header: menuHeader,
    panelClassName: "w-[224px]",
  });

  const showMenuBtn = menu.available && !editing;
  const menuVisible = isActive || menu.open;

  return (
    <>
      <div
        data-chet-session-tab={session.id}
        data-chet-session-active={isActive ? "true" : undefined}
        onContextMenu={!editing && menu.available ? menu.onContextMenu : undefined}
        className={classNames(
          "group/tab relative inline-flex h-full shrink-0 items-center rounded-t-md transition-colors",
          isActive
            ? "text-[var(--color-text-primary)]"
            : "text-[var(--color-text-secondary)] hover:bg-[var(--glass-tab-bg)]/60 hover:text-[var(--color-text-primary)]",
        )}
      >
        {editing ? (
          <input
            ref={inputRef}
            type="text"
            value={draft}
            maxLength={60}
            aria-label={t("chat:chetSessions.rename")}
            data-chet-session-rename-input={session.id}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (composingRef.current || event.nativeEvent.isComposing) return;
                event.preventDefault();
                commitRename();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancelRename();
              }
            }}
            className="mx-1.5 h-6 w-28 rounded border border-[var(--color-border-secondary)] bg-[var(--color-bg-primary)] px-1.5 text-xs font-medium text-[var(--color-text-primary)] outline-none"
          />
        ) : (
          <button
            type="button"
            role="tab"
            aria-selected={isActive}
            title={
              [label, hasCustomRuntime ? menuSubtitle : "", openedBy].filter(Boolean).join(" · ") ||
              label
            }
            onClick={onSelect}
            onDoubleClick={startRename}
            onKeyDown={menu.available ? menu.onKeyDown : undefined}
            className={classNames(
              // 压制全局 pointer:coarse 44px 最小宽高，避免撑破顶栏/窄屏条；保持完整行高热区。
              "inline-flex h-full !min-h-0 !min-w-0 max-w-[9.5rem] items-center gap-1.5 pl-2 pr-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-text-secondary)] sm:max-w-[11rem]",
              showMenuBtn && (isActive ? "pr-0.5" : "pointer-fine:pr-0.5"),
            )}
          >
            {working ? (
              <span
                aria-hidden="true"
                data-chet-session-working={session.id}
                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500 dark:bg-emerald-400"
              />
            ) : null}
            {hasCustomRuntime && effectiveRuntime ? (
              <ActorAvatar
                runtime={effectiveRuntime}
                title={effectiveRuntimeLabel}
                isDark={isDark}
                sizeClassName="h-3.5 w-3.5"
                textClassName="text-[8px]"
                className="shrink-0"
              />
            ) : runtimeMissing ? (
              <span
                aria-hidden="true"
                data-chet-session-runtime-missing="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400"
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

        {showMenuBtn ? (
          <button
            type="button"
            tabIndex={menuVisible ? 0 : -1}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            aria-label={menuLabel}
            title={t("chat:chetSessions.actions")}
            data-chet-session-menu={session.id}
            data-menu-visible={menuVisible ? "true" : "false"}
            onClick={(event) => {
              event.stopPropagation();
              menu.toggle(event.currentTarget);
            }}
            className={classNames(
              "relative inline-flex h-5 w-4 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded transition-opacity after:absolute after:-inset-y-1.5 after:-inset-x-1 after:content-[''] hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:opacity-100",
              isMain ? "mr-1" : "mr-0.5",
              menu.open
                ? "bg-[var(--glass-tab-bg-hover)] text-[var(--color-text-primary)] opacity-100"
                : isActive
                  ? "text-[var(--color-text-tertiary)] opacity-60 hover:opacity-100"
                  : "text-[var(--color-text-tertiary)] opacity-0 pointer-coarse:hidden group-hover/tab:opacity-60 group-hover/tab:hover:opacity-100",
            )}
          >
            <MoreIcon size={12} aria-hidden="true" />
          </button>
        ) : null}

        {!isMain && !readOnly && !editing ? (
          <button
            type="button"
            data-chet-session-close={session.id}
            aria-label={t("chat:chetSessions.closeTab", { title: label })}
            title={t("chat:chetSessions.closeTab", { title: label })}
            onClick={(event) => {
              event.stopPropagation();
              onArchive();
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
      {menu.menu}
    </>
  );
}

/**
 * Chet 顶部多 Session Tab 栏：沿用工作组 GroupTopTabsBar 的无边框下划线风格，
 * 支持多会话并发工作绿点、未读微点、独立 Runtime 标识、⋮ 菜单（重命名/切换 Runtime/关闭）、
 * 一键新建、双击行内重命名与关闭归档。
 */
export function ChetSessionTabsBar({
  chetName,
  chetDefaultRuntime,
  isDark = false,
  openSessions,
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
  onEditMainSettings,
  onChangeSessionRuntime,
}: ChetSessionTabsBarProps) {
  const { t } = useTranslation(["chat", "actors", "common"]);
  const tabListRef = useRef<HTMLDivElement | null>(null);

  // 切换 Tab 时确保当前激活项滚动进可视区（窄屏横向滚动尤为关键）
  useEffect(() => {
    const activeEl = tabListRef.current?.querySelector<HTMLElement>(
      `[data-chet-session-tab="${CSS.escape(activeSessionId)}"]`,
    );
    activeEl?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [activeSessionId]);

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
        fadeWidth={28}
      >
        {openSessions.map((session) => {
          const isMain = session.id === MAIN_CHET_SESSION_ID;
          const isActive = session.id === activeSessionId;
          const working = isMain
            ? mainWorking || isChetSessionWorking(session)
            : isChetSessionWorking(session);
          const unread = !isActive && unreadSessionIds.has(session.id);
          const openedBy = openedByChetIds?.has(session.id)
            ? t("chat:chetSessions.openedBy", { name: chetName })
            : "";

          return (
            <ChetSessionTabItem
              key={session.id}
              session={session}
              chetName={chetName}
              chetDefaultRuntime={chetDefaultRuntime}
              isDark={isDark}
              isActive={isActive}
              working={working}
              unread={unread}
              openedBy={openedBy}
              readOnly={readOnly}
              busy={busy}
              onSelect={() => onSelectSession(session.id)}
              onRename={(title) => onRenameSession(session.id, title)}
              onArchive={() => onArchiveSession(session.id)}
              onEditMainSettings={onEditMainSettings}
              onChangeRuntime={
                onChangeSessionRuntime ? () => onChangeSessionRuntime(session) : undefined
              }
            />
          );
        })}
      </ScrollFade>

      {!readOnly ? (
        <div className="flex h-full shrink-0 items-center">
          <button
            type="button"
            disabled={busy}
            onClick={onCreateSession}
            data-chet-session-add=""
            aria-label={t("chat:chetSessions.newTab")}
            title={t("chat:chetSessions.newTab")}
            className="inline-flex h-7 w-7 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
          >
            <PlusIcon size={14} strokeWidth={2} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
