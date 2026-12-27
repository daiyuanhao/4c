import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import i18n from "../../i18n";
import { DEFAULT_CHET_CONTROL_KEY, useChetsStore } from "../../stores/useChetsStore";
import type { useCodexVoiceAnalystSettings } from "../codexVoice/useCodexVoiceAnalystSettings";
import type { CodexVoiceSessionController } from "../codexVoice/useCodexVoiceSessionController";
import { useChetName, useChetScope } from "./chetScope";
import type { ChetConversation } from "./useChetConversation";

const LazyChetWorkspace = lazy(() =>
  import("./ChetWorkspace").then((module) => ({ default: module.ChetWorkspace })),
);
const LazyChetEditDialog = lazy(() =>
  import("./ChetEditDialog").then((module) => ({ default: module.ChetEditDialog })),
);

export type ChetWorkspaceSlotProps = {
  isActive: boolean;
  isDark: boolean;
  isSmallScreen: boolean;
  controller: CodexVoiceSessionController;
  chet: ChetConversation;
  settingsForm: ReturnType<typeof useCodexVoiceAnalystSettings>;
  onSettingsActiveChange: (active: boolean) => void;
  onOpenSidebar: () => void;
  chetAttention?: boolean;
  voiceMenuKey?: ReactNode;
  voiceStatusBar?: ReactNode;
  onLeave: () => void;
  onOpenGroup?: (groupId: string) => void;
  onOpenSource?: (groupId: string, eventId: string) => void;
  onOpenGroupTerminal?: (groupId: string, command: string, beforeLeave?: () => void) => void;
};

/**
 * 轻量 Chet 挂载槽：未打开 Chet 工作区时仅保留侧边栏控制动作注册，
 * 真正进入工作区或从侧边栏打开编辑弹窗时再按需加载完整的 ChetWorkspace / ChetEditDialog chunk。
 */
export function ChetWorkspaceSlot({
  isActive,
  isDark,
  isSmallScreen,
  controller,
  chet,
  settingsForm,
  onSettingsActiveChange,
  onOpenSidebar,
  chetAttention,
  voiceMenuKey,
  voiceStatusBar,
  onLeave,
  onOpenGroup,
  onOpenSource,
  onOpenGroupTerminal,
}: ChetWorkspaceSlotProps) {
  const [editing, setEditing] = useState(false);
  const further = useChetScope();
  const controlKey = further?.id ?? DEFAULT_CHET_CONTROL_KEY;
  const name = useChetName();
  const setControls = useChetsStore((state) => state.setControls);
  const clearControls = useChetsStore((state) => state.clearControls);

  const openEditor = useCallback(() => setEditing(true), []);

  const handleRestart = useCallback(() => {
    void (async () => {
      await i18n.loadNamespaces("modals");
      if (!window.confirm(i18n.t("modals:chet.restartConfirm", { name }))) return;
      const discardConfirmation = i18n.t("modals:codexVoiceAnalystSettingsDiscardConfirm");
      const busy = controller.analyst?.phase === "working";
      if (busy && !window.confirm(discardConfirmation)) return;
      void chet.restartChet(busy, () => window.confirm(discardConfirmation));
    })();
  }, [chet, controller.analyst?.phase, name]);

  const handleNewSession = useCallback(() => {
    void (async () => {
      await i18n.loadNamespaces("modals");
      if (window.confirm(i18n.t("modals:codexVoiceNewAnalystConfirm"))) {
        void controller.startNewAnalyst();
      }
    })();
  }, [controller]);

  const handleStart = useCallback(() => {
    void chet.startChet();
  }, [chet]);

  const handleStop = useCallback(() => {
    void chet.stopChet();
  }, [chet]);

  const startingNewSession = Boolean(controller.startingNewAnalyst);
  const lifecycleBusy = chet.lifecycleAction !== null || startingNewSession;
  const hasSession = Boolean(chet.status?.generation);
  const hasAnalyst = Boolean(controller.analyst);
  const restartRequired = Boolean(chet.status?.restart_required);

  // 仅在未挂载完整 ChetWorkspace 时由此轻量槽维护侧边栏菜单句柄；
  // 激活后由 ChetWorkspace 接管（且内置编辑弹窗），切离后再恢复注册。
  useEffect(() => {
    if (isActive) return;
    setControls(controlKey, {
      lifecycle: chet.lifecycle,
      busy: lifecycleBusy,
      starting: chet.lifecycleAction === "start",
      stopping: chet.lifecycleAction === "stop",
      restarting: chet.lifecycleAction === "restart",
      startingNewSession,
      callEngaged: controller.isEngaged,
      restartRequired,
      analystWorking: controller.analystWorking,
      hasSession,
      hasAnalyst,
      start: handleStart,
      stop: handleStop,
      restart: handleRestart,
      newSession: handleNewSession,
      edit: openEditor,
    });
  }, [
    chet.lifecycle,
    chet.lifecycleAction,
    controlKey,
    controller.analystWorking,
    controller.isEngaged,
    handleNewSession,
    handleRestart,
    handleStart,
    handleStop,
    hasAnalyst,
    hasSession,
    isActive,
    lifecycleBusy,
    openEditor,
    restartRequired,
    setControls,
    startingNewSession,
  ]);

  useEffect(() => () => clearControls(controlKey), [clearControls, controlKey]);

  const savedNotice = settingsForm.saved;
  const clearLifecycleFeedback = chet.clearLifecycleFeedback;
  useEffect(() => {
    if (!isActive && savedNotice) clearLifecycleFeedback();
  }, [clearLifecycleFeedback, isActive, savedNotice]);

  if (isActive) {
    return (
      <Suspense fallback={null}>
        <LazyChetWorkspace
          isActive
          isDark={isDark}
          isSmallScreen={isSmallScreen}
          controller={controller}
          chet={chet}
          settingsForm={settingsForm}
          onSettingsActiveChange={onSettingsActiveChange}
          onOpenSidebar={onOpenSidebar}
          chetAttention={chetAttention}
          voiceMenuKey={voiceMenuKey}
          voiceStatusBar={voiceStatusBar}
          onLeave={onLeave}
          onOpenGroup={onOpenGroup}
          onOpenSource={onOpenSource}
          onOpenGroupTerminal={onOpenGroupTerminal}
        />
      </Suspense>
    );
  }

  if (editing) {
    return (
      <Suspense fallback={null}>
        <LazyChetEditDialog
          isOpen
          isDark={isDark}
          form={settingsForm}
          controller={controller}
          status={chet.status}
          onActiveChange={onSettingsActiveChange}
          onClose={() => setEditing(false)}
          onDeleted={() => setEditing(false)}
        />
      </Suspense>
    );
  }

  return null;
}
