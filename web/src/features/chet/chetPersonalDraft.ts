import type { ChetFile, ChetFileId } from "../../services/api/chetPersonal";

/** An unsaved text and the revision it started from. */
export type Draft = { text: string; base: string };
export type ChetDrafts = Partial<Record<ChetFileId, Draft>>;

/** Legacy fallback when connected to an older daemon that omits `file.is_default`. */
const LEGACY_UNTOUCHED_SOUL =
  /^# .+\n\nDescribe .+ here: what it is for, how it talks, and what it must never do\.\s*$/;

export function isDefaultTemplateFile(file: ChetFile): boolean {
  if (typeof file.is_default === "boolean") return file.is_default;
  return file.file === "soul" && LEGACY_UNTOUCHED_SOUL.test(file.text);
}

export function isPersonalDraftDirty(
  file: ChetFile | undefined,
  draft: Draft | undefined,
): boolean {
  return (
    draft !== undefined && (!file || draft.text !== (isDefaultTemplateFile(file) ? "" : file.text))
  );
}
