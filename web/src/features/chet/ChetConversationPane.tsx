import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores";
import { SettingsNotice } from "../../components/modals/settings/SettingsKit";
import { Button } from "../../components/ui/button";
import {
  formatAttachmentsTooLargeError,
  formatFolderAttachmentsError,
} from "../../hooks/useDragDrop";
import { CHET_MAX_ATTACHMENTS, type ChetStartProblem } from "../../services/api/chet";
import type { ChetFileId } from "../../services/api/chetPersonal";
import type { ProcessRecoveryOwner } from "../../services/api/processRecovery";
import type { CodexVoiceSessionController } from "../codexVoice/useCodexVoiceSessionController";
import { useChetDomId, useChetName, useChetScope } from "./chetScope";
import { useVoiceViewedChetResults } from "../codexVoice/useVoiceViewedMessages";
import { isAcpAuthenticationCode } from "../../utils/runtimeConfirmationKeys";
import type { RelayTextSource } from "../../components/modals/RelayMessageModal";
import { ChetRelayDialog } from "./ChetRelayDialog";
import type { ChetReply } from "./chetDraft";
import { ChetComposer } from "./ChetComposer";
import { ChetLifecycleKey } from "./ChetLifecycleKey";
import {
  chetConfirmationGeneration,
  chetDimTipKey,
  chetLifecycleNoteKey,
  chetMasked,
  chetPause,
} from "./chetLifecycle";
import { ChetStoppedMask } from "./ChetStoppedMask";
import type { ChetOpenedSessions } from "./ChetOpenedSessionCard";
import { ChetTimeline } from "./ChetTimelineView";
import { resolveChetAvatarBehavior } from "./chetAvatarBehavior";
import { savedTurnsNotYetLoaded } from "./chetTimeline";
import type { ChetConversation, ChetLifecycleFailure } from "./useChetConversation";
import { chetHermesFailureText, chetHermesProblemText } from "./chetHermesProblemText";
import { hasDragTransferFiles } from "./chetDraftAttachments";
import { isChetNetworkError } from "./chetText";

/** Keep cancellation by the work, even when the Activity pane is out of sight. */
export function ChetConversationPane({
  controller,
  chet,
  isDark,
  visible,
  desktopActivity,
  activityError,
  suppressNetworkReadErrors = false,
  linkedGroupIds = [],
  onReviewRecovery,
  onOpenGroup,
  onOpenGroupMessage,
  onBringToTerminal,
  onOpenPersonalTab,
  runtimeControl,
  runtimeLabel,
  composerPlaceholder,
  disableGroupMentions = false,
  autoFocusKey,
  scrollKey,
  branchHeader,
  sendBlockedReason,
  onBranch,
  opened,
}: {
  controller: CodexVoiceSessionController;
  chet: ChetConversation;
  isDark: boolean;
  visible: boolean;
  /** Narrow screens switch tabs instead. */
  desktopActivity?: "open" | "closed";
  activityError?: string;
  /** True when ChetWorkspace already shows the unified top read-failure banner with Retry. */
  suppressNetworkReadErrors?: boolean;
  /** Validated IDs of Groups currently pinned to this Chet, counted toward the per-message limit. */
  linkedGroupIds?: readonly string[];
  /** Sessions Chet opened from this conversation. */
  opened?: ChetOpenedSessions;
  onReviewRecovery(owners: ProcessRecoveryOwner[]): void;
  /** Opens a local Working Group when a @group chip is clicked. */
  onOpenGroup?: (groupId: string) => void;
  /** Opens a message in its Group; without it, Group messages offer no way there. */
  onOpenGroupMessage?: (groupId: string, eventId: string) => void;
  /** Brings a command from an answer to a Group terminal; absent where none can open. */
  onBringToTerminal?: (command: string, groupId: string | null) => void;
  /** Opens Chet's right-hand Goals & Memory panel on a specific file tab. */
  onOpenPersonalTab?: (tab: ChetFileId) => void;
  /** 输入栏右下角模型与思考强度快切控件（只切模型/思考强度，不切换 Runtime）。 */
  runtimeControl?: ReactNode;
  /** 兼容仅文本展示的简洁引擎名称。 */
  runtimeLabel?: string;
  /** 自定义输入框占位提示语。 */
  composerPlaceholder?: string;
  /** 禁用 @ 工作组提及（工作组独立分身无 CCCC 工具）。 */
  disableGroupMentions?: boolean;
  /** 面板可见且键变化时在桌面端自动聚焦输入框。 */
  autoFocusKey?: string;
  /** 按 (chet, session) 记忆滚动位置的键。 */
  scrollKey?: string;
  /** 分叉会话顶部轻来源提示行。 */
  branchHeader?: ReactNode;
  /** 外部注入的禁止发送提示（例如工作组分身源成员已被移除）。 */
  sendBlockedReason?: string;
  /** 从某条已结束记录分叉出新会话。 */
  onBranch?: (recordId: string) => void;
}) {
  const { t } = useTranslation(["modals", "chat"]);
  const paneRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [forward, setForward] = useState<RelayTextSource | null>(null);
  useEffect(() => {
    if (!visible) setForward(null);
  }, [visible]);
  const chooseReply = (reply: ChetReply | null) => {
    chet.setReply(reply);
    inputRef.current?.focus({ preventScroll: true });
  };
  const dragDepthRef = useRef(0);
  const [dropActive, setDropActive] = useState(false);
  const readOnly = useUIStore((state) => state.webReadOnly);
  useEffect(() => {
    if (!visible || !autoFocusKey || readOnly || sendBlockedReason) return;
    // 触屏设备避免切 Tab 时自动弹起软键盘遮挡阅读区。
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches
    ) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [autoFocusKey, readOnly, sendBlockedReason, visible]);
  const name = useChetName();
  const domId = useChetDomId();
  const fileFormatters = useMemo(
    () => ({
      folders: (folders: File[]) => formatFolderAttachmentsError(folders),
      tooLarge: (tooLarge: File[]) => formatAttachmentsTooLargeError(tooLarge),
      overflow: (skipped: number) =>
        t("modals:chet.composer.maxAttachments", { max: CHET_MAX_ATTACHMENTS, skipped }),
    }),
    [t],
  );
  // Only the first Chet has voice, whose notifications skip what was read here.
  useVoiceViewedChetResults(paneRef, !useChetScope());
  const hasUnknownSend = chet.items.some(
    (item) => item.kind === "request" && item.state === "send_unknown",
  );
  const startNotice = (problem: ChetStartProblem | null | undefined): string => {
    if (!problem) return "";
    if (isAcpAuthenticationCode(problem.code)) return t(`common:daemonErrors.${problem.code}`);
    switch (problem.code) {
      case "claude_workspace_untrusted":
        return t("chet.startUntrusted", { workspace: problem.workspace });
      case "hermes_mcp_entry_conflict":
      case "hermes_profile_unavailable":
      case "hermes_cli_missing":
      case "hermes_setup_required":
      case "hermes_gateway_unavailable":
      case "hermes_start_failed":
        return chetHermesProblemText(t, problem.code);
      case "runtime_retired":
        return t(`common:daemonErrors.${problem.code}`);
      case "start_timeout":
        return t("chet.startTimeout");
      case "start_failed":
        return t("chet.startFailed");
    }
  };
  // Only when the earlier session refuses to resume and nothing holds Chet: no session, no call,
  // no lifecycle change under way. The host checks the token again.
  const freshStartToken =
    chet.status?.fresh_start_token &&
    !chet.status.generation &&
    !chet.status.owner_busy &&
    !chet.lifecycleAction &&
    !controller.call
      ? chet.status.fresh_start_token
      : null;
  const startNewSession = () => {
    if (!freshStartToken || !window.confirm(t("chet.newSessionStartConfirm", { name }))) return;
    void chet.startNewChet(freshStartToken);
  };
  const historyNotice = chet.historyError
    ? isChetNetworkError("", chet.historyError)
      ? suppressNetworkReadErrors
        ? ""
        : t("codexVoiceStatusStaleLabel")
      : t("chet.historyUnavailable", { error: chet.historyError })
    : "";
  const statusNotice = chet.statusError
    ? isChetNetworkError(chet.statusError.code, chet.statusError.message)
      ? suppressNetworkReadErrors
        ? ""
        : t("codexVoiceStatusStaleLabel")
      : statusFailureText(t, chet.statusError)
    : "";
  const notices = Array.from(
    new Set(
      [
        chetConfirmationGeneration(chet.status) ? "" : startNotice(chet.status?.start_problem),
        activityError,
        freshStartToken ? t("chet.resumeRefused") : "",
        chet.status?.history_write_failed ? t("chet.writeFailed") : "",
        historyNotice,
        statusNotice,
        chet.lifecycleError ? lifecycleFailureText(t, chet.lifecycleError) : "",
      ].filter(Boolean),
    ),
  );
  const pause = chetPause(chet.lifecycle);
  const masked = chetMasked(chet);
  const canCompose = !masked && !readOnly && !chet.uploading;
  const isDefaultChet = !useChetScope();
  const emptyMascotBehavior = resolveChetAvatarBehavior({
    voiceActive: isDefaultChet && controller.isEngaged && controller.target.kind === "chet",
    voicePhase: controller.phase,
    microphoneMuted: controller.microphoneMuted,
    playbackBlocked: controller.playbackBlocked,
    sleeping: pause === "stopped",
    working: !pause && (chet.working || controller.analystWorking),
    failed: Boolean(controller.error),
  });
  return (
    <section
      ref={paneRef}
      className={`${visible ? "flex" : "hidden"} relative min-h-0 min-w-0 flex-col`}
      id={domId("codex-voice-conversation-pane")}
      aria-label={t("chet.conversation")}
      onDragEnter={(event) => {
        if (!hasDragTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!canCompose) {
          if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
          dragDepthRef.current = 0;
          setDropActive(false);
          return;
        }
        dragDepthRef.current += 1;
        setDropActive(true);
      }}
      onDragOver={(event) => {
        if (!hasDragTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = canCompose ? "copy" : "none";
        }
      }}
      onDragLeave={(event) => {
        if (!hasDragTransferFiles(event.dataTransfer)) return;
        event.stopPropagation();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDropActive(false);
      }}
      onDrop={(event) => {
        if (!hasDragTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = 0;
        setDropActive(false);
        if (!canCompose) return;
        const dropped = Array.from(event.dataTransfer?.files || []);
        if (dropped.length > 0) void chet.appendFiles(dropped, fileFormatters);
      }}
    >
      {/* Above the scrolling timeline, so a reader at its end still sees them. */}
      {notices.length ? (
        <div
          role="status"
          className="flex-none border-b border-[var(--glass-border-subtle)] px-3 py-2 sm:px-6"
        >
          <div className="chat-reading-width">
            <SettingsNotice
              tone="warning"
              action={
                freshStartToken ? (
                  <Button type="button" variant="outline" size="sm" onClick={startNewSession}>
                    {t("chet.newSessionStart")}
                  </Button>
                ) : undefined
              }
            >
              <div className="space-y-1 break-words">
                {notices.map((notice) => (
                  <p key={notice} className="whitespace-pre-line">
                    {notice}
                  </p>
                ))}
              </div>
            </SettingsNotice>
          </div>
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ChetTimeline
          items={chet.items}
          briefings={chet.personal.data?.briefings}
          lookAroundReports={chet.personal.data?.look_around?.reports}
          opened={opened}
          receipts={chet.personal.data?.receipts}
          receiptBusy={chet.personal.busy}
          onRestoreReceipt={chet.personal.restore}
          onOpenPersonalTab={onOpenPersonalTab}
          liveTurns={savedTurnsNotYetLoaded(chet.items, controller.conversation)}
          liveCallId={controller.call?.generation ?? null}
          liveTurn={chet.status?.live ?? null}
          emptyMascotBehavior={emptyMascotBehavior}
          loaded={chet.loaded}
          hasOlder={chet.hasOlder}
          loadingOlder={chet.loadingOlder}
          onLoadOlder={chet.loadOlder}
          isDark={isDark}
          onOpenGroup={onOpenGroup}
          onOpenGroupMessage={onOpenGroupMessage}
          onBringToTerminal={onBringToTerminal}
          scrollKey={scrollKey}
          branchHeader={branchHeader}
          notices={
            chet.skipped ? (
              <p className="text-xs text-[var(--color-text-muted)]">
                {t("chet.skipped", { count: chet.skipped })}
              </p>
            ) : null
          }
          actions={{
            onReply: canCompose ? chooseReply : undefined,
            onRelay: masked || readOnly ? undefined : setForward,
            onBranch: masked || readOnly ? undefined : onBranch,
            problems: chet.problems,
            storageAvailable: chet.storageAvailable,
            sendAgainDisabled: hasUnknownSend,
            resentIds: chet.resentIds,
            onSendAgain: chet.sendAgain,
            onRetry: chet.retry,
            onPutBack: chet.putBack,
            onDismiss: chet.dismiss,
            onReviewRecovery,
          }}
        />
        {/* Covered: the draft stays, but nothing here can be typed or sent. */}
        <div inert={masked}>
          <ChetComposer
            inputRef={inputRef}
            reply={chet.reply}
            onCancelReply={() => chooseReply(null)}
            isDark={isDark}
            draft={chet.draft}
            groupTokens={chet.groupTokens}
            linkedGroupIds={linkedGroupIds}
            files={chet.files}
            uploading={chet.uploading}
            onCancelUpload={chet.cancelUpload}
            attachmentNotice={chet.attachmentNotice}
            storageAvailable={chet.storageAvailable}
            problem={chet.composerProblem}
            duplicateRisk={chet.duplicateRisk}
            working={!pause && controller.analystWorking && desktopActivity !== "open"}
            onStopWork={() => void controller.cancelInvestigation()}
            runtimeControl={runtimeControl}
            runtimeLabel={runtimeLabel}
            placeholder={composerPlaceholder}
            disableGroupMentions={disableGroupMentions}
            onText={chet.setText}
            onGroupTokens={chet.setGroupTokens}
            onAppendFiles={chet.appendFiles}
            onRemoveFile={chet.removeFile}
            onDismissAttachmentNotice={() => chet.setAttachmentNotice("")}
            onSend={() => void chet.send()}
            onSendWithoutLinkedGroups={() => void chet.send({ allowUnloadedLinkedGroups: true })}
            onRetryLinkedGroups={() => void chet.linkedGroups.refresh()}
            onDismissProblem={chet.clearComposerProblem}
            onReviewRecovery={onReviewRecovery}
            pausedNotice={
              pause && !masked && chetLifecycleNoteKey(chet.lifecycle)
                ? {
                    text: t(chetLifecycleNoteKey(chet.lifecycle)),
                    warning: pause !== "stopped",
                    action:
                      pause === "stopped" ? null : (
                        <ChetLifecycleKey chet={chet} variant="outline" />
                      ),
                  }
                : undefined
            }
            sendBlocked={
              sendBlockedReason
                ? sendBlockedReason
                : pause
                  ? t(chetDimTipKey(pause))
                  : chet.status?.restart_required
                    ? t("chet.restartRequired.composer")
                    : ""
            }
          />
        </div>
        {visible && !readOnly && forward && (
          <ChetRelayDialog key={forward.id} source={forward} onClose={() => setForward(null)} />
        )}
        {dropActive ? (
          <div
            data-chet-drop-overlay
            className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--color-border-focus)] bg-[var(--glass-panel-bg)]/90 text-sm font-medium text-[var(--color-text-primary)] backdrop-blur-sm"
          >
            {t("modals:chet.composer.dropFiles", { name })}
          </div>
        ) : null}
        <ChetStoppedMask chet={chet} shown={masked} />
      </div>
    </section>
  );
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

function statusFailureText(t: Translate, failure: { code: string; message: string }): string {
  return failure.code === "chet_settings_unavailable"
    ? t("chet.lifecycle.settingsUnavailable")
    : t("chet.statusUnavailable", { error: failure.message || failure.code });
}

/** A lifecycle change the next status will not explain; host details stay as the host wrote them. */
function lifecycleFailureText(t: Translate, failure: ChetLifecycleFailure): string {
  if (failure.code === "chet_settings_unavailable") return t("chet.lifecycle.settingsUnavailable");
  if (failure.code === "codex_voice_recovery_pending") return t("chet.errors.recoveryPending");
  if (failure.code === "chet_start_failed") return t("chet.startFailed");
  if (failure.code === "chet_stop_failed") return t("chet.lifecycle.stopUnconfirmed");
  if (failure.action === "start" && failure.code === "chet_generation_changed") {
    return t("chet.newSessionStale");
  }
  if (failure.action === "restart") {
    const hermes = chetHermesFailureText(t, failure.code, failure.details);
    if (hermes) return hermes;
    if (failure.code === "chet_generation_changed") return t("chet.restartGenerationChanged");
    if (failure.code === "codex_voice_call_active") return t("chet.callHoldsChet");
    if (failure.code === "codex_voice_settings_busy") {
      return t("codexVoiceAnalystSettingsWorkActive");
    }
    return t("chet.restartFailed", { error: failure.message || failure.code });
  }
  return t(
    failure.action === "start" ? "chet.lifecycle.startFailed" : "chet.lifecycle.stopFailed",
    { error: failure.message || failure.code },
  );
}
