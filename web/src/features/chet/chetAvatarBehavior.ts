import type { ExpressionId, StateId } from "@meowsora/bloub-react";
import type { CodexVoicePhase } from "../codexVoice/codexVoiceSession";

export interface ChetAvatarBehavior {
  state: StateId;
  expression: ExpressionId;
  /** 仅在 speak / listen 静音或受阻时显式传 0 静音，其余留空走 Bloub 内置自然节律。 */
  level?: number;
  working: boolean;
}

export interface ChetAvatarBehaviorInput {
  /** 是否正在进行针对 Chet 的本页实时语音通话。 */
  voiceActive?: boolean;
  voicePhase?: CodexVoicePhase;
  microphoneMuted?: boolean;
  playbackBlocked?: boolean;
  /** Chet 是否处于停用/休眠状态。 */
  sleeping?: boolean;
  /** Chet 正在等待人工确认/处理。 */
  waiting?: boolean;
  /** Chet 正在准备或思考（尚未调工具或流式输出正文）。 */
  thinking?: boolean;
  /** Chet 正在流式输出文字回复。 */
  speakingText?: boolean;
  /** Chet 正在执行任务或调用工具。 */
  working?: boolean;
  /** 出现可感知异常或错误。 */
  failed?: boolean;
}

/**
 * 将 CCCC 的语音通话状态与 Chet 文本工作态统一映射为 Bloub 角色的 state / expression / level，
 * 保证顶栏、空态主视觉、侧栏、实时工作行与语音面板的行为完全一致。
 */
export function resolveChetAvatarBehavior(input: ChetAvatarBehaviorInput): ChetAvatarBehavior {
  if (input.voiceActive) {
    switch (input.voicePhase) {
      case "speaking":
        return input.playbackBlocked
          ? { state: "speak", expression: "concern", level: 0, working: false }
          : { state: "speak", expression: "natural", working: true };
      case "listening":
        return input.microphoneMuted
          ? { state: "listen", expression: "natural", level: 0, working: false }
          : { state: "listen", expression: "curious", working: true };
      case "responding":
      case "analysing":
        return { state: "think", expression: "focus", working: true };
      case "preparing":
      case "connecting":
        return { state: "think", expression: "curious", working: true };
      case "stopping":
        return { state: "idle", expression: "natural", working: false };
      case "failed":
        return { state: "idle", expression: "concern", working: false };
      default:
        break;
    }
  }

  if (input.sleeping) {
    return { state: "sleep", expression: "drowsy", working: false };
  }
  if (input.failed) {
    return { state: "idle", expression: "concern", working: false };
  }
  if (input.waiting) {
    return { state: "listen", expression: "curious", level: 0, working: true };
  }
  if (input.speakingText) {
    return { state: "speak", expression: "natural", working: true };
  }
  if (input.thinking) {
    return { state: "think", expression: "focus", working: true };
  }
  if (input.working) {
    return { state: "work", expression: "focus", working: true };
  }
  return { state: "idle", expression: "natural", working: false };
}
