import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  ActionId,
  AvatarHandle,
  ExpressionId,
  MaterialValue,
  RenderStatus,
  StateId,
} from "@meowsora/bloub-react";
import { useLiveVoiceAudioLevel } from "../codexVoice/voiceAudioMeter";
import coatsUrl from "./bloub-coats.webp";
import { chetCoats, useChetCoat, type Coat } from "./chetCoat";
import { classNames } from "../../utils/classNames";

export type ChetHeadVariant = "vector" | "plush";

const LazyBloubBot = lazy(() =>
  import("@meowsora/bloub-react").then((mod) => ({ default: mod.BloubBot })),
);

/** 轻点大号毛绒球时循环播放的轻量互动手势（拖拽梳毛不触发）。 */
const PLAYFUL_TAP_GESTURES: readonly ActionId[] = ["wink", "hop", "nod", "tilt", "glance"];

// Screen-space eyes stay legible at the smallest timeline size.
const VIEWBOX_SIZE = 64;
const EYE_LEFT_CX = 22.6;
const EYE_RIGHT_CX = 39.2;
const EYE_CY = 31.4;
const EYE_W = 6.8;
const EYE_H = 14.4;
const EYE_SHUT_W = 7.4;
const EYE_SHUT_H = 2.6;
const GLANCE_SHIFT = 4.2;

function pillHolePath(cx: number, cy: number, width: number, height: number): string {
  const rx = Math.min(width, height) / 2;
  const x0 = +(cx - width / 2).toFixed(2);
  const y0 = +(cy - height / 2).toFixed(2);
  const x1 = +(cx + width / 2).toFixed(2);
  const y1 = +(cy + height / 2).toFixed(2);
  const r = +rx.toFixed(2);
  return [
    `M${x0 + r} ${y0}`,
    `H${x1 - r}`,
    `A${r} ${r} 0 0 1 ${x1} ${y0 + r}`,
    `V${y1 - r}`,
    `A${r} ${r} 0 0 1 ${x1 - r} ${y1}`,
    `H${x0 + r}`,
    `A${r} ${r} 0 0 1 ${x0} ${y1 - r}`,
    `V${y0 + r}`,
    `A${r} ${r} 0 0 1 ${x0 + r} ${y0}`,
    "Z",
  ].join("");
}

function buildFacePath({
  lookX = 0,
  lookY = 0,
  leftShut = false,
  rightShut = false,
}: { lookX?: number; lookY?: number; leftShut?: boolean; rightShut?: boolean } = {}): string {
  const dx = lookX * GLANCE_SHIFT;
  const dy = lookY * GLANCE_SHIFT;
  const leftEye = leftShut
    ? pillHolePath(EYE_LEFT_CX + dx, EYE_CY + 1.4, EYE_SHUT_W, EYE_SHUT_H)
    : pillHolePath(EYE_LEFT_CX + dx, EYE_CY + dy, EYE_W, EYE_H);
  const rightEye = rightShut
    ? pillHolePath(EYE_RIGHT_CX + dx, EYE_CY + 1.4, EYE_SHUT_W, EYE_SHUT_H)
    : pillHolePath(EYE_RIGHT_CX + dx, EYE_CY + dy, EYE_W, EYE_H);
  return `${leftEye}${rightEye}`;
}

const SMOOTH_FRAMES = [
  { name: "rest", d: buildFacePath() },
  { name: "blink", d: buildFacePath({ leftShut: true, rightShut: true }) },
  { name: "work", d: buildFacePath({ lookX: -1 }) },
  { name: "glance", d: buildFacePath({ lookX: 1 }) },
  { name: "think", d: buildFacePath({ lookY: -1 }) },
  { name: "wink", d: buildFacePath({ rightShut: true }) },
] as const;

let cachedWebGl2Support: boolean | null = null;

function supportsWebGl2(): boolean {
  if (cachedWebGl2Support !== null) return cachedWebGl2Support;
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  // 单元测试环境（happy-dom / jsdom）没有真实 GPU 上下文，直接走轻量矢量版本避免无意义警告。
  if (typeof navigator !== "undefined" && /jsdom|happy-dom/i.test(navigator.userAgent || "")) {
    cachedWebGl2Support = false;
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    cachedWebGl2Support = Boolean(gl);
    if (gl && typeof gl.getExtension === "function") {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    cachedWebGl2Support = false;
  }
  return cachedWebGl2Support;
}

// ---------- 全局单例环境订阅：无论列表渲染多少条头像，全站仅保留 1 个 MutationObserver 与 1 个 matchMedia ----------

const darkModeListeners = new Set<() => void>();
let darkModeObserver: MutationObserver | null = null;

function getDarkModeSnapshot(): boolean {
  return typeof document !== "undefined"
    ? document.documentElement.classList.contains("dark")
    : true;
}

function subscribeDarkMode(listener: () => void): () => void {
  darkModeListeners.add(listener);
  if (
    !darkModeObserver &&
    typeof document !== "undefined" &&
    typeof MutationObserver === "function"
  ) {
    darkModeObserver = new MutationObserver(() => {
      for (const fn of darkModeListeners) fn();
    });
    darkModeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
  return () => {
    darkModeListeners.delete(listener);
    if (darkModeListeners.size === 0 && darkModeObserver) {
      darkModeObserver.disconnect();
      darkModeObserver = null;
    }
  };
}

function useDocumentDarkMode(): boolean {
  return useSyncExternalStore(subscribeDarkMode, getDarkModeSnapshot, () => true);
}

const reducedMotionListeners = new Set<() => void>();
let reducedMotionMedia: MediaQueryList | null = null;
const notifyReducedMotion = () => {
  for (const fn of reducedMotionListeners) fn();
};

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function subscribeReducedMotion(listener: () => void): () => void {
  reducedMotionListeners.add(listener);
  if (
    !reducedMotionMedia &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    reducedMotionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionMedia.addEventListener?.("change", notifyReducedMotion);
  }
  return () => {
    reducedMotionListeners.delete(listener);
    if (reducedMotionListeners.size === 0 && reducedMotionMedia) {
      reducedMotionMedia.removeEventListener?.("change", notifyReducedMotion);
      reducedMotionMedia = null;
    }
  };
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot, () => false);
}

function Portrait({
  size,
  working,
  coat,
  state,
  className,
}: {
  size: number;
  working: boolean;
  coat: Coat;
  state: StateId;
  className?: string;
}) {
  const index = chetCoats.findIndex(([name]) => name === coat);
  const tile = 72;
  const inset = (VIEWBOX_SIZE - tile) / 2;
  return (
    <svg
      viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={classNames("chet-head flex-none", className)}
      data-chet-head={working ? "working" : "idle"}
      data-chet-state={state}
      data-chet-variant="portrait"
      data-chet-coat={coat}
      overflow="hidden"
    >
      <image
        href={coatsUrl}
        width={tile * 4}
        height={tile * 3}
        x={inset - (index % 4) * tile}
        y={inset - Math.floor(index / 4) * tile}
      />
      {SMOOTH_FRAMES.map((frame) => (
        <g
          key={frame.name}
          data-frame={frame.name}
          opacity={frame.name === (state === "sleep" ? "blink" : "rest") ? 1 : 0}
        >
          <path d={frame.d} fill={coat === "ink" ? "#000" : "#fff"} transform="rotate(-4 32 32)" />
        </g>
      ))}
    </svg>
  );
}

// Small portraits and the WebGL fallback share a single texture. Only the
// interactive mascot and the in-call avatar need a live Bloub renderer.
export function ChetHead({
  chetId,
  size,
  working = false,
  state,
  expression = "natural",
  level,
  liveVoiceLevel = false,
  gesture = null,
  gestureKey,
  variant = "vector",
  follow = false,
  brush = false,
  interactive = false,
  className,
}: {
  size: number;
  chetId?: string;
  working?: boolean;
  state?: StateId;
  expression?: ExpressionId;
  /** 显式语音强度 0..1；传 0 时强制静默（如静音或播放被拦截）。 */
  level?: number;
  /** 仅 plush 有效：通话期间订阅本地麦克风 / 远端播放真实音频 RMS 电平，实现声画同步。 */
  liveVoiceLevel?: boolean;
  /** 外部触发的一次性微表情手势，每次 gestureKey 变化时播放。 */
  gesture?: ActionId | null;
  gestureKey?: number | string;
  variant?: ChetHeadVariant;
  follow?: boolean;
  /** 仅 plush 有效：开启指针拖拽梳毛与按压凹痕交互（大号展示位启用，避免拦截小按钮点击）。 */
  brush?: boolean;
  /** 仅 plush 有效：轻点毛绒球时播放俏皮手势（拖拽梳毛不误触）。 */
  interactive?: boolean;
  className?: string;
}) {
  const [coat] = useChetCoat(chetId);
  const isDark = useDocumentDarkMode();
  const reducedMotion = usePrefersReducedMotion();
  const [renderFailed, setRenderFailed] = useState(false);
  const botRef = useRef<AvatarHandle | null>(null);
  const tapIndexRef = useRef(0);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const resolvedState: StateId = state ?? (working ? "work" : "idle");
  const canUsePlush = variant === "plush" && !renderFailed && supportsWebGl2();
  const voiceChannel =
    canUsePlush && liveVoiceLevel && level !== 0
      ? resolvedState === "speak"
        ? "output"
        : resolvedState === "listen"
          ? "input"
          : null
      : null;
  const sampledLevel = useLiveVoiceAudioLevel(voiceChannel);
  const effectiveLevel = level !== undefined ? level : sampledLevel;

  // 响应外部状态迁移手势（例如语音接通时轻点回应）。
  useEffect(() => {
    if (!canUsePlush || !gesture || reducedMotion) return;
    botRef.current?.play(gesture);
  }, [canUsePlush, gesture, gestureKey, reducedMotion]);

  if (!canUsePlush) {
    return (
      <Portrait
        size={size}
        working={working}
        coat={coat}
        state={resolvedState}
        className={className}
      />
    );
  }

  const material: MaterialValue = brush ? { type: "plush", brush: true } : "plush";
  const showAmbientShadow = size >= 64;
  // 语音说话/倾听（非静音）时在背后叠加一层随实时音量缩放的克制呼吸微光晕。
  const isVoicePulsing =
    size >= 44 &&
    !reducedMotion &&
    (resolvedState === "speak" || resolvedState === "listen") &&
    effectiveLevel !== 0;
  const auraScale =
    effectiveLevel !== undefined ? 0.96 + Math.min(1, effectiveLevel) * 0.22 : undefined;

  return (
    <span
      className={classNames(
        "relative inline-flex flex-none items-center justify-center overflow-visible select-none",
        brush ? "cursor-grab active:cursor-grabbing" : interactive ? "cursor-pointer" : undefined,
        className,
      )}
      style={{ width: size, height: size }}
      aria-hidden="true"
      data-chet-head={working ? "working" : "idle"}
      data-chet-state={resolvedState}
      data-chet-variant="plush"
      data-chet-coat={coat}
      onPointerDown={
        interactive
          ? (event) => {
              pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
            }
          : undefined
      }
      onPointerUp={
        interactive
          ? (event) => {
              const start = pointerDownPosRef.current;
              pointerDownPosRef.current = null;
              if (!start || reducedMotion || resolvedState === "sleep") return;
              // 区分轻点与拖拽梳毛：位移小于 6px 才视为轻点，播放俏皮互动手势。
              const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
              if (moved < 6) {
                const action =
                  PLAYFUL_TAP_GESTURES[tapIndexRef.current % PLAYFUL_TAP_GESTURES.length];
                tapIndexRef.current += 1;
                botRef.current?.play(action);
              }
            }
          : undefined
      }
    >
      {isVoicePulsing ? (
        <span
          aria-hidden="true"
          data-chet-voice-aura={resolvedState}
          className={classNames(
            "pointer-events-none absolute inset-[-10%] rounded-full transition-transform duration-75",
            auraScale === undefined &&
              (resolvedState === "speak" ? "animate-pulse" : "animate-pulse opacity-65"),
          )}
          style={{
            transform: auraScale !== undefined ? `scale(${auraScale.toFixed(3)})` : undefined,
            background:
              resolvedState === "speak"
                ? isDark
                  ? "radial-gradient(circle, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0) 70%)"
                  : "radial-gradient(circle, rgba(20,20,22,0.16) 0%, rgba(20,20,22,0) 70%)"
                : isDark
                  ? "radial-gradient(circle, rgba(52,211,153,0.18) 0%, rgba(52,211,153,0) 72%)"
                  : "radial-gradient(circle, rgba(16,185,129,0.16) 0%, rgba(16,185,129,0) 72%)",
          }}
        />
      ) : null}
      {showAmbientShadow ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-2 left-1/2 -translate-x-1/2 rounded-full blur-md"
          style={{
            width: Math.round(size * 0.66),
            height: Math.round(size * 0.16),
            background: isDark ? "rgba(0, 0, 0, 0.52)" : "rgba(20, 20, 22, 0.18)",
          }}
        />
      ) : null}
      <Suspense
        fallback={
          <Portrait
            size={size}
            working={working}
            coat={coat}
            state={resolvedState}
            className="h-full w-full"
          />
        }
      >
        <LazyBloubBot
          ref={botRef}
          shape="circle"
          material={material}
          color={coat === "black" ? "ink" : coat}
          theme={coat === "black" ? "light" : "dark"}
          state={resolvedState}
          expression={expression}
          level={effectiveLevel}
          size={size}
          follow={follow}
          paused={reducedMotion}
          className="relative z-10 block h-full w-full"
          style={
            showAmbientShadow
              ? {
                  filter: isDark
                    ? "drop-shadow(0 12px 22px rgba(0, 0, 0, 0.55))"
                    : "drop-shadow(0 12px 20px rgba(20, 20, 22, 0.16))",
                }
              : undefined
          }
          onRenderStatus={(status: RenderStatus) => {
            if (status === "unavailable" || status === "error") {
              setRenderFailed(true);
            }
          }}
        />
      </Suspense>
    </span>
  );
}
