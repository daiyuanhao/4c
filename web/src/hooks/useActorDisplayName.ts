import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../types";
import { CHET_NAME, CHET_PRINCIPAL } from "../utils/chetIdentity";
import { sharedGroupDisplayNames, type SharedDisplayGroup } from "../utils/memberDisplayNames";

/** Keep member display names stable across message updates without attaching IDs. */
export function useActorDisplayNameMap(
  actors: readonly Pick<Actor, "id" | "title" | "role">[],
  shared?: SharedDisplayGroup | null,
): Map<string, string> {
  const { t } = useTranslation("actors");
  const role = t("foreman", { defaultValue: "Foreman" });
  return useMemo(() => {
    const names = sharedGroupDisplayNames(actors, shared);
    // A title may equal a different member's address. Disambiguate the
    // foreman only in the display map; selections still carry exact IDs.
    const id =
      actors.find((actor) => actor.role === "foreman")?.id ??
      shared?.agents?.find((agent) => agent.foreman)?.id;
    const name = id && names.get(id);
    if (id && name) {
      for (const [other, label] of names) {
        if (other !== id && label.toLowerCase() === name.toLowerCase()) {
          names.set(id, `${name} · ${role}`);
          break;
        }
      }
    }
    return names;
  }, [actors, shared, role]);
}

/**
 * Get display name for a recipient token.
 * Special tokens (@all, @foreman, @peers, user) are returned as-is; Chet's stored
 * identity reads as its name.
 */
export function getRecipientDisplayName(
  token: string,
  displayNameMap: Map<string, string>,
): string {
  if (token === CHET_PRINCIPAL) return CHET_NAME;
  if (token.startsWith("@") || token === "user") {
    return token;
  }
  return displayNameMap.get(token) || token;
}
