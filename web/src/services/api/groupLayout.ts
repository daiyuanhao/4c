import { apiJson, clearGroupsReadRequest } from "./base";

/** The Group sidebar's arrangement, kept by the CCCC instance for all its clients. */
export type GroupLayout = { order: string[]; archived: string[] };

export async function saveGroupLayout(update: Partial<GroupLayout> & { only_if_unset?: boolean }) {
  clearGroupsReadRequest();
  try {
    return await apiJson<{ group_layout: GroupLayout }>("/api/v1/group-layout", {
      method: "PUT",
      body: JSON.stringify(update),
    });
  } finally {
    clearGroupsReadRequest();
  }
}
