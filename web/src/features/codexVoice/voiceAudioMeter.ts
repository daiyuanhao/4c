import { useSyncExternalStore } from "react";

export interface VoiceAudioLevelSnapshot {
  /** 本地麦克风输入电平（0..1）；未挂载可用输入流时为 undefined。 */
  input: number | undefined;
  /** 远端语音播放输出电平（0..1）；未挂载可用输出流时为 undefined。 */
  output: number | undefined;
}

const SAMPLE_INTERVAL_MS = 33; // ~30fps：足够流畅驱动语音嘴型/呼吸律动，同时节省 CPU
const NOISE_FLOOR_RMS = 0.012;
const GAIN_SCALE = 4.6;
const RESPONSE_CURVE_GAMMA = 0.72;
const ATTACK_ALPHA = 0.42;
const RELEASE_ALPHA = 0.2;

/**
 * 将时域音频采样归一化为 0..1 的感知音量：
 * - 低于底噪门限直接归零，避免安静环境误触发嘴型抖动；
 * - 经幂函数压缩后，轻声说话可见柔和起伏，高声段自然饱和不过曝。
 */
export function computeNormalizedVoiceLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (rms <= NOISE_FLOOR_RMS) return 0;
  const effective = (rms - NOISE_FLOOR_RMS) * GAIN_SCALE;
  return Math.min(1, Math.pow(Math.max(0, effective), RESPONSE_CURVE_GAMMA));
}

function smoothLevel(prev: number, next: number): number {
  const alpha = next >= prev ? ATTACK_ALPHA : RELEASE_ALPHA;
  const blended = prev + (next - prev) * alpha;
  return blended < 0.004 ? 0 : Math.min(1, blended);
}

interface ChannelNodes {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  buffer: Float32Array<ArrayBuffer>;
  smoothed: number;
}

const EMPTY_SNAPSHOT: VoiceAudioLevelSnapshot = { input: undefined, output: undefined };

/**
 * 语音通话全局只读音频电平采样器：
 * - 通过 WebAudio AnalyserNode 非侵入式旁路采样本地麦克风与远端播放 MediaStream；
 * - 仅当页面存在活跃订阅者（大号毛绒球 / 通话卡）且标签页可见时运行 ~30fps rAF 采样；
 * - 绝不把高频数值写入全局 React state，由订阅的叶子组件按需局部消费，避免整页重绘。
 */
class VoiceAudioMeter {
  private context: AudioContext | null = null;
  private inputStream: MediaStream | null = null;
  private outputStream: MediaStream | null = null;
  private inputNodes: ChannelNodes | null = null;
  private outputNodes: ChannelNodes | null = null;
  private snapshot: VoiceAudioLevelSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private rafId: number | null = null;
  private lastSampleAt = 0;
  private visibilityBound = false;

  attachInput(stream: MediaStream | null): void {
    if (this.inputStream === stream) return;
    this.teardownChannel("input");
    this.inputStream = stream;
    this.syncSampling();
  }

  attachOutput(stream: MediaStream | null): void {
    if (this.outputStream === stream) return;
    this.teardownChannel("output");
    this.outputStream = stream;
    this.syncSampling();
  }

  clear(): void {
    this.teardownChannel("input");
    this.teardownChannel("output");
    this.inputStream = null;
    this.outputStream = null;
    this.stopLoop();
    this.closeContext();
    this.publish(EMPTY_SNAPSHOT);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.bindVisibility();
    this.syncSampling();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopLoop();
        this.unbindVisibility();
      }
    };
  };

  getSnapshot = (): VoiceAudioLevelSnapshot => this.snapshot;

  private readonly handleVisibilityChange = () => {
    this.syncSampling();
  };

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === "undefined") return;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.visibilityBound = true;
  }

  private unbindVisibility(): void {
    if (!this.visibilityBound || typeof document === "undefined") return;
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.visibilityBound = false;
  }

  private ensureContext(): AudioContext | null {
    if (this.context) return this.context;
    if (typeof window === "undefined" || typeof AudioContext === "undefined") return null;
    try {
      this.context = new AudioContext();
      return this.context;
    } catch {
      return null;
    }
  }

  private ensureChannel(kind: "input" | "output"): ChannelNodes | null {
    const existing = kind === "input" ? this.inputNodes : this.outputNodes;
    const stream = kind === "input" ? this.inputStream : this.outputStream;
    if (!stream) return null;
    if (existing && existing.stream === stream) return existing;
    this.teardownChannel(kind);

    const ctx = this.ensureContext();
    if (!ctx || typeof ctx.createAnalyser !== "function") return null;
    if (typeof ctx.createMediaStreamSource !== "function") return null;
    try {
      // 跳过无音频轨的流（含单测占位 MediaStream），避免抛出 InvalidStateError。
      if (typeof stream.getAudioTracks === "function" && stream.getAudioTracks().length === 0) {
        return null;
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);
      const nodes: ChannelNodes = {
        stream,
        source,
        analyser,
        buffer: new Float32Array(
          new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT),
        ),
        smoothed: 0,
      };
      if (kind === "input") this.inputNodes = nodes;
      else this.outputNodes = nodes;
      return nodes;
    } catch {
      return null;
    }
  }

  private teardownChannel(kind: "input" | "output"): void {
    const nodes = kind === "input" ? this.inputNodes : this.outputNodes;
    if (!nodes) return;
    try {
      nodes.source.disconnect();
      nodes.analyser.disconnect();
    } catch {
      /* 节点已断开或上下文已关闭。 */
    }
    if (kind === "input") this.inputNodes = null;
    else this.outputNodes = null;
  }

  private closeContext(): void {
    const ctx = this.context;
    this.context = null;
    if (ctx && typeof ctx.close === "function") {
      void ctx.close().catch(() => undefined);
    }
  }

  private syncSampling(): void {
    const pageVisible = typeof document === "undefined" || !document.hidden;
    const hasStream = Boolean(this.inputStream || this.outputStream);
    if (this.listeners.size === 0 || !hasStream || !pageVisible) {
      this.stopLoop();
      if (!hasStream) this.publish(EMPTY_SNAPSHOT);
      return;
    }

    const inputNodes = this.ensureChannel("input");
    const outputNodes = this.ensureChannel("output");
    if (!inputNodes && !outputNodes) {
      this.stopLoop();
      this.publish(EMPTY_SNAPSHOT);
      return;
    }
    if (this.context?.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
    if (this.rafId === null && typeof requestAnimationFrame === "function") {
      this.lastSampleAt = 0;
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (this.listeners.size === 0 || (typeof document !== "undefined" && document.hidden)) {
      return;
    }
    if (this.lastSampleAt === 0 || now - this.lastSampleAt >= SAMPLE_INTERVAL_MS) {
      this.lastSampleAt = now;
      const nextInput = this.sampleChannel(this.inputNodes);
      const nextOutput = this.sampleChannel(this.outputNodes);
      if (nextInput !== this.snapshot.input || nextOutput !== this.snapshot.output) {
        this.publish({ input: nextInput, output: nextOutput });
      }
    }
    if (this.inputNodes || this.outputNodes) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private sampleChannel(nodes: ChannelNodes | null): number | undefined {
    if (!nodes) return undefined;
    try {
      nodes.analyser.getFloatTimeDomainData(nodes.buffer);
      const raw = computeNormalizedVoiceLevel(nodes.buffer);
      nodes.smoothed = smoothLevel(nodes.smoothed, raw);
      // 保留两位小数减少无意义细微抖动引起的重绘。
      return Math.round(nodes.smoothed * 100) / 100;
    } catch {
      return undefined;
    }
  }

  private publish(next: VoiceAudioLevelSnapshot): void {
    if (next.input === this.snapshot.input && next.output === this.snapshot.output) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const voiceAudioMeter = new VoiceAudioMeter();

/**
 * 仅在需要实时语音声画同步的主舞台组件（如大号毛绒球）中启用订阅；
 * `enabled=false` 时完全不订阅，0 rAF 与 0 重绘开销。
 */
export function useLiveVoiceAudioLevel(channel: "input" | "output" | null): number | undefined {
  const snapshot = useSyncExternalStore(
    channel ? voiceAudioMeter.subscribe : noopSubscribe,
    channel ? voiceAudioMeter.getSnapshot : getEmptySnapshot,
    getEmptySnapshot,
  );
  if (!channel) return undefined;
  return channel === "output" ? snapshot.output : snapshot.input;
}

function noopSubscribe(): () => void {
  return () => undefined;
}

function getEmptySnapshot(): VoiceAudioLevelSnapshot {
  return EMPTY_SNAPSHOT;
}
