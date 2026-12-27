import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { RelayMessageModal, type RelayTextSource } from "../../components/modals/RelayMessageModal";
import * as api from "../../services/api";
import { useGroupStore } from "../../stores";
import type { Actor } from "../../types";
import { formatSendMessageError } from "../../utils/chatSend";
import { newClientId } from "../../utils/clientId";

const NO_ACTORS: Actor[] = [];

/**
 * Sends one Chet message's text to a Group as the user's own message, once they confirm. A Chet
 * chat is no Group, so nothing links back to it: only the text on screen and the note are sent.
 */
export function ChetRelayDialog({
  source,
  onClose,
}: {
  source: RelayTextSource;
  onClose: () => void;
}) {
  const { t } = useTranslation("chat");
  const groups = useGroupStore((state) => state.groups);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  // The host replays a repeated ID, so an unchanged retry cannot post twice and a changed one
  // needs its own.
  const attemptRef = useRef({ key: "", clientId: "" });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async (groupId: string, to: string[], note: string) => {
    if (sendingRef.current) return;
    const text = [note.trim(), source.text.trim()].filter(Boolean).join("\n\n");
    if (!groupId || !text) return;
    const key = JSON.stringify([source.id, groupId, to, text]);
    if (attemptRef.current.key !== key) attemptRef.current = { key, clientId: newClientId() };
    sendingRef.current = true;
    setBusy(true);
    setError("");
    try {
      const resp = await api.sendMessage(
        groupId,
        text,
        to,
        undefined,
        "send",
        attemptRef.current.clientId,
      );
      if (!mountedRef.current) return;
      if (resp.ok) onClose();
      else setError(formatSendMessageError({ ...resp.error, t }));
    } catch {
      if (mountedRef.current) setError(t("sendResultUnknown"));
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return createPortal(
    <RelayMessageModal
      isOpen
      busy={busy}
      srcGroupId=""
      srcEvent={null}
      srcActors={NO_ACTORS}
      textSource={source}
      error={error}
      groups={groups}
      onCancel={() => {
        // A message already on its way cannot be taken back; wait for its result.
        if (!sendingRef.current) onClose();
      }}
      onSubmit={(groupId, to, note) => void submit(groupId, to, note)}
    />,
    document.body,
  );
}
