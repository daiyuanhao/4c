import type { ReactNode } from "react";
import { classNames } from "../utils/classNames";

export type AvatarPresenceTone = "working" | "attention";

export type AvatarPresenceFrameProps = {
  /** 活跃状态：working 显示旋转绿环，attention 显示琥珀提示环；缺省时保留等大占位避免切换抖动 */
  tone?: AvatarPresenceTone | null;
  /** 包含外环空间的整体槽位尺寸（与内部头像解耦，使用盒内占位而非负边距外溢） */
  sizeClassName?: string;
  className?: string;
  /** 透传到环 SVG 的 data-* 标记，兼容调用方既有选择器 */
  ringDataAttrs?: Record<string, string | undefined>;
  children: ReactNode;
};

/**
 * 带运行/待处理状态外环的头像槽位：
 * 始终在盒内预留外环空间（inset-0 h-full w-full），彻底避免 rem/px 混算偏心或负边距溢出撞行。
 */
export function AvatarPresenceFrame({
  tone,
  sizeClassName = "h-[1.625rem] w-[1.625rem]",
  className,
  ringDataAttrs,
  children,
}: AvatarPresenceFrameProps) {
  return (
    <span
      className={classNames(
        "relative inline-flex shrink-0 items-center justify-center",
        sizeClassName,
        className,
      )}
    >
      {children}
      {tone === "attention" ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          {...ringDataAttrs}
          className="pointer-events-none absolute inset-0 h-full w-full text-amber-500/85 dark:text-amber-400/85"
        >
          <circle cx="12" cy="12" r="10.75" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      ) : tone === "working" ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          {...ringDataAttrs}
          className="pointer-events-none absolute inset-0 h-full w-full animate-[spin_1.4s_linear_infinite] text-emerald-600/80 motion-reduce:animate-none dark:text-emerald-400/80"
        >
          <circle
            cx="12"
            cy="12"
            r="10.75"
            stroke="currentColor"
            strokeOpacity="0.16"
            strokeWidth="1.5"
          />
          <circle
            cx="12"
            cy="12"
            r="10.75"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeDasharray="22 48"
          />
        </svg>
      ) : null}
    </span>
  );
}
