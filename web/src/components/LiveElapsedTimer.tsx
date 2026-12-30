import { memo, useEffect, useState } from "react";

export interface LiveElapsedTimerProps {
  /** 计时起点（毫秒时间戳）；为 null 时不渲染也不启动定时器。 */
  startedAtMs: number | null;
  /** 将起点与当前时间格式化为简短耗时文本（空串时不渲染）。 */
  format: (startedAtMs: number | null, nowMs: number) => string;
  /** 可选前缀（例如 "· "），仅在有文本时拼接。 */
  prefix?: string;
  /** 是否以独立低不透明度 `·` 分隔符展示（与内联计时行几何对齐）。 */
  showDot?: boolean;
  className?: string;
  /** 是否挂上 data-inline-live-elapsed 属性，兼容既有测试选择器。 */
  dataElapsed?: boolean;
}

/**
 * 叶子级 1 秒耗时计时器：将高频 setInterval 隔离在纯文本节点内部，
 * 避免外层流式思考链、Markdown 或等待列表每秒被动全量重渲染。
 */
export const LiveElapsedTimer = memo(function LiveElapsedTimer({
  startedAtMs,
  format,
  prefix = "",
  showDot = false,
  className,
  dataElapsed = false,
}: LiveElapsedTimerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (startedAtMs === null) return;
    setNowMs(Date.now());
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setNowMs(Date.now());
    };
    const timer = window.setInterval(tick, 1000);
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNowMs(Date.now());
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [startedAtMs]);

  if (startedAtMs === null) return null;
  const text = format(startedAtMs, nowMs);
  if (!text) return null;

  return (
    <span className={className} data-inline-live-elapsed={dataElapsed ? "" : undefined}>
      {showDot ? (
        <>
          <span aria-hidden="true" className="opacity-50">
            ·
          </span>
          <span>{text}</span>
        </>
      ) : (
        <>
          {prefix}
          {text}
        </>
      )}
    </span>
  );
});
