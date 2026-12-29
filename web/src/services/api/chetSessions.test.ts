import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { chetSessionRoute, MAIN_CHET_SESSION_ID } from "./chets";
import {
  createChetSession,
  fetchChetSessions,
  isChetSessionWorking,
  updateChetSession,
} from "./chetSessions";

const apiJsonMock = vi.hoisted(() => vi.fn());

vi.mock("./base", () => ({
  apiJson: apiJsonMock,
  apiForm: vi.fn(),
  withAuthToken: (url: string) => url,
}));

const sampleStatus = {
  generation: null,
  preparing: [],
  queued: [],
  working: [],
  history_write_failed: false,
  start_problem: null,
  owner_busy: false,
  manually_stopped: false,
  restart_required: false,
};

beforeEach(() => {
  apiJsonMock.mockReset();
});

describe("chetSessionRoute", () => {
  it("routes main or omitted sessionId to legacy paths and non-main sessions to scoped paths", () => {
    expect(chetSessionRoute("/chet/history")).toBe("/api/v1/chet/history");
    expect(chetSessionRoute("/chet/history", undefined, MAIN_CHET_SESSION_ID)).toBe(
      "/api/v1/chet/history",
    );
    expect(chetSessionRoute("/chet/history", "ops", MAIN_CHET_SESSION_ID)).toBe(
      "/api/v1/chets/ops/chet/history",
    );
    expect(chetSessionRoute("/chet/history", undefined, "s-2")).toBe(
      "/api/v1/chet/sessions/s-2/chet/history",
    );
    expect(chetSessionRoute("/codex_voice/calls/active", "ops", "s-2")).toBe(
      "/api/v1/chets/ops/chet/sessions/s-2/codex_voice/calls/active",
    );
  });
});

describe("chetSessions API", () => {
  it("parses session list and detects active working state", async () => {
    apiJsonMock.mockResolvedValueOnce({
      ok: true,
      result: {
        sessions: [
          {
            id: "main",
            title: "",
            created_at: "2026-12-29T00:00:00Z",
            archived: false,
            branched_from: null,
            latest_result_id: "res-1",
            status: sampleStatus,
          },
          {
            id: "s-branch",
            title: "分支排查",
            created_at: "2026-12-29T00:10:00Z",
            archived: false,
            branched_from: { session_id: "main", record_id: "rec-9" },
            latest_result_id: null,
            status: { ...sampleStatus, working: ["in-1"] },
          },
        ],
      },
    });

    const resp = await fetchChetSessions("ops");
    expect(apiJsonMock).toHaveBeenCalledWith("/api/v1/chets/ops/chet/sessions", {
      signal: undefined,
    });
    expect(resp.ok).toBe(true);
    if (!resp.ok) return;
    expect(resp.result).toHaveLength(2);
    expect(isChetSessionWorking(resp.result[0])).toBe(false);
    expect(isChetSessionWorking(resp.result[1])).toBe(true);
    expect(resp.result[1].branched_from).toEqual({ session_id: "main", record_id: "rec-9" });
  });

  it("posts client UUID and branch_from on createChetSession and patches on updateChetSession", async () => {
    const created = {
      id: "uuid-1",
      title: "",
      created_at: "2026-12-29T00:20:00Z",
      archived: false,
      branched_from: { session_id: "main", record_id: "rec-3" },
      latest_result_id: null,
      status: sampleStatus,
    };
    apiJsonMock.mockResolvedValueOnce({ ok: true, result: { session: created } });
    const createResp = await createChetSession({
      id: "uuid-1",
      branch_from: { session_id: "main", record_id: "rec-3" },
    });
    expect(createResp.ok).toBe(true);
    expect(apiJsonMock).toHaveBeenCalledWith("/api/v1/chet/sessions", {
      method: "POST",
      body: JSON.stringify({
        id: "uuid-1",
        branch_from: { session_id: "main", record_id: "rec-3" },
      }),
    });

    apiJsonMock.mockResolvedValueOnce({
      ok: true,
      result: { session: { ...created, title: "重构讨论", archived: true } },
    });
    const patchResp = await updateChetSession("uuid-1", { title: "重构讨论", archived: true });
    expect(patchResp.ok).toBe(true);
    expect(apiJsonMock).toHaveBeenLastCalledWith("/api/v1/chet/sessions/uuid-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "重构讨论", archived: true }),
    });
  });
});
