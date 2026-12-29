import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { classNames } from "../../utils/classNames";
import { MESSAGE_IMAGE_PREVIEW_HEIGHT_PX } from "./imageLayout";
import { ImagePreviewFailure } from "./ImagePreviewFailure";
import { resolveSvgImageSource } from "./svgImageSource";
import {
  openAttachmentResource,
  type MessageAttachmentSource,
} from "../resourcePanel/openAttachmentResource";
import { routeFetch } from "../../services/lan/lanRoute";
import { useRouteResource } from "../../services/lan/routeResource";

const IMAGE_LOAD_ERROR_CACHE = new Set<string>();
// The transparency grid is drawn in the panel tones, and the picture shows as it is:
// no shadow and no contrast lift.
const IMAGE_CANVAS_STYLE = {
  backgroundColor: "var(--lcd-panel)",
  backgroundImage:
    "linear-gradient(45deg, var(--lcd-panel-2) 25%, transparent 25%, transparent 75%, var(--lcd-panel-2) 75%), linear-gradient(45deg, var(--lcd-panel-2) 25%, transparent 25%, transparent 75%, var(--lcd-panel-2) 75%)",
  backgroundPosition: "0 0, 8px 8px",
  backgroundSize: "16px 16px",
} as const;

export function ImagePreview({
  resource,
  href,
  downloadHref,
  downloadName,
  alt,
  isSvg,
  isUserMessage,
  isDark,
  layout = "hero",
}: {
  resource: MessageAttachmentSource;
  href: string;
  downloadHref: string;
  downloadName: string;
  alt: string;
  isSvg: boolean;
  isUserMessage: boolean;
  isDark: boolean;
  /** thumb: a 48 px square for compact lists, loaded only when it scrolls into view. */
  layout?: "hero" | "grid" | "thumb";
}) {
  const [loadError, setLoadError] = useState(() => IMAGE_LOAD_ERROR_CACHE.has(href));
  const source = useRouteResource(isSvg ? "" : href);
  const [resolvedHref, setResolvedHref] = useState<string>(source);
  const [isResolvingSvg, setIsResolvingSvg] = useState<boolean>(isSvg);
  const [displaySrc, setDisplaySrc] = useState<string>(source);
  const { t } = useTranslation("chat");
  const isGridLayout = layout === "grid";
  const isThumb = layout === "thumb";
  const isHero = layout === "hero";
  const previewHeight = MESSAGE_IMAGE_PREVIEW_HEIGHT_PX[layout];

  useEffect(() => {
    let cancelled = false;
    let objectUrl = "";

    setLoadError(false);
    if (!isSvg && !source) return undefined;
    if (!isSvg || href.startsWith("blob:") || href.startsWith("data:")) {
      setResolvedHref(source || href);
      setIsResolvingSvg(false);
      return undefined;
    }

    setIsResolvingSvg(true);

    void (async () => {
      try {
        const resp = await routeFetch(href, { credentials: "same-origin" });
        if (!resp.ok) {
          throw new Error(`svg_fetch_failed:${resp.status}`);
        }
        const blob = await resp.blob();
        const resolved = await resolveSvgImageSource(blob);
        // The source may have changed while the response body was loading.
        if (cancelled) return;
        if (resolved.kind === "raster") {
          objectUrl = URL.createObjectURL(resolved.blob);
          setResolvedHref(objectUrl);
        } else {
          setResolvedHref(resolved.src);
        }
        setIsResolvingSvg(false);
      } catch {
        if (!cancelled) {
          setLoadError(true);
          setIsResolvingSvg(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [href, isSvg, source]);

  useEffect(() => {
    const nextSrc = resolvedHref || (isSvg ? href : source);
    if (!nextSrc) {
      setDisplaySrc("");
      return undefined;
    }
    if (nextSrc === displaySrc) {
      return undefined;
    }
    if (!displaySrc || nextSrc.startsWith("blob:") || nextSrc.startsWith("data:")) {
      setDisplaySrc(nextSrc);
      return undefined;
    }

    let cancelled = false;
    const img = new Image();
    const finalize = () => {
      if (cancelled) return;
      setDisplaySrc(nextSrc);
    };
    const fail = () => {
      if (cancelled) return;
      IMAGE_LOAD_ERROR_CACHE.add(href);
      setLoadError(true);
    };

    img.onload = finalize;
    img.onerror = fail;
    img.src = nextSrc;
    if (typeof img.decode === "function") {
      void img
        .decode()
        .then(finalize)
        .catch(() => {
          void 0;
        });
    }

    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [displaySrc, href, isSvg, resolvedHref, source]);

  if (loadError) {
    return (
      <ImagePreviewFailure
        href={downloadHref}
        downloadName={downloadName}
        alt={alt}
        isUserMessage={isUserMessage}
        isDark={isDark}
        layout={layout}
        height={previewHeight}
        title={t("download", { name: alt })}
        unavailableLabel={t("imagePreviewUnavailable", {
          defaultValue: "Image preview unavailable",
        })}
        openOriginalLabel={t("downloadOriginalImage", { defaultValue: "Open the original image" })}
      />
    );
  }

  return (
    <button
      type="button"
      className={classNames(
        "group inline-flex items-center justify-center overflow-hidden border transition-[border-color,opacity,box-shadow]",
        isThumb ? "w-12 shrink-0 rounded-md p-0.5" : "rounded-[13px]",
        // A single picture sets the frame's width by its own ratio; the height stays fixed,
        // so loading never moves the list.
        isHero ? (isResolvingSvg ? "w-64 max-w-full" : "w-fit max-w-full") : null,
        isGridLayout ? "w-full" : null,
        // 普通位图去掉外层厚灰垫框，直接以清爽圆角卡片呈现；缩略图与 SVG 保留轻量内边距。
        isThumb ? null : isSvg ? (isGridLayout ? "p-1.5" : "p-2") : "p-0",
        isSvg
          ? isUserMessage
            ? "border-white/15 bg-white/10 hover:bg-white/15"
            : isDark
              ? "border-white/10 bg-slate-900/45 hover:bg-slate-900/55"
              : "border-[rgba(28,28,25,0.1)] bg-[#f4f4f1] hover:bg-[#ecece8]"
          : isDark
            ? "border-white/10 bg-[#18181b] shadow-[0_4px_14px_rgba(0,0,0,0.32)] hover:border-white/20"
            : "border-[rgba(28,28,25,0.1)] bg-white shadow-[0_4px_14px_rgba(28,28,25,0.08)] hover:border-[rgba(28,28,25,0.2)]",
      )}
      onClick={() => openAttachmentResource(resource, "image", alt, isSvg)}
      data-image-frame
      aria-label={t("openImagePreview", { name: alt })}
      title={t("openImagePreview", { name: alt })}
      disabled={isResolvingSvg}
      style={{
        height: previewHeight,
        // Inline, because the touch rules set their own minimum width on every button.
        minWidth: isHero ? 96 : undefined,
      }}
    >
      {isResolvingSvg ? (
        <div
          className={classNames(
            "flex h-full w-full items-center justify-center rounded-lg border px-4 text-xs",
            isUserMessage
              ? "border-white/20 bg-white/10 text-white"
              : "border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)] text-[var(--color-text-secondary)]",
          )}
          data-image-canvas
        >
          {alt}
        </div>
      ) : (
        <img
          src={displaySrc || resolvedHref || (isSvg ? href : source) || undefined}
          alt={alt}
          data-image-canvas
          className={classNames(
            "block cursor-zoom-in transition-opacity group-hover:opacity-95",
            isThumb
              ? "h-full w-full rounded object-cover"
              : isSvg
                ? classNames("h-full rounded-lg object-contain", isGridLayout && "w-full")
                : // 位图直接贴合无垫框圆角容器，保持固定高度且不出现多余灰边。
                  isGridLayout
                  ? "h-full w-full object-cover"
                  : "h-full w-auto max-w-full object-contain",
          )}
          style={
            isSvg
              ? undefined
              : isThumb
                ? IMAGE_CANVAS_STYLE
                : { ...IMAGE_CANVAS_STYLE, maxHeight: previewHeight }
          }
          loading={isSvg || isThumb ? "lazy" : "eager"}
          decoding="async"
          onError={(event) => {
            // A previous preview can remain visible while the next source is preloaded.
            if (event.currentTarget.getAttribute("src") !== (resolvedHref || href)) return;
            IMAGE_LOAD_ERROR_CACHE.add(href);
            setLoadError(true);
          }}
        />
      )}
    </button>
  );
}
