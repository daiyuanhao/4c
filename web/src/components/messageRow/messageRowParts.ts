import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useActorDisplayNameMap } from "../../hooks/useActorDisplayName";
import { useGroupStore } from "../../stores";
import type { Actor, LedgerEvent } from "../../types";
import { CHET_NAME, chetGeneration, isChetAnswer, isChetMessage } from "../../utils/chetIdentity";
import { isCrossInstanceInboundMessage } from "../../utils/crossInstanceMessages";
import { getSenderDisplayName, resolveExternalSender } from "../messageBubble/model";

const NO_GROUP_LABELS: Record<string, string> = {};

/**
 * Names in a message row. `nameOf` names a participant by ID: "user" is the reader, "system"
 * the product. `senderOf` names a message's sender as its message head in the chat does, so a
 * copy from another Group, a message from another instance and Chet read the same in both.
 */
export function useMessageRowNames(
  groupId: string,
  actors: Actor[],
  groupLabelById: Record<string, string> = NO_GROUP_LABELS,
): { nameOf: (id: string) => string; senderOf: (event: LedgerEvent) => string } {
  const { t } = useTranslation("chat");
  const displayNameMap = useActorDisplayNameMap(actors);
  const actorById = useMemo(
    () => new Map(actors.map((actor) => [String(actor.id || ""), actor])),
    [actors],
  );
  // Chet's name shows only on a message this Group, as it is now, proves Chet wrote.
  const generation = useGroupStore((state) =>
    state.groupDoc?.group_id === groupId ? chetGeneration(state.groupDoc) : "",
  );
  const nameOf = useCallback(
    (id: string) => {
      if (id === "user") return t("messageAuthorYou");
      if (id === "system") return t("searchSenderSystem");
      return displayNameMap.get(id) || id;
    },
    [displayNameMap, t],
  );
  const senderOf = useCallback(
    (event: LedgerEvent) => {
      const id = String(event.by || "").trim();
      if (!id) return "";
      const data = (event.data ?? {}) as Record<string, unknown>;
      const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      const senderActor = id === "user" || id === "system" ? null : (actorById.get(id) ?? null);
      const isRemoteSource = isCrossInstanceInboundMessage(id, data);
      const isChet = isChetMessage(event, generation);
      const sourceName = text(data.source_user_name);
      const sourceId = text(data.source_user_id);
      const externalSender = resolveExternalSender({
        senderId: id,
        senderActor,
        isRemoteSource,
        isChet,
        sourcePlatform: text(data.source_platform),
        sourceUserName: sourceName,
        sourceUserId: sourceId,
        translate: t,
      });
      if (id === "user" || id === "system") {
        return externalSender.displayName || nameOf(id);
      }
      return getSenderDisplayName({
        senderId: id,
        senderActor,
        senderTitle: isChet
          ? isChetAnswer(event)
            ? t("pendingReply.chetAnswered")
            : CHET_NAME
          : text(data.sender_title),
        remoteSourceName: isRemoteSource
          ? sourceName || sourceId || t("remoteGroupFallback")
          : sourceName,
        externalSenderName: externalSender.displayName,
        groupLabelById,
        displayNameMap,
      });
    },
    [actorById, displayNameMap, generation, groupLabelById, nameOf, t],
  );
  return { nameOf, senderOf };
}

/** The text a one-line message row summarizes: a chat message's text or a notice's fields. */
export function messageRowText(ev: LedgerEvent): string {
  if (ev.kind === "chat.message" && ev.data && typeof ev.data === "object") {
    const d = ev.data as Record<string, unknown>;
    return typeof d.text === "string" ? d.text : "";
  }
  if (ev.kind === "system.notify" && ev.data && typeof ev.data === "object") {
    const d = ev.data as Record<string, unknown>;
    const kind = typeof d.kind === "string" ? d.kind : "info";
    const title = typeof d.title === "string" ? d.title : "";
    const message = typeof d.message === "string" ? d.message : "";
    const targetId = typeof d.target_actor_id === "string" ? d.target_actor_id : "";
    const target = targetId ? ` → ${targetId}` : "";
    return `[${kind}]${target}: ${title}${message ? ` - ${message}` : ""}`;
  }
  return String(ev.kind || "event");
}

/** The stored recipients of a message, as written. */
export function messageRowRecipients(ev: LedgerEvent): string[] {
  if (!ev.data || typeof ev.data !== "object") return [];
  const to = (ev.data as Record<string, unknown>).to;
  return Array.isArray(to)
    ? to.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean)
    : [];
}
