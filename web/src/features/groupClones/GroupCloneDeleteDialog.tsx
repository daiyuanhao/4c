import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";

export interface GroupCloneDeleteDialogProps {
  open: boolean;
  title: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * 已有新对话的工作组分身关闭时的轻量二次确认弹窗。
 * 空白分身不经此框直接秒删；文案诚实表达「删除这个分身和对话」。
 */
export function GroupCloneDeleteDialog({
  open,
  title,
  busy = false,
  onCancel,
  onConfirm,
}: GroupCloneDeleteDialogProps) {
  const { t } = useTranslation(["chat", "common"]);
  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onCancel() : undefined)}>
      <DialogContent
        data-group-clone-delete-dialog=""
        className="w-[min(22rem,calc(100vw-2rem))] rounded-2xl p-5"
      >
        <DialogTitle className="text-base font-semibold text-[var(--color-text-primary)]">
          {t("chat:groupClones.deleteConfirmTitle")}
        </DialogTitle>
        <DialogDescription className="mt-2 text-sm leading-6 text-[var(--color-text-secondary)]">
          {t("chat:groupClones.deleteConfirmBody", { title })}
        </DialogDescription>
        <div className="mt-5 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            data-group-clone-delete-cancel=""
            onClick={onCancel}
          >
            {t("common:cancel")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy}
            data-group-clone-delete-confirm=""
            onClick={onConfirm}
          >
            {busy ? t("chat:groupClones.deleting") : t("chat:groupClones.deleteConfirmAction")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
