import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "../../components/ActorAvatar";
import {
  ComposerModelQuickSwitch,
  type ComposerQuickSaveResult,
} from "../../components/modals/ComposerModelQuickSwitch";
import { isModelRuntime } from "../../components/modals/runtimeModelCommand";
import {
  defaultCommandForRuntime,
  formatRuntimeCommand,
} from "../../components/modals/runtimeProfileControlsModel";
import type { Actor } from "../../types";
import { groupCloneSessionScope, type FurtherChet } from "../../services/api/chets";
import {
  fetchGroupCloneDetail,
  isGroupCloneWorking,
  type GroupCloneContextMessage,
  type GroupCloneSummary,
} from "../../services/api/groupClones";
import type { ProcessRecoveryOwner } from "../../services/api/processRecovery";
import { isAutoRecoveringAnalystDisconnect } from "../codexVoice/codexVoiceAttention";
import { CodexVoiceAnalystPane } from "../codexVoice/CodexVoiceConsolePanes";
import { codexVoiceSettingsErrorText } from "../codexVoice/codexVoiceControllerText";
import { CodexVoiceSplitLayout } from "../codexVoice/CodexVoiceSplitLayout";
import { useCodexVoiceSessionController } from "../codexVoice/useCodexVoiceSessionController";
import type { TerminalInterrupt } from "../voice/NativeSessionTerminal";
import { ChetConversationPane } from "../chet/ChetConversationPane";
import { chetConfirmationGeneration } from "../chet/chetLifecycle";
import {
  ChetAssistantAvatarContext,
  ChetScopeContext,
  ChetSessionContext,
  type ChetAssistantAvatarSpec,
} from "../chet/chetScope";
import { chetSessionCommand, chetSessionModelChoice } from "../chet/chetSessionModel";
import { isChetNetworkError } from "../chet/chetText";
import { useChetConversation } from "../chet/useChetConversation";
import type { ChetSessionModelChoice } from "../../services/api/chetSessions";
import type { GroupCloneActionResult } from "./useGroupClones";
import { formatMessageTimestamp } from "../../utils/time";

export interface GroupClonePaneProps {
  groupId: string;
  clone: GroupCloneSummary;
  sourceActor: Actor | null;
  isActive: boolean;
  isDark: boolean;
  readOnly?: boolean;
  onJumpToSourceMessage: (eventId: string) => void;
  onSetCloneModel: (
    cloneId: string,
    model: ChetSessionModelChoice | null,
    discardCurrentWork?: boolean,
  ) => Promise<GroupCloneActionResult>;
  onReviewRecovery: (owners: ProcessRecoveryOwner[]) => void;
  onStatusSync?: () => void;
}

/**
 * 工作组独立分身 1v1 对话面板：
 * 复用 ChetConversationPane + useChetConversation + useCodexVoiceSessionController 管线，
 * 顶部附可折叠的分叉来源上下文快照，绝不写入 Group 主聊天流。
 */
export function GroupClonePane({
  groupId,
  clone,
  sourceActor,
  isActive,
  isDark,
  readOnly = false,
  onJumpToSourceMessage,
  onSetCloneModel,
  onReviewRecovery,
  onStatusSync,
}: GroupClonePaneProps) {
  const { t } = useTranslation(["chat", "modals"]);
  const sessionScope = useMemo(
    () => groupCloneSessionScope(groupId, clone.id),
    [clone.id, groupId],
  );
  // 注入一个仅供展示名称使用的 scope 对象，使对话流助手名称直接显示源成员名。
  const displayScope = useMemo<FurtherChet>(
    () => ({
      id: `clone:${groupId}:${clone.id}`,
      name: clone.source.actor_title,
      folder: "",
      runtime: clone.runtime,
      created_at: clone.created_at ?? "",
    }),
    [clone.created_at, clone.id, clone.runtime, clone.source.actor_title, groupId],
  );
  const assistantAvatar = useMemo<ChetAssistantAvatarSpec>(
    () => ({
      avatarUrl: clone.source.avatar_url,
      avatarBadge: clone.source.avatar_badge,
      chetId: sourceActor?.chet?.id ?? null,
      runtime: clone.runtime || clone.source.runtime,
      title: clone.source.actor_title,
      isDark,
      emptyHint: t("chat:groupClones.emptyHint"),
    }),
    [
      clone.runtime,
      clone.source.actor_title,
      clone.source.avatar_badge,
      clone.source.avatar_url,
      clone.source.runtime,
      isDark,
      sourceActor?.chet?.id,
      t,
    ],
  );

  const [contextItems, setContextItems] = useState<GroupCloneContextMessage[]>([]);
  const [contextExpanded, setContextExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setContextItems([]);
    setContextExpanded(false);
    void fetchGroupCloneDetail(groupId, clone.id).then((response) => {
      if (cancelled || !response.ok) return;
      setContextItems(response.result.context);
    });
    return () => {
      cancelled = true;
    };
  }, [clone.id, groupId]);

  const [interrupt, setInterrupt] = useState<TerminalInterrupt | null>(null);
  const controller = useCodexVoiceSessionController(isActive, undefined, sessionScope);
  const chet = useChetConversation({
    sessionId: sessionScope,
    enabled: isActive,
    open: isActive,
    onRegistered: () => {
      void controller.refresh(false);
      onStatusSync?.();
    },
  });

  // 同步当前分身的运行 generation 到分身专属 controller，保证审批与取消即时可用。
  const syncInFlightRef = useRef(false);
  const reportedGeneration = chet.status?.generation ?? null;
  const analystGeneration = controller.analyst?.generation ?? null;
  const refreshController = controller.refresh;
  useEffect(() => {
    if (!isActive || !chet.status || syncInFlightRef.current) return;
    if (reportedGeneration === analystGeneration) return;
    if (reportedGeneration === null && chet.status.owner_busy) return;
    syncInFlightRef.current = true;
    void Promise.resolve(refreshController(false)).finally(() => {
      syncInFlightRef.current = false;
    });
  }, [
    analystGeneration,
    chet.appliedStatusSeq,
    chet.status,
    isActive,
    refreshController,
    reportedGeneration,
  ]);

  const analyst = controller.analyst;
  const autoRecoveringDisconnect = isAutoRecoveringAnalystDisconnect(analyst);
  const analystPhase = analyst
    ? t(
        `modals:codexVoiceAnalystPhase.${autoRecoveringDisconnect ? "disconnected" : analyst.phase}`,
      )
    : "";
  const confirmation = chetConfirmationGeneration(chet.status);
  const attentionCount = analyst?.permissions?.length || 0;
  const showActivityPane = Boolean(confirmation) || attentionCount > 0;
  const terminalVisible =
    isActive && showActivityPane && Boolean(analyst?.structured || analyst?.tui_ready);
  const analystErrorText =
    analyst?.phase === "needs_attention" && !autoRecoveringDisconnect
      ? analyst.last_error || controller.analystWarning
      : "";
  const hasNetworkReadError = Boolean(
    (controller.refreshError && !controller.owned) ||
    (chet.historyError && isChetNetworkError("", chet.historyError)) ||
    (chet.statusError && isChetNetworkError(chet.statusError.code, chet.statusError.message)),
  );
  const activeInterrupt =
    !confirmation &&
    terminalVisible &&
    interrupt &&
    interrupt.generation === chet.status?.generation &&
    !chet.status.restart_required
      ? interrupt.sendInterrupt
      : undefined;

  const baseCommand = useMemo(() => {
    const formatted = formatRuntimeCommand(sourceActor?.command);
    if (formatted) return formatted;
    return defaultCommandForRuntime(clone.runtime, sourceActor?.runtime_mode);
  }, [clone.runtime, sourceActor?.command, sourceActor?.runtime_mode]);

  const composerCommand = isModelRuntime(clone.runtime)
    ? chetSessionCommand(clone.runtime, baseCommand, clone.model)
    : baseCommand;

  const handleSaveModelCommand = async (
    nextCommand: string,
    options?: { allowDiscardBusy?: boolean },
  ): Promise<ComposerQuickSaveResult> => {
    if (!isModelRuntime(clone.runtime)) return { ok: false };
    const discard = Boolean(options?.allowDiscardBusy);
    const choice = chetSessionModelChoice(clone.runtime, baseCommand, nextCommand);
    const result = await onSetCloneModel(clone.id, choice, discard);
    if (result.ok) return { ok: true };
    if (result.code === "codex_voice_settings_busy" && !discard) {
      return { ok: false, needsBusyConfirm: true };
    }
    return { ok: false, error: codexVoiceSettingsErrorText(t, result.code, result.message) };
  };

  const runtimeControl =
    !readOnly && clone.source.available && isModelRuntime(clone.runtime) ? (
      <ComposerModelQuickSwitch
        key={`${groupId}:${clone.id}:${clone.runtime}`}
        runtime={clone.runtime}
        runtimeMode={sourceActor?.runtime_mode}
        command={composerCommand}
        effectiveModel={chet.status?.effective_model ?? clone.status.effective_model ?? null}
        effectiveEffort={chet.status?.effective_effort ?? clone.status.effective_effort ?? null}
        subjectLabel={clone.source.actor_title}
        canSwitch={!readOnly && clone.source.available}
        running={isGroupCloneWorking(clone) || chet.working}
        pillAttribute="data-chet-runtime-pill"
        onSaveCommand={handleSaveModelCommand}
      />
    ) : null;

  const branchHeader = (
    <div
      data-group-clone-context-banner=""
      className="border-b border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)]/55 px-3 py-2 sm:px-6"
    >
      <div className="chat-reading-width space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-2 text-[var(--color-text-secondary)]">
            <ActorAvatar
              avatarUrl={clone.source.avatar_url ?? undefined}
              avatarBadge={clone.source.avatar_badge ?? undefined}
              chetId={sourceActor?.chet?.id}
              runtime={clone.runtime || clone.source.runtime}
              title={clone.source.actor_title}
              isDark={isDark}
              sizeClassName="h-4 w-4"
            />
            <GitBranch
              size={12}
              aria-hidden="true"
              className="shrink-0 text-[var(--color-text-tertiary)]"
            />
            <span className="truncate font-medium text-[var(--color-text-primary)]">
              {t("chat:groupClones.fromMember", { name: clone.source.actor_title })}
            </span>
            <span className="hidden text-[var(--color-text-tertiary)] sm:inline">
              · {t("chat:groupClones.privateHint")}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {contextItems.length > 0 ? (
              <button
                type="button"
                data-group-clone-context-toggle=""
                aria-expanded={contextExpanded}
                onClick={() => setContextExpanded((prev) => !prev)}
                className="inline-flex h-6 !min-h-0 !min-w-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)]"
              >
                {contextExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>{t("chat:groupClones.contextCount", { count: contextItems.length })}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-group-clone-jump-source=""
              onClick={() => onJumpToSourceMessage(clone.source.event_id)}
              className="inline-flex h-6 !min-h-0 !min-w-0 items-center rounded-md px-1.5 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg-hover)] hover:text-[var(--color-text-primary)]"
            >
              {t("chat:groupClones.viewSourceMessage")}
            </button>
          </div>
        </div>

        {!clone.source.available ? (
          <div
            role="status"
            data-group-clone-source-gone=""
            className="rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300"
          >
            {t("chat:groupClones.sourceRemovedNotice", { name: clone.source.actor_title })}
          </div>
        ) : null}

        {contextExpanded && contextItems.length > 0 ? (
          <div
            data-group-clone-context-list=""
            className="max-h-52 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)] p-2.5 text-xs"
          >
            {contextItems.map((entry) => (
              <div
                key={entry.event_id}
                className="space-y-0.5 border-b border-[var(--glass-border-subtle)]/60 pb-1.5 last:border-b-0 last:pb-0"
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-[var(--color-text-primary)]">
                    {entry.by === "user" ? t("modals:chet.you") : entry.by_title}
                  </span>
                  {entry.ts ? (
                    <span className="tabular-nums text-[var(--color-text-tertiary)]">
                      {formatMessageTimestamp(entry.ts)}
                    </span>
                  ) : null}
                </div>
                <p className="whitespace-pre-wrap break-words text-[var(--color-text-secondary)]">
                  {entry.text}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <ChetScopeContext.Provider value={displayScope}>
      <ChetAssistantAvatarContext.Provider value={assistantAvatar}>
        <ChetSessionContext.Provider value={sessionScope}>
          <div
            data-group-clone-pane={clone.id}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-chat-bg)]"
          >
            <CodexVoiceSplitLayout
              enabled={showActivityPane}
              active={isActive}
              conversation={
                <ChetConversationPane
                  controller={controller}
                  chet={chet}
                  isDark={isDark}
                  visible={isActive}
                  suppressNetworkReadErrors={hasNetworkReadError}
                  desktopActivity={showActivityPane ? "open" : "closed"}
                  activityError={!showActivityPane ? analystErrorText : undefined}
                  linkedGroupIds={[]}
                  runtimeControl={runtimeControl}
                  composerPlaceholder={t("chat:groupClones.composerPlaceholder", {
                    name: clone.source.actor_title,
                  })}
                  disableGroupMentions
                  autoFocusKey={clone.id}
                  scrollKey={`group-clone:${groupId}:${clone.id}`}
                  branchHeader={branchHeader}
                  sendBlockedReason={
                    !clone.source.available
                      ? t("chat:groupClones.sourceRemovedNotice", {
                          name: clone.source.actor_title,
                        })
                      : undefined
                  }
                  onReviewRecovery={onReviewRecovery}
                />
              }
              analyst={
                <CodexVoiceAnalystPane
                  controller={controller}
                  analystPhase={analystPhase}
                  visible={showActivityPane}
                  terminalVisible={terminalVisible}
                  onInterruptChange={setInterrupt}
                  interrupt={activeInterrupt}
                  isDark={isDark}
                  notReady={false}
                  chet={chet}
                  onEdit={() => undefined}
                />
              }
            />
          </div>
        </ChetSessionContext.Provider>
      </ChetAssistantAvatarContext.Provider>
    </ChetScopeContext.Provider>
  );
}
