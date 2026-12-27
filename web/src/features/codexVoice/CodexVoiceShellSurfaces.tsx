import { lazy, Suspense, useEffect, useState, type ReactElement } from "react";
import { useModalStore } from "../../stores";
import { chetDim } from "../chet/chetLifecycle";
import type { CodexVoiceShellState } from "./useCodexVoiceShell";

const VoiceCallPanel = lazy(() =>
  import("./VoiceCallPanel").then((module) => ({ default: module.VoiceCallPanel })),
);

/** Audio playback element and mobile realtime voice sheet (Chet lives in the main workspace). */
export function CodexVoiceOverlays({
  voice,
  isDark,
  isSmallScreen,
}: {
  voice: CodexVoiceShellState;
  isDark: boolean;
  isSmallScreen: boolean;
}) {
  return (
    <>
      <audio ref={voice.controller.audioRef} autoPlay playsInline className="hidden" />
      {isSmallScreen ? (
        <CodexVoiceCallSurface voice={voice} isDark={isDark} presentation="sheet" />
      ) : null}
    </>
  );
}

export function CodexVoiceCallSurface({
  voice,
  isDark,
  presentation,
  children,
}: {
  voice: CodexVoiceShellState;
  isDark: boolean;
  presentation: "anchored" | "sheet";
  children?: ReactElement;
}) {
  const settingsOpen = useModalStore((state) => state.modals.settings);
  const openSettingsTarget = useModalStore((state) => state.openSettingsTarget);
  const open = voice.callPanelOpen && !settingsOpen;
  // 首次打开前不加载语音通话面板 chunk；打开后保持挂载以维持关闭过渡与焦点恢复。
  const [loaded, setLoaded] = useState(open);
  useEffect(() => {
    if (open) setLoaded(true);
  }, [open]);

  if (!open && !loaded) {
    return children ?? null;
  }

  return (
    <Suspense fallback={children ?? null}>
      <VoiceCallPanel
        open={open}
        onClose={voice.closeCallPanel}
        controller={voice.controller}
        presentation={presentation}
        isDark={isDark}
        chetDim={chetDim(voice.chet.lifecycle)}
        onStart={() => {
          if (!voice.controller.isEngaged) void voice.controller.start();
        }}
        onOpenMessage={voice.openCallMessage}
        onOpenSource={voice.openSourceMessage}
        onOpenChet={() => voice.openDetails()}
        onOpenVoiceSettings={() =>
          openSettingsTarget({ scope: "global", tab: "voice", voiceSection: "realtime" })
        }
      >
        {children}
      </VoiceCallPanel>
    </Suspense>
  );
}
