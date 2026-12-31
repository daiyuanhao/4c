import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  AlertIcon,
  GroupDeleteIcon,
  EditIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  StopIcon,
} from "../Icons";
import { IconButton } from "../ui/icon-button";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/dialog";
import { ChetHead } from "../../features/chet/ChetHead";
import { VoiceCallMark } from "../../features/codexVoice/voiceCallMark";
import { useVoiceCallLabels } from "../../features/codexVoice/useVoiceCallLabels";
import { useUIStore } from "../../stores/useUIStore";

const ChetCreateDialog = lazy(() =>
  import("../../features/chet/ChetCreateDialog").then((module) => ({
    default: module.ChetCreateDialog,
  })),
);
import { chetDim, chetDimTipKey } from "../../features/chet/chetLifecycle";
import { ChetDeleteDialog } from "../../features/chet/ChetDeleteDialog";
import { useChetAttention } from "../../features/chet/useChetAttention";
import type { CodexVoiceShellState } from "../../features/codexVoice/useCodexVoiceShell";
import {
  DEFAULT_CHET_CONTROL_KEY,
  useChetsStore,
  type ChetRowControls,
  type ChetSummary,
} from "../../stores/useChetsStore";
import { useUnattendedStore } from "../../stores/useUnattendedStore";
import { classNames } from "../../utils/classNames";
import { GroupItemMenuTrigger } from "./GroupItemMenuTrigger";
import {
  groupSidebarButtonClass,
  groupSidebarListClass,
  groupSidebarNameClass,
  groupSidebarRowClass,
} from "./groupSidebarModel";
import { useGroupMenu, type GroupMenuActionItem } from "./useGroupMenu";

const NOTHING: ChetSummary = { working: false, attention: false, unread: false, dim: null };

/**
 * Sidebar Chet section positioned above Working Groups using the same row height,
 * indentation, selection, hover, and menu patterns. Administrators get a "+" button
 * to create Chets; other viewers only see the default Chet row.
 */
export function ChetSidebarSection({
  voice,
  voiceFooter,
  isCollapsed,
  isDark,
  onSelectChet,
}: {
  voice: CodexVoiceShellState;
  voiceFooter?: RefObject<HTMLDivElement | null>;
  isCollapsed: boolean;
  isDark: boolean;
  onSelectChet: (chetId: string | null) => void;
}) {
  const { t } = useTranslation(["layout", "modals", "actors", "common"]);
  const [creating, setCreating] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [newSessionTarget, setNewSessionTarget] = useState<{
    name: string;
    run: () => void;
  } | null>(null);
  const deleting =
    voice.canManageChets && voice.furtherChets.find((entry) => entry.id === deleteId);
  const summaries = useChetsStore((state) => state.summaries);
  const controlsMap = useChetsStore((state) => state.controls);
  const isSmallScreen = useUIStore((state) => state.isSmallScreen);
  const unattended = useUnattendedStore((state) => state.unattended?.enabled === true);
  const refreshUnattended = useUnattendedStore((state) => state.refresh);
  const { state: voiceState, openLabel: voiceOpenLabel } = useVoiceCallLabels(voice.controller);
  const showIdleVoiceEntry =
    !isCollapsed && !isSmallScreen && !voice.controller.isEngaged && voiceState !== "failed";
  const toggleVoicePanel = () =>
    voice.callPanelOpen ? voice.closeCallPanel() : voice.openCallPanel();

  useEffect(() => {
    void refreshUnattended();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshUnattended();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refreshUnattended]);

  const firstAttention = useChetAttention(
    voice.controller,
    Boolean(voice.chet.status?.start_problem || voice.chet.status?.restart_required),
  );
  const firstSummary: ChetSummary = {
    working: voice.chet.working || voice.controller.analystWorking,
    attention: firstAttention,
    unread: voice.chet.unread,
    dim: chetDim(voice.chet.lifecycle),
  };

  const rows: Array<{
    key: string;
    id: string | null;
    name: string;
    summary: ChetSummary;
    unattended: boolean;
    controls?: ChetRowControls;
    active: boolean;
    onDelete?: () => void;
  }> = [
    {
      key: DEFAULT_CHET_CONTROL_KEY,
      id: null,
      name: "Chet",
      summary: firstSummary,
      unattended,
      controls: controlsMap[DEFAULT_CHET_CONTROL_KEY],
      active: voice.chetPanelOpen && !voice.openFurtherId,
    },
    ...voice.furtherChets.map((chet) => ({
      key: chet.id,
      id: chet.id,
      name: chet.name,
      summary: summaries[chet.id] ?? NOTHING,
      unattended: false,
      controls: controlsMap[chet.id],
      active: voice.chetPanelOpen && voice.openFurtherId === chet.id,
      onDelete: voice.canManageChets ? () => setDeleteId(chet.id) : undefined,
    })),
  ];

  return (
    <section
      data-sidebar-chet-section=""
      aria-label={t("layout:chetSection")}
      className={classNames(isCollapsed ? "sidebar-rail-chets" : "mb-3 mt-1")}
    >
      {!isCollapsed ? (
        <div className="mb-1 flex items-center justify-between gap-2 px-2">
          <span className="text-xs font-medium text-[var(--color-text-tertiary)]">
            {t("layout:chetSection")}
          </span>
          {voice.canManageChets ? (
            <IconButton
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 w-6 min-h-6 min-w-6 rounded-md text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] pointer-coarse:h-9 pointer-coarse:w-9"
              onClick={() => setCreating(true)}
              label={t("modals:chet.create.menu")}
              data-sidebar-chet-create
            >
              <PlusIcon size={14} aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}

      <div className={groupSidebarListClass(isCollapsed)}>
        {rows.map((row) => (
          <ChetSidebarItem
            key={row.key}
            chetKey={row.id ?? "default"}
            coatKey={row.id ?? ""}
            name={row.name}
            summary={row.summary}
            unattended={row.unattended}
            controls={row.controls}
            isActive={row.active}
            isCollapsed={isCollapsed}
            voiceEntry={
              row.id === null && showIdleVoiceEntry ? (
                <IdleVoiceEntry
                  footer={voiceFooter}
                  label={voiceOpenLabel}
                  open={voice.callPanelOpen}
                  onToggle={toggleVoicePanel}
                />
              ) : undefined
            }
            onSelect={() => onSelectChet(row.id)}
            onRequestNewSession={(run) => setNewSessionTarget({ name: row.name, run })}
            onDelete={row.onDelete}
          />
        ))}
      </div>

      {newSessionTarget ? (
        <Dialog open onOpenChange={(open) => !open && setNewSessionTarget(null)}>
          <DialogContent className="max-w-md gap-4 p-5" data-chet-new-session-confirm>
            <DialogTitle className="pr-8">
              {t("actors:newSession")} · {newSessionTarget.name}
            </DialogTitle>
            <DialogDescription className="leading-relaxed text-[var(--color-text-secondary)]">
              {t("modals:codexVoiceNewAnalystConfirm")}
            </DialogDescription>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setNewSessionTarget(null)}>
                {t("common:cancel")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const run = newSessionTarget.run;
                  setNewSessionTarget(null);
                  run();
                }}
              >
                {t("actors:newSession")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {deleting ? (
        <ChetDeleteDialog key={deleting.id} chet={deleting} onClose={() => setDeleteId(null)} />
      ) : null}
      {creating ? (
        <Suspense fallback={null}>
          <ChetCreateDialog
            isDark={isDark}
            defaultRuntime={voice.controller.readiness?.analyst_runtime}
            onClose={() => setCreating(false)}
            onCreated={(id) => {
              setCreating(false);
              onSelectChet(id);
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

function ChetSidebarItem({
  chetKey,
  coatKey,
  name,
  summary,
  unattended,
  controls,
  isActive,
  isCollapsed,
  voiceEntry,
  onSelect,
  onRequestNewSession,
  onDelete,
}: {
  chetKey: string;
  coatKey: string;
  name: string;
  summary: ChetSummary;
  unattended: boolean;
  controls?: ChetRowControls;
  isActive: boolean;
  isCollapsed: boolean;
  voiceEntry?: ReactNode;
  onSelect: () => void;
  onRequestNewSession: (run: () => void) => void;
  /** Only a Chet the user added can be deleted. */
  onDelete?: () => void;
}) {
  const { t } = useTranslation(["layout", "modals", "actors"]);

  const actions: GroupMenuActionItem[] = [];
  if (controls) {
    const lifecycle = controls.lifecycle;
    if (lifecycle === "stopped" || lifecycle === "not_started") {
      actions.push({
        label: controls.starting ? t("actors:launching") : t("actors:launch"),
        icon: <PlayIcon size={15} />,
        disabled: controls.busy,
        section: "run",
        onClick: controls.start,
      });
    } else if (lifecycle === "stop_pending") {
      actions.push({
        label: t("modals:chet.lifecycle.retryStop"),
        icon: <StopIcon size={15} />,
        disabled: controls.busy,
        section: "run",
        onClick: controls.stop,
      });
    } else if (lifecycle === "running") {
      if (controls.createSessionTab) {
        const createTab = controls.createSessionTab;
        actions.push({
          label: t("actors:newSession"),
          itemKey: "new-session",
          icon: <PlusIcon size={15} />,
          disabled: controls.busy,
          section: "run",
          onClick: () => {
            onSelect();
            createTab();
          },
        });
      } else if (controls.hasAnalyst && controls.newSession) {
        const runNewSession = controls.newSession;
        const newSessionHint = controls.restartRequired
          ? t("modals:chet.edit.restartRequired")
          : controls.callEngaged
            ? t("modals:chet.callHoldsChet")
            : controls.analystWorking
              ? t("modals:chet.newSessionWorking")
              : undefined;
        actions.push({
          label: controls.startingNewSession
            ? t("modals:chet.startingNewSession")
            : t("actors:newSession"),
          itemKey: "new-session",
          icon: <PlusIcon size={15} />,
          disabled:
            controls.busy ||
            controls.callEngaged ||
            Boolean(controls.analystWorking) ||
            Boolean(controls.restartRequired),
          title: newSessionHint,
          section: "run",
          onClick: () => onRequestNewSession(runNewSession),
        });
      }
      if (controls.hasSession) {
        actions.push({
          label: controls.restarting ? t("modals:chet.restarting") : t("actors:relaunch"),
          icon: <RefreshIcon size={15} />,
          disabled: controls.busy || controls.callEngaged,
          section: "run",
          onClick: controls.restart,
        });
      }
      actions.push({
        label: t("actors:quit"),
        icon: <StopIcon size={15} />,
        disabled: controls.busy,
        section: "run",
        onClick: controls.stop,
      });
    }
    actions.push({
      label: t("modals:chet.edit.menu"),
      icon: <EditIcon size={15} />,
      section: "edit",
      onClick: controls.edit,
    });
  }
  if (onDelete) {
    actions.push({
      label: t("common:delete"),
      icon: <GroupDeleteIcon size={15} />,
      tone: "danger",
      section: "danger",
      onClick: onDelete,
    });
  }

  const menuAriaLabel = `${t("layout:chetActions")} · ${name}`;
  const menu = useGroupMenu(menuAriaLabel, isCollapsed ? [] : actions);

  const workingLabel = summary.working ? t("modals:chet.state.working") : "";
  // 处理中状态由左侧 ChetHead 眨眼与张望动效直接传达，不再在名字下方撑出一行文字；
  // 告警、停止/暂停与托管态保留简洁副行文字。
  const sublinePrimary = summary.attention
    ? t("layout:codexVoiceAttention")
    : summary.dim === "stopped" || summary.dim === "paused"
      ? t(chetDimTipKey(summary.dim))
      : "";
  const unattendedLabel = unattended ? t("modals:chet.unattendedOn") : "";
  const dimTip = summary.dim ? t(chetDimTipKey(summary.dim)) : "";
  const sublineParts = [sublinePrimary, unattendedLabel].filter(Boolean);
  const subline = sublineParts.join(" · ");
  const unreadLabel = summary.unread ? t("modals:chet.unread") : "";
  const rowTitle = [
    name,
    summary.attention ? t("layout:codexVoiceAttention") : workingLabel || dimTip,
    unattendedLabel,
    unreadLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  if (isCollapsed) {
    const isDefault = chetKey === "default";
    const initial = Array.from(name.trim())[0]?.toUpperCase() || "C";
    return (
      <button
        type="button"
        data-sidebar-chet-row="collapsed"
        data-sidebar-chet-id={chetKey}
        aria-current={isActive ? "page" : undefined}
        title={rowTitle}
        aria-label={rowTitle}
        onClick={onSelect}
        className={classNames(
          "sidebar-rail-chet",
          summary.attention && "ring-1 ring-amber-500/50 dark:ring-amber-400/50",
        )}
      >
        {summary.attention ? (
          <AlertIcon size={18} className="text-amber-600 dark:text-amber-400" />
        ) : isDefault ? (
          <ChetHead
            size={24}
            chetId={coatKey}
            state={summary.dim === "stopped" ? "sleep" : summary.working ? "work" : "idle"}
            working={summary.working}
            className={summary.dim ? "opacity-[0.45] grayscale" : undefined}
          />
        ) : (
          <span
            data-sidebar-chet-initial=""
            className={classNames(
              "text-sm font-semibold",
              isActive
                ? "text-[rgb(35,36,37)] dark:text-white"
                : "text-[var(--color-text-secondary)]",
              summary.dim && "opacity-[0.45]",
            )}
          >
            {initial}
          </span>
        )}
        {summary.unread ? (
          <span
            aria-hidden="true"
            data-chet-unread
            data-status-dot="neutral"
            className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full bg-[var(--color-accent-primary)] ring-2 ring-[var(--color-sidebar-bg)]"
          />
        ) : null}
        {!isDefault && summary.working && !summary.attention ? (
          <span
            aria-hidden="true"
            data-chet-working=""
            className="absolute bottom-1 right-1 h-2 w-2 rounded-full bg-emerald-500 animate-pulse ring-2 ring-[var(--color-sidebar-bg)] dark:bg-emerald-400"
          />
        ) : null}
        {unattended ? (
          <span
            aria-hidden="true"
            data-chet-unattended
            className="absolute bottom-1 right-1 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-[var(--color-sidebar-bg)] dark:bg-emerald-400"
          />
        ) : null}
      </button>
    );
  }

  return (
    <div className="group/item relative">
      <div
        data-sidebar-chet-row=""
        data-sidebar-chet-id={chetKey}
        data-chet-row={name}
        className={classNames(
          groupSidebarRowClass,
          isActive ? "glass-group-item-active" : "glass-group-item",
          summary.dim === "stopped" && !isActive && "opacity-90",
        )}
        onContextMenu={menu.onContextMenu}
      >
        <button
          type="button"
          aria-current={isActive ? "page" : undefined}
          title={rowTitle}
          className={classNames(groupSidebarButtonClass, "gap-2")}
          onClick={onSelect}
          onKeyDown={menu.onKeyDown}
        >
          <span
            className="relative flex h-6 w-6 shrink-0 items-center justify-center"
            data-chet-mark
          >
            {summary.attention ? (
              <AlertIcon size={16} className="text-amber-600 dark:text-amber-400" />
            ) : (
              <ChetHead
                size={24}
                chetId={coatKey}
                state={summary.dim === "stopped" ? "sleep" : summary.working ? "work" : "idle"}
                working={summary.working}
                className={summary.dim ? "opacity-[0.45] grayscale" : undefined}
              />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col items-start justify-center">
            <span
              data-sidebar-chet-name=""
              className={classNames(
                groupSidebarNameClass,
                isActive
                  ? "text-[rgb(35,36,37)] dark:text-white"
                  : "text-[var(--color-text-secondary)] group-hover/item:text-[var(--color-text-primary)]",
              )}
            >
              {name}
            </span>
            {subline ? (
              <span
                data-chet-status-line=""
                className={classNames(
                  "block max-w-full truncate text-[11px] leading-[1.25]",
                  summary.attention
                    ? "text-amber-700 dark:text-amber-300"
                    : "text-[var(--color-text-tertiary)]",
                )}
              >
                {subline}
              </span>
            ) : null}
            {!summary.attention && workingLabel ? (
              <span className="sr-only">{workingLabel}</span>
            ) : null}
          </span>
          {summary.unread ? (
            <span
              data-chet-unread
              data-status-dot="neutral"
              className="ml-2 h-2 w-2 shrink-0 rounded-full bg-[var(--color-accent-primary)]"
            >
              <span className="sr-only">{unreadLabel}</span>
            </span>
          ) : null}
        </button>
        <div className="flex shrink-0 items-center justify-end gap-0.5">
          {voiceEntry}
          <div className="flex w-8 shrink-0 justify-end pointer-coarse:w-[44px]">
            {menu.available ? (
              <GroupItemMenuTrigger
                touchTarget
                isActive={isActive}
                label={menuAriaLabel}
                open={menu.open}
                onToggle={menu.toggle}
              />
            ) : null}
          </div>
        </div>
      </div>
      {menu.menu}
    </div>
  );
}

function IdleVoiceEntry({
  footer,
  label,
  open,
  onToggle,
}: {
  footer?: RefObject<HTMLDivElement | null>;
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const target = footer?.current;
    const anchor = slot.current;
    if (!anchor || !target || typeof IntersectionObserver !== "function") return;
    // Observe a fixed-size slot, not the moving button. Keep one focusable
    // entry and avoid resizing the list when it crosses the scroll edge.
    const visibleThreshold = 0.95;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        restoreFocus.current = document.activeElement === trigger.current;
        setDock(entry.intersectionRatio < visibleThreshold ? target : null);
      },
      { threshold: visibleThreshold },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [footer]);
  useLayoutEffect(() => {
    if (restoreFocus.current) trigger.current?.focus({ preventScroll: true });
  }, [dock]);
  const button = (
    <button
      ref={trigger}
      type="button"
      data-sidebar-chet-voice=""
      data-voice-entry=""
      aria-label={label}
      aria-expanded={open}
      title={label}
      onClick={onToggle}
      className={classNames(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--color-text-tertiary)] outline-none transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent-primary)]",
        open && "bg-[var(--glass-tab-bg)] text-[var(--color-text-primary)]",
      )}
    >
      <VoiceCallMark state="idle" size={16} />
    </button>
  );
  return (
    <span ref={slot} className="flex h-7 w-7 shrink-0">
      {dock ? createPortal(button, dock) : button}
    </span>
  );
}
