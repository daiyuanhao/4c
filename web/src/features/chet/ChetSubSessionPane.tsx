import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isAutoRecoveringAnalystDisconnect } from "../codexVoice/codexVoiceAttention";
import { CodexVoiceAnalystPane } from "../codexVoice/CodexVoiceConsolePanes";
import { CodexVoiceSplitLayout } from "../codexVoice/CodexVoiceSplitLayout";
import { useCodexVoiceSessionController } from "../codexVoice/useCodexVoiceSessionController";
import type { TerminalInterrupt } from "../voice/NativeSessionTerminal";
import type { ProcessRecoveryOwner } from "../../services/api/processRecovery";
import type { ChetFileId } from "../../services/api/chetPersonal";
import { ChetConversationPane } from "./ChetConversationPane";
import { chetConfirmationGeneration } from "./chetLifecycle";
import { ChetSessionContext, useChetScope } from "./chetScope";
import { isChetNetworkError } from "./chetText";
import { useChetConversation } from "./useChetConversation";

export interface ChetSubSessionPaneProps {
  sessionId: string;
  isActive: boolean;
  isDark: boolean;
  splitLayout: boolean;
  mobilePane: "conversation" | "analyst" | "timers" | "personal";
  linkedGroupIds: readonly string[];
  runtimeLabel: string;
  branchHeader?: ReactNode;
  onEditRuntime?: () => void;
  onReviewRecovery: (owners: ProcessRecoveryOwner[]) => void;
  onOpenGroup?: (groupId: string) => void;
  onOpenGroupMessage?: (groupId: string, eventId: string) => void;
  onBringToTerminal?: (command: string, groupId: string | null) => void;
  onOpenPersonalTab?: (tab: ChetFileId) => void;
  onBranch?: (recordId: string) => void;
  onStatusSync?: () => void;
}

/**
 * 单个非 main 并发 Session Tab 的独立对话与审批宿主：
 * 通过 ChetSessionContext 向下注入 sessionId，复用与主会话完全一致的
 * useChetConversation + useCodexVoiceSessionController + ChetConversationPane 管线。
 */
export function ChetSubSessionPane({
  sessionId,
  isActive,
  isDark,
  splitLayout,
  mobilePane,
  linkedGroupIds,
  runtimeLabel,
  branchHeader,
  onEditRuntime,
  onReviewRecovery,
  onOpenGroup,
  onOpenGroupMessage,
  onBringToTerminal,
  onOpenPersonalTab,
  onBranch,
  onStatusSync,
}: ChetSubSessionPaneProps) {
  const { t } = useTranslation("modals");
  const further = useChetScope();
  const chetId = further?.id;
  const [interrupt, setInterrupt] = useState<TerminalInterrupt | null>(null);
  const controller = useCodexVoiceSessionController(isActive, chetId, sessionId);
  const chet = useChetConversation({
    chet: chetId,
    sessionId,
    enabled: isActive,
    open: isActive,
    onRegistered: () => {
      void controller.refresh(false);
      onStatusSync?.();
    },
  });

  // 同步当前子会话的运行 generation 到子会话专属 controller，确保审批卡与取消按钮实时可用。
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
    ? t(`codexVoiceAnalystPhase.${autoRecoveringDisconnect ? "disconnected" : analyst.phase}`)
    : "";
  const confirmation = chetConfirmationGeneration(chet.status);
  const attentionCount = analyst?.permissions?.length || 0;
  const showActivityPanelControl = Boolean(confirmation) || attentionCount > 0;
  const effectiveAnalystExpanded = showActivityPanelControl;
  const effectiveMobilePane =
    !showActivityPanelControl && mobilePane === "analyst" ? "conversation" : mobilePane;
  const analystVisible =
    isActive && (splitLayout ? effectiveAnalystExpanded : effectiveMobilePane === "analyst");
  const terminalVisible = analystVisible && Boolean(analyst?.structured || analyst?.tui_ready);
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

  return (
    <ChetSessionContext.Provider value={sessionId}>
      <CodexVoiceSplitLayout
        enabled={splitLayout && effectiveAnalystExpanded}
        active={isActive}
        conversation={
          <ChetConversationPane
            controller={controller}
            chet={chet}
            isDark={isDark}
            visible={splitLayout || effectiveMobilePane === "conversation"}
            desktopActivity={
              splitLayout ? (effectiveAnalystExpanded ? "open" : "closed") : undefined
            }
            activityError={
              !analystVisible && analystErrorText !== controller.analystError
                ? analystErrorText
                : undefined
            }
            suppressNetworkReadErrors={hasNetworkReadError}
            linkedGroupIds={linkedGroupIds}
            onReviewRecovery={onReviewRecovery}
            onOpenGroup={onOpenGroup}
            onOpenGroupMessage={onOpenGroupMessage}
            onBringToTerminal={onBringToTerminal}
            onOpenPersonalTab={onOpenPersonalTab}
            runtimeLabel={runtimeLabel}
            onEditRuntime={onEditRuntime}
            scrollKey={`${chetId ?? "default"}:${sessionId}`}
            branchHeader={branchHeader}
            onBranch={onBranch}
          />
        }
        analyst={
          <CodexVoiceAnalystPane
            controller={controller}
            analystPhase={analystPhase}
            visible={analystVisible}
            terminalVisible={terminalVisible}
            onInterruptChange={setInterrupt}
            interrupt={activeInterrupt}
            isDark={isDark}
            notReady={false}
            chet={chet}
            onEdit={onEditRuntime ?? (() => undefined)}
          />
        }
      />
    </ChetSessionContext.Provider>
  );
}
