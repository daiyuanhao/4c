import { useTranslation } from "react-i18next";
import type { Actor } from "../../types";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../ui/dialog";

export function RemoveActorDialog({
  actor,
  onCancel,
  onConfirm,
}: {
  actor: Actor;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation(["actors", "common"]);
  const name = actor.title && actor.title !== actor.id ? `${actor.title} (${actor.id})` : actor.id;
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md gap-4 p-5">
        <DialogTitle className="pr-8">{t("actors:removeAgent")}</DialogTitle>
        <DialogDescription className="overflow-y-auto leading-relaxed text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
          {t(
            actor.external_session_id
              ? "actors:nativeSession.removeConfirm"
              : "actors:removeAgentConfirm",
            { name },
          )}
        </DialogDescription>
        <DialogFooter>
          <Button variant="secondary" onClick={onCancel}>
            {t("common:cancel")}
          </Button>
          <Button variant="destructive" onClick={onConfirm}>
            {t("common:remove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
