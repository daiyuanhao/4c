// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FurtherChet } from "../../services/api/chets";
import { useChetsStore } from "../../stores/useChetsStore";
import { AddChetMemberPanel } from "./AddChetMemberPanel";

const addChetMember = vi.hoisted(() => vi.fn());
vi.mock("../../services/api/actors", async (original) => ({
  ...(await original<object>()),
  addChetMember,
}));
vi.mock("react-i18next", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: { handle?: string }) =>
      values?.handle ? `${values.handle} Chet` : key,
  }),
}));

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const name = () => host.querySelector<HTMLInputElement>("input[maxlength]")!;
const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name(), value);
    name().dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  addChetMember.mockReset();
  onClose.mockReset();
  useChetsStore.setState({ chets: [], refresh: async () => {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <AddChetMemberPanel
        groupId="g_1"
        handle="bob"
        scopes={[]}
        onBusyChange={() => {}}
        onClose={onClose}
      />,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("names a Chet after its person in a shared Group and refuses the bare name", async () => {
  expect(name().value).toBe("bob Chet");
  await type("@chet");
  expect(submit().disabled).toBe(true);
  await type("Bobby");
  expect(submit().disabled).toBe(false);
});

it("stays open with the reason when the host refuses", async () => {
  addChetMember.mockResolvedValue({ ok: false, error: { code: "invalid", message: "No room" } });
  await act(async () => submit().click());
  expect(addChetMember).toHaveBeenCalledWith("g_1", {
    chet: "",
    title: "bob Chet",
    default_scope_key: "",
    // Colleagues are here, so its memory stays home until the user says otherwise.
    memory_when_shared: false,
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(host.textContent).toContain("No room");
});

it("asks for another Chet when the picked one is deleted meanwhile", async () => {
  const ops = { id: "ops", name: "Ops" } as FurtherChet;
  await act(async () => useChetsStore.setState({ chets: [ops] }));
  await act(async () => host.querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes("Ops"),
  )!;
  await act(async () => option.click());
  expect(name().value).toBe("Ops");

  await act(async () => useChetsStore.setState({ chets: [] }));
  await type("Ops");
  expect(submit().disabled).toBe(true);
  expect(host.textContent).toContain("chetMember.gone");
});
