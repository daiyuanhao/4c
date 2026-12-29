import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { NativeSessionTerminal, type TerminalInterrupt } from "../voice/NativeSessionTerminal";
import type { CodexVoiceAnalystInfo } from "../../services/api";
import { scopedChetSessionId, useChetScope, useChetSessionId } from "../chet/chetScope";
import { getCodexVoiceTerminalWebSocketUrl } from "../../services/api";

type Props = {
  analyst: CodexVoiceAnalystInfo;
  isVisible: boolean;
  runtime?: string;
  /** Shows the session without sending it keys, as while Chet waits for a restart. */
  readOnly?: boolean;
  onInterruptChange?: (target: TerminalInterrupt | null) => void;
};

export function VoiceAnalystTerminal({
  analyst,
  isVisible,
  runtime,
  readOnly = false,
  onInterruptChange,
}: Props) {
  const { t } = useTranslation("modals");
  const chet = useChetScope();
  const sessionId = scopedChetSessionId(useChetSessionId());
  const buildWebSocketUrl = useCallback(
    (query: string) =>
      sessionId
        ? getCodexVoiceTerminalWebSocketUrl(analyst.generation, query, chet?.id, sessionId)
        : getCodexVoiceTerminalWebSocketUrl(analyst.generation, query, chet?.id),
    [analyst.generation, chet?.id, sessionId],
  );
  return (
    <NativeSessionTerminal
      generation={analyst.generation}
      scopeId={chet ? `chet:${chet.id}` : "codex-voice"}
      isVisible={isVisible}
      runtime={runtime}
      readOnly={readOnly}
      onInterruptChange={onInterruptChange}
      buildWebSocketUrl={buildWebSocketUrl}
      lifecycleHint={t("codexVoiceTerminalLifecycleHint")}
      rejectedHint={t("codexVoiceTerminalRejected")}
      reconnectHint={t("codexVoiceTerminalReconnectHint")}
    />
  );
}
