import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SmoothDisclosure } from "../../components/ui/SmoothDisclosure";
import {
  fetchChetChangeText,
  type ChetFileId,
  type ChetReceipt,
} from "../../services/api/chetPersonal";
import { useUIStore } from "../../stores";
import { useChetScope } from "./chetScope";
import type { ChetSaveError } from "./useChetPersonal";

function excerptText(line: string): string {
  return line.replace(/^[-*] (?:\[([ xX])\] ?)?/, (_, mark?: string) =>
    /x/i.test(mark ?? "") ? "✓ " : "",
  );
}

/**
 * 回复底部的克制变更回执行：
 * 当 Chet 在某轮修改了目标/风格/记忆时，在该条回复正文下方展示一行次要灰字，
 * 支持就地查看改动前内容，并在后端 `undoable` 为 true 时提供一键撤销。
 */
export function ChetReceiptList({
  receipts,
  busy = false,
  onRestore,
  onOpenPersonalTab,
}: {
  receipts: readonly ChetReceipt[];
  busy?: boolean;
  onRestore?: (changeId: string) => Promise<ChetSaveError>;
  onOpenPersonalTab?: (tab: ChetFileId) => void;
}) {
  if (receipts.length === 0) return null;
  return (
    <div
      className="mt-2.5 space-y-1.5 border-t border-[var(--glass-border-subtle)]/60 pt-2"
      data-chet-receipts
    >
      {receipts.map((receipt) => (
        <ReceiptRow
          key={receipt.change_id}
          receipt={receipt}
          busy={busy}
          onRestore={onRestore}
          onOpenPersonalTab={onOpenPersonalTab}
        />
      ))}
    </div>
  );
}

function ReceiptRow({
  receipt,
  busy,
  onRestore,
  onOpenPersonalTab,
}: {
  receipt: ChetReceipt;
  busy: boolean;
  onRestore?: (changeId: string) => Promise<ChetSaveError>;
  onOpenPersonalTab?: (tab: ChetFileId) => void;
}) {
  const { t } = useTranslation(["modals", "common"]);
  const chetId = useChetScope()?.id;
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [expanded, setExpanded] = useState(false);
  const [loadingText, setLoadingText] = useState(false);
  const [beforeText, setBeforeText] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [undone, setUndone] = useState(false);

  const fileLabel = t(`modals:chet.personal.tabs.${receipt.file}`);
  const summary = excerptText(receipt.excerpt.trim());

  const handleToggleView = async () => {
    const next = !expanded;
    setExpanded(next);
    if (!next || beforeText !== null || loadingText) return;
    setLoadingText(true);
    setLoadError(false);
    const response = await fetchChetChangeText(receipt.change_id, chetId);
    setLoadingText(false);
    if (response.ok) setBeforeText(response.result.text);
    else setLoadError(true);
  };

  const handleUndo = async () => {
    if (!onRestore || restoring || busy || readOnly || !receipt.undoable || undone) return;
    setRestoring(true);
    setRestoreError("");
    const err = await onRestore(receipt.change_id);
    setRestoring(false);
    if (err) {
      setRestoreError(t("modals:chet.personal.saveFailed"));
    } else {
      setUndone(true);
      setExpanded(false);
    }
  };

  const actionClass =
    "relative inline-flex h-6 !min-h-0 !min-w-0 items-center rounded-md px-1.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-y-2 after:-inset-x-0.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-50";

  return (
    <div
      className="min-w-0 text-xs leading-5 text-[var(--color-text-tertiary)]"
      data-chet-receipt={receipt.change_id}
      data-chet-receipt-file={receipt.file}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2.5 gap-y-1">
        <div className="flex min-w-0 flex-1 items-baseline gap-x-1.5">
          <span className="shrink-0 font-medium text-[var(--color-text-secondary)]">
            {t("modals:chet.personal.receiptUpdated", { file: fileLabel })}
          </span>
          {summary ? (
            <span className="min-w-0 truncate text-[var(--color-text-tertiary)]" title={summary}>
              · {summary}
            </span>
          ) : null}
        </div>
        {undone ? (
          <span
            className="shrink-0 text-[11px] text-[var(--color-text-muted)]"
            data-chet-receipt-undone
          >
            {t("modals:chet.personal.receiptUndone")}
          </span>
        ) : (
          <span className="-mr-1 inline-flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className={actionClass}
              aria-expanded={expanded}
              data-chet-receipt-view
              onClick={() => void handleToggleView()}
            >
              {t(
                expanded ? "modals:chet.personal.receiptHide" : "modals:chet.personal.receiptView",
              )}
            </button>
            {receipt.undoable && onRestore && !readOnly ? (
              <button
                type="button"
                className={actionClass}
                disabled={busy || restoring}
                data-chet-receipt-undo
                onClick={() => void handleUndo()}
              >
                {t(
                  restoring
                    ? "modals:chet.personal.receiptUndoing"
                    : "modals:chet.personal.receiptUndo",
                )}
              </button>
            ) : null}
          </span>
        )}
      </div>

      {restoreError ? (
        <p role="alert" className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-300">
          {restoreError}
        </p>
      ) : null}

      <SmoothDisclosure open={expanded}>
        <div
          className="mt-1.5 rounded-lg border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)]/70 px-2.5 py-2 text-[11.5px]"
          data-chet-receipt-preview
        >
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
            <span>{t("modals:chet.personal.restoreText")}</span>
            {onOpenPersonalTab ? (
              <button
                type="button"
                className="relative inline-flex h-6 !min-h-0 !min-w-0 items-center text-[var(--color-text-secondary)] after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] hover:text-[var(--color-text-primary)] hover:underline"
                onClick={() => onOpenPersonalTab(receipt.file)}
              >
                {t("modals:chet.personal.receiptOpenFile", { file: fileLabel })}
              </button>
            ) : null}
          </div>
          {loadingText ? (
            <p className="text-[var(--color-text-muted)]">{t("common:loading")}</p>
          ) : loadError ? (
            <p className="text-rose-600 dark:text-rose-300">
              {t("modals:chet.personal.loadFailed")}
            </p>
          ) : (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-[var(--color-text-secondary)]">
              {beforeText?.trim() ? beforeText : t("modals:chet.personal.empty")}
            </pre>
          )}
        </div>
      </SmoothDisclosure>
    </div>
  );
}
