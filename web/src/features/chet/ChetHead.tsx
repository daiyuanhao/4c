import { lazy, Suspense, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type {
  ActionId,
  AvatarHandle,
  ExpressionId,
  MaterialValue,
  RenderStatus,
  StateId,
} from "@meowsora/bloub-react";
import { useLiveVoiceAudioLevel } from "../codexVoice/voiceAudioMeter";
import { classNames } from "../../utils/classNames";

export type ChetHeadVariant = "vector" | "plush";

const LazyBloubBot = lazy(() =>
  import("@meowsora/bloub-react").then((mod) => ({ default: mod.BloubBot })),
);

/** 轻点大号毛绒球时循环播放的轻量互动手势（拖拽梳毛不触发）。 */
const PLAYFUL_TAP_GESTURES: readonly ActionId[] = ["wink", "hop", "nod", "tilt", "glance"];

// 64×64 逻辑画布上构造与 Bloub Circle 1:1 呼应的平滑圆脸竖胶囊双眸（evenodd 镂空，无 mask ID 冲突）。
const VIEWBOX_SIZE = 64;
const CENTER = 32;
const DISC_RADIUS = 29;
const EYE_LEFT_CX = 24.5;
const EYE_RIGHT_CX = 39.5;
const EYE_CY = 30.5;
const EYE_W = 6.2;
const EYE_H = 14.2;
const EYE_SHUT_W = 7.4;
const EYE_SHUT_H = 2.6;
const GLANCE_SHIFT = 4.2;

/** 顺时针外圆路径。 */
const OUTER_DISC_PATH = `M${CENTER} ${CENTER - DISC_RADIUS}A${DISC_RADIUS} ${DISC_RADIUS} 0 1 1 ${CENTER} ${CENTER + DISC_RADIUS}A${DISC_RADIUS} ${DISC_RADIUS} 0 1 1 ${CENTER} ${CENTER - DISC_RADIUS}Z`;

/** 圆角胶囊路径（与外圆配合 fillRule="evenodd" 透明挖空眼睛）。 */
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
  return `${OUTER_DISC_PATH}${leftEye}${rightEye}`;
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

function VectorChetHead({
  size,
  working,
  isDark,
  state,
  className,
}: {
  size: number;
  working: boolean;
  isDark: boolean;
  state?: StateId;
  className?: string;
}) {
  const gradId = useId();
  return (
    <svg
      viewBox={`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={classNames("chet-head flex-none", className)}
      data-chet-head={working ? "working" : "idle"}
      data-chet-state={state ?? (working ? "work" : "idle")}
      data-chet-variant="vector"
    >
      <defs>
        {/* 模拟左上柔和球面高光与边缘暗部收光，使小尺寸矢量头像同样具备立体球体感 */}
        <radialGradient id={gradId} cx="36%" cy="30%" r="72%" fx="34%" fy="26%">
          {isDark ? (
            <>
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="58%" stopColor="#ececf0" />
              <stop offset="100%" stopColor="#b8b8c2" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#43434a" />
              <stop offset="52%" stopColor="#1e1e22" />
              <stop offset="100%" stopColor="#0d0d0f" />
            </>
          )}
        </radialGradient>
      </defs>
      {SMOOTH_FRAMES.map((frame) => (
        <g key={frame.name} data-frame={frame.name}>
          <path d={frame.d} fill={`url(#${gradId})`} fillRule="evenodd" />
        </g>
      ))}
    </svg>
  );
}

/**
 * Chet 角色头像：
 * - `variant="plush"`：仅用于大/中主舞台（如 120px 空态与 52px 语音通话卡，全场上限 1–2 个 WebGL2 实例，
 *   避免 WKWebView / Safari 上下文回收），支持实时音频电平声画同步、眼神跟随、拖拽梳毛与点击手势；
 * - `variant="vector"`（默认，用于侧栏/顶栏/实时行/历史消息小头像及无 WebGL2 降级）：
 *   1:1 造型匹配的立体球面矢量 SVG，0 GPU 开销且支持工作眨眼/张望与 sleep 闭眼状态。
 */
export function ChetHead({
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
      <VectorChetHead
        size={size}
        working={working}
        isDark={isDark}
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
          <VectorChetHead
            size={size}
            working={working}
            isDark={isDark}
            state={resolvedState}
            className="h-full w-full"
          />
        }
      >
        <LazyBloubBot
          ref={botRef}
          shape="circle"
          material={material}
          color="ink"
          theme={isDark ? "dark" : "light"}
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
