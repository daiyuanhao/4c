import { apiJson } from "./base";
import { chetRoute } from "./chets";

export type ChetFileId = "goals" | "soul" | "memory";

export type ChetFile = {
  file: ChetFileId;
  text: string;
  revision: string;
  /** It seems to hold a credential, so its changes are not recorded until that is gone. */
  has_secret: boolean;
  /** True when the file is still the built-in template or empty; hide template text in UI. */
  is_default?: boolean;
};

export type ChetChangeWithheld = "secret" | "too_long";

export type ChetFileChange = {
  id: string;
  at: string;
  file: ChetFileId;
  /** `refused` was put back: only a member's message could explain it. */
  origin: "user" | "folder" | "upkeep" | "restore" | "refused";
  excerpt: string;
  added: number;
  removed: number;
  /** Why a refused text was not kept, so it cannot be restored. */
  withheld?: ChetChangeWithheld;
  result_id?: string | null;
};

export type ChetReceipt = {
  result_id: string;
  file: ChetFileId;
  excerpt: string;
  added: number;
  removed: number;
  change_id: string;
  undoable: boolean;
};

export type ChetFirstRunState = "pending" | "running" | "done";

export type ChetFirstRunResponse = {
  state: "started" | "running" | "done" | "unavailable";
  input_id: string | null;
};

export type ChetInitGoalSuggestion = { group_id: string; group_title: string; text: string };

export type ChetInitSuggestions = { goals: ChetInitGoalSuggestion[]; memory_draft: string };

export type ChetProactiveSettings = {
  enabled: boolean;
  interval_minutes: number;
  max_nudges: number;
};

export type ChetLookAroundSettings = {
  enabled: boolean;
  interval_hours: number;
  weekdays_only: boolean;
  start_hour: number;
  end_hour: number;
};

export type ChetLookAround = {
  settings: ChetLookAroundSettings;
  checked_at: string | null;
  reports: ChetBriefing[];
};

export type ChetUpkeepSettings = { enabled: boolean; every: "day" | "week"; hour: number };

export type ChetUpkeepLastRun = {
  at: string;
  outcome: "running" | "changed" | "unchanged" | "failed";
};

export type ChetUpkeep = { settings: ChetUpkeepSettings; last_run: ChetUpkeepLastRun | null };

export type ChetBriefingItem = {
  kind:
    | "done"
    | "waiting_for_person"
    | "waiting_for_user"
    | "member_stopped"
    | "no_progress"
    | "not_started";
  group_id: string;
  group_title: string;
  task_id: string;
  title: string;
  member: string;
};

export type ChetBriefing = {
  id: string;
  created_at: string;
  items: ChetBriefingItem[];
  more: number;
};

export type ChetPersonal = {
  files: ChetFile[];
  /** Goals still open. */
  goals: string[];
  /** Newest first. */
  changes: ChetFileChange[];
  /** Changes grouped per result turn for inline receipts under Chet's reply. */
  receipts?: ChetReceipt[];
  first_run?: ChetFirstRunState;
  proactive: ChetProactiveSettings;
  checked_at: string | null;
  /** Oldest first. */
  briefings: ChetBriefing[];
  look_around?: ChetLookAround;
  upkeep?: ChetUpkeep;
};

const route = (path: string, chet?: string) => chetRoute(`/chet/personal${path}`, chet);

export const fetchChetPersonal = (chet?: string) => apiJson<ChetPersonal>(route("", chet));

export const saveChetFile = (file: ChetFileId, text: string, base: string, chet?: string) =>
  apiJson<ChetPersonal>(route(`/files/${file}`, chet), {
    method: "PUT",
    body: JSON.stringify({ text, base_revision: base }),
  });

export const fetchChetChangeText = (id: string, chet?: string) =>
  apiJson<{ text: string }>(route(`/changes/${id}`, chet));

export const restoreChetChange = (id: string, chet?: string) =>
  apiJson<ChetPersonal>(route(`/changes/${id}/restore`, chet), { method: "POST" });

export const saveChetProactive = (settings: ChetProactiveSettings, chet?: string) =>
  apiJson<ChetPersonal>(route("/proactive", chet), {
    method: "PUT",
    body: JSON.stringify(settings),
  });

export const triggerChetFirstRun = (chet?: string) =>
  apiJson<ChetFirstRunResponse>(route("/first-run", chet), { method: "POST" });

export const fetchChetInitSuggestions = (chet?: string) =>
  apiJson<ChetInitSuggestions>(route("/init-suggestions", chet));

export const saveChetLookAround = (settings: ChetLookAroundSettings, chet?: string) =>
  apiJson<ChetPersonal>(route("/look-around", chet), {
    method: "PUT",
    body: JSON.stringify(settings),
  });

export const saveChetUpkeep = (settings: ChetUpkeepSettings, chet?: string) =>
  apiJson<ChetPersonal>(route("/upkeep", chet), { method: "PUT", body: JSON.stringify(settings) });
