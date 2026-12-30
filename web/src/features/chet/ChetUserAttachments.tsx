import { useCallback, useMemo, useState } from "react";
import { FileIcon } from "../../components/Icons";
import { chetAttachmentUrl, type ChetAttachment } from "../../services/api/chet";
import {
  useAttachmentPreviewStore,
  type AttachmentPreviewItem,
} from "../../stores/useAttachmentPreviewStore";
import { classNames } from "../../utils/classNames";
import { safeAttachmentFilename } from "../../utils/messageAttachmentLinks";
import { chetPreviewPanelGroupId } from "./chetDraftAttachments";
import { useChetScope, useChetSessionId } from "./chetScope";
import { formatAttachmentSize } from "./chetText";

/** Raster MIME types that the backend serves inline; all other types are served as downloads. */
const INLINE_CHET_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
]);

function isInlineChetImage(attachment: ChetAttachment): boolean {
  const raw = String(attachment.mime_type || "");
  const mime = raw.split(";", 1)[0]?.trim().toLowerCase() || "";
  return INLINE_CHET_IMAGE_MIMES.has(mime);
}

function attachmentFailureKey(attachment: ChetAttachment, index: number): string {
  return `${attachment.sha256 || attachment.path}:${index}`;
}

/** Renders sent Chet attachments: clickable raster image thumbnails (opening AttachmentLightbox) and file downloads. */
export function ChetRequestAttachments({
  requestId,
  attachments,
  hasText,
}: {
  requestId: string;
  attachments: readonly ChetAttachment[];
  hasText: boolean;
}) {
  const further = useChetScope();
  const sessionId = useChetSessionId();
  const chetId = further?.id;
  const previewGroupId = chetPreviewPanelGroupId(chetId);
  const messageKey = `chet-request:${requestId}`;
  const [failedImages, setFailedImages] = useState<Record<string, true>>({});

  const markImageFailed = useCallback((key: string) => {
    setFailedImages((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }, []);

  const canRenderInline = useCallback(
    (attachment: ChetAttachment, index: number) =>
      isInlineChetImage(attachment) && !failedImages[attachmentFailureKey(attachment, index)],
    [failedImages],
  );

  const previewItems = useMemo<AttachmentPreviewItem[]>(() => {
    const list: AttachmentPreviewItem[] = [];
    attachments.forEach((attachment, index) => {
      if (!canRenderInline(attachment, index)) return;
      const title = attachment.title?.trim() || attachment.path.split("/").pop() || "image";
      const directUrl = chetAttachmentUrl(attachment.sha256, chetId, {
        filename: title,
        sessionId,
      });
      const downloadUrl = chetAttachmentUrl(attachment.sha256, chetId, {
        download: true,
        filename: title,
        sessionId,
      });
      list.push({
        title,
        resource: {
          kind: "attachment",
          messageKey,
          eventId: requestId,
          index,
          blobGroupId: previewGroupId,
          blobPath: attachment.path,
          directUrl,
          downloadUrl,
          media: "image",
          isSvg: false,
        },
      });
    });
    return list;
  }, [attachments, canRenderInline, chetId, messageKey, previewGroupId, requestId, sessionId]);

  if (!attachments.length) return null;

  const images = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment, index }) => canRenderInline(attachment, index));
  const files = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment, index }) => !canRenderInline(attachment, index));

  return (
    <div
      data-chet-request-attachments
      className={classNames("flex flex-col gap-2", hasText ? "mt-2" : "mt-1")}
    >
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map(({ attachment, index }) => {
            const title = attachment.title?.trim() || attachment.path.split("/").pop() || "image";
            const src = chetAttachmentUrl(attachment.sha256, chetId, {
              filename: title,
              sessionId,
            });
            const failureKey = attachmentFailureKey(attachment, index);
            return (
              <button
                key={`${attachment.sha256 || attachment.path}-${index}`}
                type="button"
                data-chet-attachment-image={attachment.sha256}
                onClick={() =>
                  useAttachmentPreviewStore
                    .getState()
                    .view(previewGroupId, messageKey, previewItems, index)
                }
                title={title}
                className="group relative overflow-hidden rounded-lg border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
              >
                <img
                  src={src}
                  alt={title}
                  loading="lazy"
                  onError={() => markImageFailed(failureKey)}
                  className="block max-h-44 max-w-[220px] object-cover transition-transform duration-150 group-hover:scale-[1.02]"
                />
              </button>
            );
          })}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map(({ attachment, index }) => {
            const title = attachment.title?.trim() || attachment.path.split("/").pop() || "file";
            const downloadHref = chetAttachmentUrl(attachment.sha256, chetId, {
              download: true,
              filename: title,
              sessionId,
            });
            const sizeLabel = formatAttachmentSize(attachment.bytes);
            return (
              <a
                key={`${attachment.sha256 || attachment.path}-${index}`}
                href={downloadHref}
                download={safeAttachmentFilename(title, "file")}
                data-chet-attachment-file={attachment.sha256}
                title={title}
                className="relative inline-flex !min-h-7 !min-w-0 max-w-full items-center gap-1.5 rounded-md border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)]/80 px-2.5 py-1 text-xs leading-4 text-[var(--color-text-secondary)] no-underline transition-colors after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-[''] hover:border-[var(--color-border-focus)] hover:text-[var(--color-text-primary)]"
              >
                <FileIcon
                  size={13}
                  aria-hidden="true"
                  className="flex-none text-[var(--color-text-muted)]"
                />
                <span className="max-w-[14rem] truncate text-[var(--color-text-primary)]">
                  {title}
                </span>
                {sizeLabel ? (
                  <span className="flex-none tabular-nums text-[var(--color-text-muted)]">
                    {sizeLabel}
                  </span>
                ) : null}
              </a>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
