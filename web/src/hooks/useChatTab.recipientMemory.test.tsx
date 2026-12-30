// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import { readSharedStatus } from "../features/sharedGroups/sharedGroupApi";
import { useComposerStore, useGroupStore, useUIStore } from "../stores";
import { useChatOutboxStore } from "../stores/chatOutboxStore";
import { useChatTab } from "./useChatTab";
import { ChatMembers } from "../pages/chat/ChatMembers";
import { ComposerRecipientsRow } from "../pages/chat/ComposerRecipientsRow";
import type { Actor } from "../types";

vi.mock("../features/sharedGroups/sharedGroupApi", async (original) => ({
  ...(await original<typeof import("../features/sharedGroups/sharedGroupApi")>()),
  readSharedStatus: vi.fn(),
}));
vi.mock("../services/api", () => ({
  searchChatMessages: vi.fn(async () => ({ ok: true, result: { events: [] } })),
  sendMessage: vi.fn(),
  sendCrossGroupMessage: vi.fn(),
  replyMessage: vi.fn(),
}));
vi.mock("../services/api/groups", () => ({ fetchGroup: vi.fn(async () => ({ ok: false })) }));
vi.mock("./useSlashCommandState", () => ({
  useSlashCommandState: () => ({ items: [], loading: false }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const actors = ["peer-1", "peer-2"].map(
  (id) => ({ id, runtime: "custom", role: "peer", enabled: false }) as Actor,
);
let root: Root;
let host: HTMLDivElement;
let chat: ReturnType<typeof useChatTab>;
function Harness({ members = actors, direct }: { members?: Actor[]; direct?: string }) {
  const selectedGroupId = useGroupStore((s) => s.selectedGroupId);
  chat = useChatTab({
    selectedGroupId,
    selectedGroupRunning: false,
    actors: members,
    directMember: direct ? { id: direct } : null,
    recipientActors: members,
  });
  return (
    <ComposerRecipientsRow
      isDark={false}
      isSmallScreen={false}
      selectedGroupId={selectedGroupId}
      busy=""
      actors={members}
      sharedPeople={chat.sharedPeople}
      sharedAgents={chat.sharedAgents}
      toTokens={chat.toTokens}
      unavailableRecipients={chat.unavailableRecipients}
      onToggleRecipient={chat.toggleRecipient}
      onClearRecipients={chat.clearRecipients}
    />
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  useComposerStore.setState({ ...useComposerStore.getInitialState() });
  useGroupStore.setState({
    selectedGroupId: "g-a",
    groups: [],
    groupDoc: null,
    groupSettings: null,
    groupContext: null,
    chatByGroup: {},
  });
  useUIStore.setState({ chatSessions: {}, busy: "", errorMsg: "" });
  useComposerStore.getState().switchGroup(null, "g-a");
  useComposerStore.getState().setToText("peer-1");
  useComposerStore.getState().setComposerText("first message");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<Harness />);
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  useUIStore.getState().dismissError();
});

describe("composer recipient isolation through actual send callbacks", () => {
  const shared = {
    handle: "bob",
    read_only: false,
    people: [
      { handle: "alice", name: "Alice", removed: false },
      { handle: "bob", name: "Bob", removed: false },
      { handle: "carol", name: "Carol", removed: false },
      { handle: "former", name: "Former", removed: true },
    ],
  };
  const chip = (id: string) =>
    Array.from(host.querySelectorAll("button")).find((button) => button.textContent === id);

  it("shows people as labels and selects their agents without clearing the draft", async () => {
    const header = document.createElement("header");
    const composer = document.createElement("textarea");
    const roster = (
      <ChatMembers
        groupId="g-a"
        actors={[]}
        header={header}
        compact={false}
        canSelect
        selected={[]}
        composer={{ current: composer }}
      />
    );
    const agent = { id: "alice-dev", handle: "alice", title: "Developer", enabled: true };
    const shared_group = {
      ...shared,
      agents: [agent, { ...agent, id: "former-dev", handle: "former" }],
    };
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    try {
      await act(async () => {
        useGroupStore.setState({ groupDoc: { group_id: "g-a" } });
        root.render(roster);
      });
      expect(header.querySelector("button")).toBeNull();
      await act(async () =>
        useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group } }),
      );
      expect(header.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
      expect(host.textContent).not.toContain("former-dev");
      expect(host.textContent).toContain("Alice");
      expect(host.textContent).toContain("Carol");
      expect(host.querySelectorAll("section button")).toHaveLength(1);
      const target = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("alice-dev"),
      );
      await act(async () => target!.click());
      expect(useComposerStore.getState().toText).toBe("alice-dev");
      expect(useComposerStore.getState().composerText).toBe("first message");
      await act(async () =>
        useGroupStore.setState({ groupDoc: { group_id: "g-b", shared_group } }),
      );
      expect(header.querySelector("button")).toBeNull();
      expect(host.querySelector("aside")).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("addresses enabled agents of active shared members without adding local runtime controls", async () => {
    const agent = { handle: "alice", id: "alice-dev", title: "Developer", enabled: true };
    const agents = [
      agent,
      { ...agent, id: "former-dev", handle: "former" },
      { ...agent, id: "alice-off", enabled: false },
    ];
    await act(async () => {
      root.render(<Harness members={[]} />);
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, agents } },
      });
      useComposerStore.getState().setToText("");
    });
    expect(chip("former-dev")).toBeUndefined();
    expect(chip("alice-off")).toBeUndefined();
    await act(async () => chip("alice-dev")!.click());
    expect(chat.toTokens).toEqual(["alice-dev"]);
    vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual(["alice-dev"]);
    await act(async () => useComposerStore.getState().setDestGroupId("g-b"));
    expect(chip("alice-dev")).toBeUndefined();
  });

  it("leaves the default audience unchanged for a typed human mention", async () => {
    await act(async () => {
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
      useComposerStore.getState().setToText("");
      useComposerStore.getState().setComposerText("@user:alice hello");
    });
    vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual([]);
  });

  it("requests fresh receipts only for a newly accepted shared send", async () => {
    const { isWebAdmin, webReadOnly } = useUIStore.getState();
    vi.useFakeTimers();
    try {
      const group = {
        group_id: "g-a",
        handle: "bob",
        shared: true,
        members: shared.people.map((person) => ({ ...person, seq: 1, owner: false })),
      };
      vi.mocked(readSharedStatus).mockResolvedValue({
        ok: true,
        result: { groups: [group], joining: [], addresses: [] },
      });
      await act(async () => {
        useUIStore.setState({ isWebAdmin: true, webReadOnly: false });
        useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
      });
      expect(readSharedStatus).toHaveBeenCalledTimes(1);
      for (const duplicate of [true, false]) {
        const event = {
          id: duplicate ? "existing" : "new",
          kind: "chat.message",
          group_id: "g-a",
          by: "user",
          data: { text: "update", to: ["peer-1"], sg: { author: "bob", seq: duplicate ? 2 : 3 } },
        };
        vi.mocked(api.sendMessage).mockResolvedValueOnce({
          ok: true,
          result: { event, duplicate },
        });
        await act(async () => useComposerStore.getState().setComposerText("update"));
        await act(async () => chat.sendMessage());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
        });
        expect(readSharedStatus).toHaveBeenCalledTimes(duplicate ? 1 : 2);
      }
      expect(api.sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => useUIStore.setState({ isWebAdmin, webReadOnly }));
      vi.useRealTimers();
    }
  });

  function mention(id: string) {
    useComposerStore.setState({
      composerText: "@Demo hello",
      composerAgentMentionTokens: [
        {
          actorId: id,
          token: "@Demo",
          start: 0,
          end: 5,
          scope: "selected",
          addressesRecipient: true,
        },
      ],
    });
  }

  it("addresses a remote agent by ID only in the draft in which it was picked", async () => {
    const agent = { handle: "alice", id: "alice-dev", title: "Demo", enabled: true };
    vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
    await act(async () => {
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, agents: [agent] } },
      });
      useComposerStore.getState().setToText("");
      mention(agent.id);
    });
    expect(chat.toTokens).toEqual([agent.id]);
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual([agent.id]);
    expect(chat.toTokens).toEqual([]);
    expect(useComposerStore.getState().normalToTextByGroup["g-a"]).toBe("");
  });

  it("retains manual selections, including a manually chosen mention target", async () => {
    await act(async () => mention("peer-2"));
    expect(chat.toTokens).toEqual(["peer-1", "peer-2"]);
    await act(async () => chat.setComposerText("another message"));
    expect(chat.toTokens).toEqual(["peer-1"]);
    await act(async () => mention("peer-1"));
    expect(chat.toTokens).toEqual(["peer-1"]);
    await act(async () => chat.setComposerText("another message"));
    expect(chat.toTokens).toEqual(["peer-1"]);
  });

  it("removes a picked recipient on chip deselection or clear without erasing text", async () => {
    await act(async () => mention("peer-2"));
    await act(async () => chat.toggleRecipient("peer-2"));
    expect(chat.toTokens).toEqual(["peer-1"]);
    expect(useComposerStore.getState().composerText).toBe("@Demo hello");
    await act(async () => mention("peer-2"));
    await act(async () => chat.clearRecipients());
    expect(chat.toTokens).toEqual([]);
  });

  it("never carries a selected-group mention into a direct, remote or fixed reply", async () => {
    await act(async () => {
      mention("peer-2");
      root.render(<Harness direct="peer-1" />);
    });
    expect(chat.toTokens).toEqual(["peer-1"]);
    await act(async () => {
      root.render(<Harness />);
      useComposerStore.getState().setDestGroupId("g-b");
    });
    expect(chat.toTokens).toEqual([]);
    await act(async () =>
      useComposerStore
        .getState()
        .setReplyTarget({
          eventId: "m1",
          by: "remote",
          text: "hello",
          crossGroup: { groupId: "g-b", to: ["peer-1"], direction: "outgoing" },
        }),
    );
    expect(chat.toTokens).toEqual([]);
  });

  it("does not keep implicitly addressed agents when explicitly choosing all or Chet", async () => {
    await act(async () => {
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
      mention("peer-2");
    });
    await act(async () => chat.toggleRecipient("@all"));
    expect(chat.toTokens).toEqual(["@all"]);
    await act(async () => chat.toggleRecipient("@all"));
    expect(chat.toTokens).toEqual([]);
    await act(async () => mention("peer-2"));
    await act(async () => chat.toggleRecipient("@chet"));
    expect(chat.toTokens).toEqual(["@chet"]);
    await act(async () => chat.toggleRecipient("@chet"));
    expect(chat.toTokens).toEqual([]);
  });

  it("uses a shared broadcast once, never reusing it for the following conversation", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
    await act(async () => {
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
    });
    await act(async () => chat.toggleRecipient("@all"));
    expect(chat.toTokens).toEqual(["@all"]);
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual(["@all"]);
    expect(chat.toTokens).toEqual([]);
    await act(async () => {
      useComposerStore.getState().setComposerText("Quoted @all stays in the text");
      useComposerStore.setState({ messageMode: "mail" });
    });
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[1].slice(2, 5)).toEqual([[], undefined, "send"]);
  });

  it("previews the server's local default without selecting it or overriding an explicit target", async () => {
    const pending: unknown[] = [];
    vi.mocked(api.sendMessage).mockImplementation(async () => {
      pending.push(useChatOutboxStore.getState().entriesByGroup["g-a"]?.at(-1)?.event.data);
      return { ok: true, result: {} };
    });
    await act(async () => {
      root.render(<Harness members={actors.map((a) => ({ ...a, enabled: true }))} />);
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, local_foreman_id: "peer-2" } },
      });
      useComposerStore.getState().setToText("");
    });
    expect(chat.sharedDefaultRecipient).toBe("peer-2");
    expect(chat.toTokens).toEqual([]);
    await act(async () => chat.sendMessage());
    expect(pending[0]).toMatchObject({ to: ["peer-2"] });
    expect(pending[0]).not.toHaveProperty("group_chat");
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual([]);
    await act(async () => {
      useComposerStore.getState().setComposerText("explicit");
      chat.toggleRecipient("peer-1");
    });
    await act(async () => chat.sendMessage());
    expect(pending[1]).toMatchObject({ to: ["peer-1"] });
    expect(chat.toTokens).toEqual([]);
    // Quoted sends without explicit recipients also preview the local foreman default.
    vi.mocked(readSharedStatus).mockResolvedValue({
      ok: true,
      result: {
        groups: [{ group_id: "g-a", shared: true, wire_group: "g-a" }],
        joining: [],
        addresses: [],
      },
    });
    await act(async () => {
      useComposerStore.getState().setComposerText("quoted follow-up");
      chat.startReply({
        id: "parent-msg",
        by: "user:alice",
        kind: "chat.message",
        data: { to: ["user"], group_chat: true, text: "earlier note" },
      });
    });
    expect(chat.toTokens).toEqual([]);
    await act(async () => chat.sendMessage());
    expect(pending[2]).toMatchObject({ to: ["peer-2"] });
    expect(pending[2]).not.toHaveProperty("group_chat");
  });

  it("restores a failed shared send with its original recipients and draft", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue({
      ok: false,
      error: { code: "network_error", message: "offline" },
    });
    await act(async () => {
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
      useComposerStore.getState().setToText("peer-2");
    });
    await act(async () => chat.sendMessage());
    expect(chat.toTokens).toEqual(["peer-2"]);
    expect(useComposerStore.getState().composerText).toBe("first message");
  });

  it("keeps a legacy person draft from silently going to the local lead", async () => {
    await act(async () => {
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, local_foreman_id: "peer-1" } },
      });
      useComposerStore.getState().setToText("user:alice");
    });
    expect(chip("user:alice")).toBeUndefined();
    expect(chip("user:carol")).toBeUndefined();
    expect(chat.toTokens).toEqual([]);
    expect(chat.unavailableRecipients).toEqual(["user:alice"]);
    await act(async () => chat.sendMessage());
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(useComposerStore.getState().composerText).toBe("first message");
    await act(async () => chat.toggleRecipient("user:alice"));
    expect(chat.unavailableRecipients).toEqual([]);
    await act(async () => chat.toggleRecipient("user:alice"));
    expect(useComposerStore.getState().toText).toBe("");
  });

  it.each([
    ["user:carol", ""],
    ["peer-1", "peer-1"],
    ["user", "@all"],
    ["user", ""],
  ])(
    "keeps the quote without restoring %s / %s after removing the last mention",
    async (by, target) => {
      vi.mocked(readSharedStatus).mockResolvedValue({
        ok: true,
        result: {
          groups: [{ group_id: "g-a", shared: true, wire_group: "g-a" }],
          joining: [],
          addresses: [],
        },
      });
      vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
      await act(async () =>
        useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } }),
      );
      await act(async () =>
        chat.startReply({
          id: "parent",
          by,
          kind: "chat.message",
          data: {
            to: !target
              ? ["user", "user:carol", "user:alice"]
              : by === "user"
                ? [target]
                : ["user"],
            group_chat: !target,
            text: "recent",
            quote_text: "older",
          },
        }),
      );
      expect(chat.toTokens).toEqual(target ? [target] : []);
      if (target) await act(async () => chat.toggleRecipient(target));
      expect(chat.unavailableRecipients).toEqual([]);
      expect(chat.toTokens).toEqual([]);
      expect(chat.replyTarget).toMatchObject({
        by: by === "user" ? "messageAuthorYou" : by,
        eventId: "parent",
        text: "recent",
      });
      expect(useComposerStore.getState().replyTarget?.by).toBe(by);
      await act(async () => chat.sendMessage());
      expect(api.replyMessage).not.toHaveBeenCalled();
      expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith(
        "g-a",
        "first message",
        [],
        undefined,
        "send",
        expect.any(String),
        [],
        undefined,
        { eventId: "parent", text: "recent" },
      );
    },
  );

  it("uses exact shared Agent IDs and never substitutes the foreman or a previous share", async () => {
    const agents = [
      { id: "reviewer", handle: "alice", title: "Review", enabled: true },
      { id: "carol-check", handle: "carol", title: "Review", enabled: true },
      { id: "former-dev", handle: "former", title: "Gone", enabled: true },
      { id: "disabled", handle: "alice", title: "Off", enabled: false },
    ];
    await act(async () =>
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, agents } },
      }),
    );
    const event = (by: string) => ({
      id: "parent",
      kind: "chat.message",
      by,
      data: { text: "context", to: ["user"] },
    });
    vi.mocked(api.replyMessage).mockResolvedValue({ ok: true, result: {} });
    for (const by of ["reviewer", "carol-check"]) {
      await act(async () => {
        useComposerStore.getState().setComposerText("reply");
        chat.startReply(event(by));
      });
      expect(chat.toTokens).toEqual([by]);
      await act(async () => chat.sendMessage());
      expect(vi.mocked(api.replyMessage).mock.lastCall?.[2]).toEqual([by]);
    }
    for (const by of ["former-dev", "disabled", "unknown"]) {
      await act(async () => {
        useComposerStore.getState().setComposerText("stay");
        chat.startReply(event(by));
      });
      expect(chat.unavailableRecipients).toEqual([by]);
      await act(async () => chat.sendMessage());
      expect(useComposerStore.getState().composerText).toBe("stay");
    }
    await act(async () => chat.cancelReply());
    await act(async () =>
      chat.startReply({
        ...event("reviewer"),
        data: { text: "old", sg: { wire_group: "previous" } },
      }),
    );
    expect(chat.replyTarget).toBeNull();
    expect(api.replyMessage).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps the quoted draft when an older service cannot confirm shared chat", async () => {
    vi.mocked(readSharedStatus).mockResolvedValue({
      ok: true,
      result: { groups: [{ group_id: "g-a", shared: true }], joining: [], addresses: [] },
    });
    await act(async () =>
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } }),
    );
    await act(async () =>
      chat.startReply({
        id: "old",
        kind: "chat.message",
        by: "user:alice",
        data: { to: ["user"], text: "hi" },
      }),
    );
    await act(async () => chat.sendMessage());
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(api.replyMessage).not.toHaveBeenCalled();
    expect(useComposerStore.getState()).toMatchObject({
      composerText: "first message",
      toText: "",
      replyTarget: { eventId: "old" },
    });
  });

  it("quotes human authors and old person-only audiences without selecting anyone", async () => {
    await act(async () =>
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, local_foreman_id: "peer-1" } },
      }),
    );
    for (const by of ["user:alice", "user:former", "user"]) {
      await act(async () =>
        chat.startReply({
          id: "evt_shared",
          by,
          kind: "chat.message",
          data: { to: [by === "user" ? "user:alice" : "peer-1"], text: "hello" },
        }),
      );
      expect(chat.toTokens).toEqual([]);
      expect(chat.unavailableRecipients).toEqual([]);
      expect(chat.replyTarget).toMatchObject({ eventId: "evt_shared", text: "hello" });
    }
  });

  it("does not offer people on read-only replicas or in another Group", async () => {
    await act(async () =>
      useGroupStore.setState({
        groupDoc: { group_id: "g-a", shared_group: { ...shared, read_only: true } },
      }),
    );
    expect(chat.sharedPeople).toEqual([]);
    await act(async () => {
      useGroupStore.setState({ groupDoc: { group_id: "g-a", shared_group: shared } });
      useComposerStore.getState().setDestGroupId("g-b");
    });
    expect(chat.sharedPeople).toEqual([]);
  });

  it("keeps a rejected Chet selector and shows the host's ambiguity error", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue({
      ok: false,
      error: { code: "invalid_recipient", message: "Chet conflicts with member chet" },
    });
    await act(async () => chat.toggleRecipient("@chet"));
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual(["@chet"]);
    expect(useUIStore.getState().errorMsg).toContain("Chet conflicts with member chet");
    expect(useComposerStore.getState()).toMatchObject({
      toText: "@chet",
      composerText: "first message",
    });
  });

  it("does not turn a stale cross-Group Chet target into the default recipient", async () => {
    vi.mocked(api.sendCrossGroupMessage).mockResolvedValue({
      ok: false,
      error: { code: "chet_cross_group_unsupported", message: "Address Chet in this Group" },
    });
    await act(async () => {
      useComposerStore.getState().setDestGroupId("g-b");
      useComposerStore.getState().setToText("@chet");
    });
    expect(chat.toTokens).toEqual(["@chet"]);
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage)).not.toHaveBeenCalled();
    expect(vi.mocked(api.sendCrossGroupMessage).mock.calls[0].slice(0, 4)).toEqual([
      "g-a",
      "g-b",
      "first message",
      ["@chet"],
    ]);
    expect(useUIStore.getState().errorMsg).toContain("Address Chet in this Group");
  });
});

describe("sending to a stopped member from its own conversation", () => {
  const response = {
    ok: true as const,
    result: {
      event: {
        id: "wake-event",
        kind: "chat.message",
        group_id: "g-a",
        by: "user",
        data: { to: ["peer-2"], text: "first message", message_mode: "send" },
      },
    },
  };
  const open = async (id: string, running = false) => {
    const members = actors.map((actor) => ({
      ...actor,
      runtime: "codex",
      running,
      enabled: running,
    }));
    await act(async () => root.render(<Harness members={members} direct={id} />));
  };

  it("addresses the locked member once, shows a wake only on acceptance, then clears it on start", async () => {
    await open("peer-2");
    expect(chat.directMemberWake).toBe("stopped");
    expect(api.sendMessage).not.toHaveBeenCalled();
    vi.mocked(api.sendMessage).mockResolvedValue(response);
    await act(async () => {
      await Promise.all([chat.sendMessage(), chat.sendMessage()]);
    });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.sendMessage).mock.calls[0].slice(0, 5)).toEqual([
      "g-a",
      "first message",
      ["peer-2"],
      undefined,
      "send",
    ]);
    expect(chat.directMemberWake).toBe("waking");
    await open("peer-2", true);
    expect(chat.directMemberWake).toBeNull();
    await open("peer-2");
    expect(chat.directMemberWake).toBe("stopped");
  });

  it("does not carry a pending wake to a different member", async () => {
    await open("peer-2");
    vi.mocked(api.sendMessage).mockResolvedValue(response);
    await act(async () => chat.sendMessage());
    expect(chat.directMemberWake).toBe("waking");
    await open("peer-1");
    expect(chat.directMemberWake).toBe("stopped");
    await open("peer-2");
    expect(chat.directMemberWake).toBe("stopped");
  });

  it("keeps the draft on failure and does not announce a wake on replay", async () => {
    await open("peer-2");
    vi.mocked(api.sendMessage).mockResolvedValueOnce({
      ok: false,
      error: { code: "network_error", message: "offline" },
    });
    await act(async () => chat.sendMessage());
    expect(chat.directMemberWake).toBe("stopped");
    expect(useComposerStore.getState().composerText).toBe("first message");
    vi.mocked(api.sendMessage).mockResolvedValueOnce({
      ...response,
      result: { ...response.result, duplicate: true },
    });
    await act(async () => chat.sendMessage());
    expect(chat.directMemberWake).toBe("stopped");
    const [first, retry] = vi.mocked(api.sendMessage).mock.calls;
    expect(first[5]).toBeTruthy();
    expect(retry[5]).toBe(first[5]);
  });

  it("does not report a wake for a canceled upload", async () => {
    await open("peer-2");
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    try {
      vi.mocked(api.sendMessage).mockImplementationOnce(
        (_group, _text, _to, _files, _mode, _id, _refs, signal) =>
          new Promise((resolve) =>
            signal?.addEventListener("abort", () =>
              resolve({ ok: false, error: { code: "aborted", message: "cancelled" } }),
            ),
          ),
      );
      const file = new File(["demo"], "test.txt");
      await act(async () => useComposerStore.getState().setComposerFiles([file]));
      let pending!: Promise<void>;
      await act(async () => {
        pending = chat.sendMessage();
        await Promise.resolve();
      });
      expect(chat.uploadInFlight).toBe(true);
      expect(chat.directMemberWake).toBe("stopped");
      await act(async () => {
        chat.stopUploadWaiting();
        await pending;
      });
      expect(chat.directMemberWake).toBe("stopped");
      expect(useComposerStore.getState().composerFiles).toEqual([file]);
    } finally {
      create.mockRestore();
      revoke.mockRestore();
    }
  });

  it("rechecks a delayed startup once and never resends the message", async () => {
    await open("peer-2");
    const original = useGroupStore.getState().refreshActors;
    const refreshActors = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      useGroupStore.setState({ refreshActors });
      vi.mocked(api.sendMessage).mockResolvedValue(response);
      await act(async () => chat.sendMessage());
      expect(chat.directMemberWake).toBe("waking");
      await act(async () => vi.advanceTimersByTimeAsync(5100));
      expect(refreshActors).toHaveBeenCalledExactlyOnceWith("g-a");
      expect(chat.directMemberWake).toBe("stopped");
      await act(async () => vi.advanceTimersByTimeAsync(5100));
      expect(refreshActors).toHaveBeenCalledTimes(1);
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      useGroupStore.setState({ refreshActors: original });
      vi.useRealTimers();
    }
  });
});
