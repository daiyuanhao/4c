import { expect, it } from "vite-plus/test";
import { memberWakeOnSend } from "./useDirectMemberWake";

it("offers wake only when the member is known stopped and auto-start is supported", () => {
  const stopped = { id: "one", running: false, runtime: "codex" };
  expect(memberWakeOnSend(stopped)).toBe("stopped");
  expect(memberWakeOnSend({ id: "one", runtime: "claude", enabled: false })).toBe("stopped");
  expect(
    memberWakeOnSend({ ...stopped, runtime: "deepseek", runtime_manual_start_required: true }),
  ).toBe("manual");
  expect(memberWakeOnSend({ ...stopped, running: true })).toBeNull();
  expect(memberWakeOnSend({ id: "one" })).toBeNull();
  expect(memberWakeOnSend(undefined)).toBeNull();
  expect(memberWakeOnSend({ ...stopped, runtime_confirmation_paused: true })).toBeNull();
  expect(memberWakeOnSend({ ...stopped, runtime_observation_error: "unknown" })).toBeNull();
  expect(memberWakeOnSend({ ...stopped, runtime_retired: true })).toBeNull();
  expect(memberWakeOnSend({ ...stopped, external_session_id: "external" })).toBeNull();
  expect(
    memberWakeOnSend({ ...stopped, runtime_session_refused_reason: "resume_settings" }),
  ).toBeNull();
});
