import { describe, expect, it } from "vite-plus/test";
import { resolveChetAvatarBehavior } from "./chetAvatarBehavior";

describe("resolveChetAvatarBehavior", () => {
  it("maps active voice speaking and listening states including mute and playback block", () => {
    expect(resolveChetAvatarBehavior({ voiceActive: true, voicePhase: "speaking" })).toEqual({
      state: "speak",
      expression: "natural",
      working: true,
    });
    expect(
      resolveChetAvatarBehavior({
        voiceActive: true,
        voicePhase: "speaking",
        playbackBlocked: true,
      }),
    ).toEqual({ state: "speak", expression: "concern", level: 0, working: false });
    expect(resolveChetAvatarBehavior({ voiceActive: true, voicePhase: "listening" })).toEqual({
      state: "listen",
      expression: "curious",
      working: true,
    });
    expect(
      resolveChetAvatarBehavior({
        voiceActive: true,
        voicePhase: "listening",
        microphoneMuted: true,
      }),
    ).toEqual({ state: "listen", expression: "natural", level: 0, working: false });
    expect(resolveChetAvatarBehavior({ voiceActive: true, voicePhase: "analysing" })).toEqual({
      state: "think",
      expression: "focus",
      working: true,
    });
  });

  it("maps text lifecycle states including sleep, waiting, thinking, working, speakingText, and idle", () => {
    expect(resolveChetAvatarBehavior({ sleeping: true })).toEqual({
      state: "sleep",
      expression: "drowsy",
      working: false,
    });
    expect(resolveChetAvatarBehavior({ waiting: true })).toEqual({
      state: "listen",
      expression: "curious",
      level: 0,
      working: true,
    });
    expect(resolveChetAvatarBehavior({ thinking: true })).toEqual({
      state: "think",
      expression: "focus",
      working: true,
    });
    expect(resolveChetAvatarBehavior({ working: true })).toEqual({
      state: "work",
      expression: "focus",
      working: true,
    });
    expect(resolveChetAvatarBehavior({ speakingText: true })).toEqual({
      state: "speak",
      expression: "natural",
      working: true,
    });
    expect(resolveChetAvatarBehavior({})).toEqual({
      state: "idle",
      expression: "natural",
      working: false,
    });
  });
});
