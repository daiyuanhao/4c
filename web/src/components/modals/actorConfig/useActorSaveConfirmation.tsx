import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../../../types";
import { actorGenerationIdentity } from "../../../utils/actorIdentity";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "../../ui/dialog";

type Action = "common:save" | "saveAndRestart" | "saveAndApply";
export type ConfirmActorSave = (message: string, action: Action) => Promise<boolean>;

/** Embedded WebViews can silently decline window.confirm. Keep this prompt
 * scoped to the editor visit, including when a preflight finishes late. */
export function useActorSaveConfirmation(groupId: string, actor: Actor | null) {
  const { t } = useTranslation("actors");
  const generation = actor && actorGenerationIdentity(actor);
  const visit = useMemo(
    () => ({ groupId, id: actor?.id, generation }),
    [groupId, actor?.id, generation],
  );
  const active = useRef<typeof visit | null>(null);
  const resolve = useRef<((confirmed: boolean) => void) | null>(null);
  const [prompt, setPrompt] = useState<{ message: string; action: Action } | null>(null);
  const finish = useCallback((confirmed: boolean) => {
    const settle = resolve.current;
    if (!settle) return;
    resolve.current = null;
    setPrompt(null);
    settle(confirmed);
  }, []);

  useLayoutEffect(() => {
    active.current = visit;
    return () => {
      active.current = null;
      finish(false);
    };
  }, [visit, finish]);

  const confirmSave: ConfirmActorSave = (message, action) => {
    if (active.current !== visit || !visit.id || resolve.current) return Promise.resolve(false);
    return new Promise<boolean>((settle) => {
      resolve.current = settle;
      setPrompt({ message, action });
    });
  };

  const saveDialog = prompt && (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    >
      <DialogContent className="max-w-md gap-4 p-5" data-actor-save-confirm>
        <DialogTitle className="pr-8">{t(prompt.action)}</DialogTitle>
        <DialogDescription className="overflow-y-auto whitespace-pre-line leading-relaxed text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
          {prompt.message}
        </DialogDescription>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => finish(false)}>
            {t("common:cancel")}
          </Button>
          <Button type="button" onClick={() => finish(true)}>
            {t("common:confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { confirmSave, saveDialog };
}
