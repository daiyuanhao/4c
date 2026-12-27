// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as api from "../../services/api";
import { useGroupStore } from "../../stores";
import { ChetRelayDialog } from "./ChetRelayDialog";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const source = { id: "chet-row-1", by: "Chet", text: "Ship the fix on Friday" };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let send: ReturnType<typeof vi.spyOn>;
const onClose = vi.fn();

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  onClose.mockReset();
  vi.spyOn(api, "fetchActors").mockResolvedValue({
    ok: true,
    result: { actors: [{ id: "peer-a" }] },
  } as never);
  send = vi.spyOn(api, "sendMessage").mockResolvedValue({ ok: true, result: {} } as never);
  useGroupStore.setState({ groups: [{ group_id: "g-demo", title: "Demo" }] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ChetRelayDialog source={source} onClose={onClose} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useGroupStore.setState({ groups: [] });
  vi.restoreAllMocks();
});

const button = (text: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
async function chooseGroup(label: string) {
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[role="combobox"]')!.click(),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((item) => item.textContent?.includes(label))!
      .click(),
  );
}

it("preselects no group and cannot be confirmed until one is chosen", async () => {
  expect(document.querySelector('button[role="combobox"]')?.textContent).toContain(
    "layout:selectGroup",
  );
  expect(api.fetchActors).not.toHaveBeenCalled();
  expect(button("relay.relay").disabled).toBe(true);
  await click("relay.relay");
  expect(send).not.toHaveBeenCalled();
  await chooseGroup("Demo");
  expect(button("relay.relay").disabled).toBe(false);
});

it("sends only the shown text, as the user, to the confirmed recipients", async () => {
  expect(document.querySelector("[data-relay-source]")?.textContent).toBe("Chet");
  expect(document.body.textContent).toContain(source.text);
  expect(document.body.textContent).not.toContain("relay.subtitle");
  await chooseGroup("Demo");
  await click("@all");
  await click("peer-a");
  expect(send).not.toHaveBeenCalled();
  await click("relay.relay");
  expect(send.mock.calls).toEqual([
    ["g-demo", source.text, ["peer-a"], undefined, "send", expect.any(String)],
  ]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("sends nothing when cancelled after choosing a group", async () => {
  await chooseGroup("Demo");
  await click("common:cancel");
  expect(onClose).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it("stays open on failure and retries the same message under the same ID", async () => {
  await chooseGroup("Demo");
  send.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK_ERROR", message: "x" } });
  await click("relay.relay");
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("sendResultUnknown");
  send.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK_ERROR", message: "x" } });
  await click("relay.relay");
  await click("@foreman");
  await click("relay.relay");
  const ids = send.mock.calls.map((call: unknown[]) => call[5]);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("cannot be sent twice or dismissed while a send is under way", async () => {
  await chooseGroup("Demo");
  let finish!: (value: unknown) => void;
  send.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)) as never);
  const confirm = button("relay.relay");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(send).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => finish({ ok: true, result: {} }));
  expect(onClose).toHaveBeenCalledOnce();
});
