import { describe, expect, it } from "vite-plus/test";
import { computeNormalizedVoiceLevel, voiceAudioMeter } from "./voiceAudioMeter";

describe("computeNormalizedVoiceLevel", () => {
  it("suppresses silence and ambient noise below the noise floor", () => {
    expect(computeNormalizedVoiceLevel(new Float32Array(0))).toBe(0);
    expect(computeNormalizedVoiceLevel(new Float32Array(128))).toBe(0);
    const faintNoise = new Float32Array(128).fill(0.008);
    expect(computeNormalizedVoiceLevel(faintNoise)).toBe(0);
  });

  it("maps speech amplitudes monotonically into (0, 1] and saturates cleanly", () => {
    const softSpeech = new Float32Array(128).fill(0.04);
    const normalSpeech = new Float32Array(128).fill(0.12);
    const loudSpeech = new Float32Array(128).fill(0.5);

    const soft = computeNormalizedVoiceLevel(softSpeech);
    const normal = computeNormalizedVoiceLevel(normalSpeech);
    const loud = computeNormalizedVoiceLevel(loudSpeech);

    expect(soft).toBeGreaterThan(0);
    expect(normal).toBeGreaterThan(soft);
    expect(loud).toBe(1);
  });

  it("remains safe and clears cleanly when streams lack AudioContext support", () => {
    voiceAudioMeter.attachInput({ getAudioTracks: () => [] } as unknown as MediaStream);
    voiceAudioMeter.attachOutput({ getAudioTracks: () => [] } as unknown as MediaStream);
    expect(voiceAudioMeter.getSnapshot()).toEqual({ input: undefined, output: undefined });
    voiceAudioMeter.clear();
    expect(voiceAudioMeter.getSnapshot()).toEqual({ input: undefined, output: undefined });
  });
});
