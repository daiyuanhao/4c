import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../components/ui/dialog";
import { deleteChet, type FurtherChet } from "../../services/api/chets";
import { useChetsStore } from "../../stores/useChetsStore";

/** The first Chet is never a FurtherChet. Both entry points confirm the same operation. */
export function ChetDeleteDialog({
  chet,
  onClose,
  onDeleted,
}: {
  chet: FurtherChet;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const { t } = useTranslation(["modals", "common"]);
  const description = useId();
  const pending = useRef(false);
  const [status, setStatus] = useState<"idle" | "deleting" | "failed">("idle");
  const busy = status === "deleting";
  const close = () => {
    if (!pending.current) onClose();
  };
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setStatus("deleting");
    try {
      const result = await deleteChet(chet.id);
      if (!result.ok && result.error.code !== "chet_not_found") {
        setStatus("failed");
        return;
      }
    } catch {
      setStatus("failed");
      return;
    } finally {
      pending.current = false;
    }
    // The shell already closes a deleted workspace, but only if it's still selected.
    useChetsStore.getState().forget(chet.id);
    onClose();
    onDeleted?.();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-w-md gap-4 p-5"
        aria-describedby={description}
        data-chet-delete-dialog
      >
        <DialogTitle className="pr-8 [overflow-wrap:anywhere]">
          {t("chet.manage.deleteConfirm", { name: chet.name })}
        </DialogTitle>
        <DialogDescription id={description} className="min-h-0 overflow-y-auto">
          {t("chet.manage.deleteDetails")}
          <span
            className="mt-2 block select-text font-mono text-xs [overflow-wrap:anywhere]"
            dir="auto"
          >
            {chet.folder}
          </span>
        </DialogDescription>
        {status === "failed" ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {t("chet.manage.deleteFailed")}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={close}
            data-chet-delete-cancel
          >
            {t("common:cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void confirm()}
            data-chet-delete-confirm
          >
            {busy ? t("chet.manage.deleting") : t("common:delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
