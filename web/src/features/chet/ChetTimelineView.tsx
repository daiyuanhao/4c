import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/ui/button";
import { useUpdateDisclosure } from "../../components/timelineUpdates/useUpdateDisclosure";
import type { ToggleUpdate } from "../../components/timelineUpdates/UpdateFold";
import {
  groupUpdates,
  updateDetailKey,
  updateFoldKey,
  updateGroupKey,
} from "../../utils/timelineUpdates";
import { useUIStore } from "../../stores";
import type { ChetLiveTurn } from "../../services/api/chet";
import type { ChetOpenedSession } from "../../services/api/chetSessions";
import type { ChetBriefing, ChetFileId, ChetReceipt } from "../../services/api/chetPersonal";
import { classNames } from "../../utils/classNames";
import type { VoiceConversationTurn } from "../codexVoice/codexVoiceProtocol";
import { ChetBriefingLines } from "./ChetBriefingLines";
import { ChetProgressUpdates, GroupProgressLine } from "./ChetProgressUpdates";
import { ChetOpenedSessionCard, type ChetOpenedSessions } from "./ChetOpenedSessionCard";
import { useChetAssistantAvatar, useChetName } from "./chetScope";
import { ActorAvatar } from "../../components/ActorAvatar";
import { ChetHead } from "./ChetHead";
import type { ChetAvatarBehavior } from "./chetAvatarBehavior";
import type {
  ChetProgressItem,
  ChetRequestItem,
  ChetTimelineItem,
  ChetTranscriptItem,
} from "./chetTimeline";
import { answerGroupId, liveTurnOwnerInputId } from "./chetTimeline";
import {
  ChetBlock,
  RequestEntry,
  Time,
  TranscriptEntry,
  VoiceMark,
  VoiceRun,
  type ChetRequestActions,
  type OpenGroupMessage,
} from "./ChetTimelineRows";
import type { ChetSaveError } from "./useChetPersonal";

export type { ChetRequestActions };

type TimelineBriefingEntry = { briefing: ChetBriefing; kind: "proactive" | "look_around" };

type TimelineRow =
  | { kind: "entry"; item: ChetTimelineItem }
  | { kind: "voice"; turns: ChetTranscriptItem[] }
  | { kind: "briefing"; entry: TimelineBriefingEntry }
  | { kind: "opened"; session: ChetOpenedSession };

function progressKey({ input, message }: ChetProgressItem): string | undefined {
  if (
    message?.status !== "available" ||
    message.reply_requested ||
    message.copy ||
    (message.message_mode && message.message_mode !== "send")
  )
    return;
  return updateGroupKey(
    "progress",
    [input.group_id, input.group_generation],
    message.task_ids ?? [],
    message.text,
  );
}

/** Groups each run of Chet's adjacent voice turns from one call into a single row. */
function timelineRows(items: readonly ChetTimelineItem[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const item of items) {
    const previous = rows[rows.length - 1];
    if (item.kind !== "transcript" || item.role !== "assistant") {
      rows.push({ kind: "entry", item });
    } else if (previous?.kind === "voice" && previous.turns[0].callId === item.callId) {
      previous.turns.push(item);
    } else {
      rows.push({ kind: "voice", turns: [item] });
    }
  }
  return rows;
}

const rowTime = (row: TimelineRow) =>
  Date.parse(
    row.kind === "entry"
      ? row.item.createdAt
      : row.kind === "voice"
        ? row.turns[0].createdAt
        : row.kind === "briefing"
          ? row.entry.briefing.created_at
          : // A result arrives where the conversation is by then.
            (row.session.ended_at ?? row.session.created_at),
  );

/** Puts each report and opened session after the last entry older than it; one older than the loaded page waits. */
function withDated(
  rows: readonly TimelineRow[],
  dated: readonly TimelineRow[],
  hasOlder: boolean,
): TimelineRow[] {
  const all = [...rows];
  for (const row of dated) {
    const at = rowTime(row);
    let place = all.length;
    while (place > 0 && !(rowTime(all[place - 1]) <= at)) place -= 1;
    if (place > 0 || !hasOlder) all.splice(place, 0, row);
  }
  return all;
}

const NO_BRIEFINGS: readonly ChetBriefing[] = [];
const NO_RECEIPTS: readonly ChetReceipt[] = [];
/** 按 (chet, session) 记忆各 Tab 的滚动位置，切换会话后再切回原地接续阅读。 */
const timelineScrollPositions = new Map<string, { top: number; follow: boolean }>();

/**
 * 与工作组消息流共享同一套 `.chat-reading-width` + `.lcd-row` 设计语言的 Chet 对话时间线。
 * 保留自动贴底跟随与向上加载历史时的阅读锚点稳定。
 */
export function ChetTimeline({
  items,
  briefings = NO_BRIEFINGS,
  lookAroundReports = NO_BRIEFINGS,
  receipts = NO_RECEIPTS,
  receiptBusy = false,
  onRestoreReceipt,
  onOpenPersonalTab,
  opened,
  liveTurns,
  liveCallId = null,
  liveTurn = null,
  emptyMascotBehavior,
  loaded,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  isDark,
  actions,
  notices,
  branchHeader,
  scrollKey,
  onOpenGroup,
  onOpenGroupMessage,
  onBringToTerminal,
}: {
  items: readonly ChetTimelineItem[];
  briefings?: readonly ChetBriefing[];
  lookAroundReports?: readonly ChetBriefing[];
  receipts?: readonly ChetReceipt[];
  receiptBusy?: boolean;
  onRestoreReceipt?: (changeId: string) => Promise<ChetSaveError>;
  onOpenPersonalTab?: (tab: ChetFileId) => void;
  /** 只有第一个 Chet 的主会话会有。 */
  opened?: ChetOpenedSessions;
  liveTurns: readonly VoiceConversationTurn[];
  liveCallId?: string | null;
  liveTurn?: ChetLiveTurn | null;
  /** 空态 120px 毛绒主视觉的实时语音/工作/休眠行为态。 */
  emptyMascotBehavior?: ChetAvatarBehavior;
  loaded: boolean;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder(targetId?: string): void | Promise<void>;
  isDark: boolean;
  actions: ChetRequestActions;
  notices?: ReactNode;
  branchHeader?: ReactNode;
  scrollKey?: string;
  onOpenGroup?: (groupId: string) => void;
  onOpenGroupMessage?: OpenGroupMessage;
  onBringToTerminal?: (command: string, groupId: string | null) => void;
}) {
  const { t } = useTranslation("modals");
  const chetName = useChetName();
  const assistantAvatar = useChetAssistantAvatar();
  const [turnChoices, setTurnChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const savedScroll = scrollKey ? timelineScrollPositions.get(scrollKey) : undefined;
  const followRef = useRef(savedScroll ? savedScroll.follow : true);
  const restoredScrollKeyRef = useRef<string | null>(null);
  const { choices, setOpen } = useUpdateDisclosure(() => {
    const list = scrollRef.current;
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 2)
      followRef.current = true;
  });
  const anchorRef = useRef<{
    height: number;
    top: number;
    firstId: string | undefined;
    knownIds: Set<string>;
  } | null>(null);
  const firstId = items[0]?.id;
  const liveOwnerId = liveTurnOwnerInputId(items, liveTurn);
  const allBriefings: TimelineBriefingEntry[] = [
    ...briefings.map((briefing) => ({ briefing, kind: "proactive" as const })),
    ...lookAroundReports.map((briefing) => ({ briefing, kind: "look_around" as const })),
  ];
  const dated: TimelineRow[] = [
    ...allBriefings.map((entry) => ({ kind: "briefing" as const, entry })),
    ...(opened?.items ?? []).map((session) => ({ kind: "opened" as const, session })),
  ];
  const openedKey = opened?.items.map((item) => `${item.id}:${item.state}`).join(",") ?? "";
  const contentKey = `${items.length}:${items[items.length - 1]?.id || ""}:${
    items[items.length - 1]?.kind === "request"
      ? (items[items.length - 1] as ChetRequestItem).state
      : ""
  }:${liveTurn ? `${liveTurn.turn_id}:${liveTurn.revision}` : ""}:${liveTurns.map((turn) => turn.text.length).join(",")}:${briefings[briefings.length - 1]?.id || ""}:${lookAroundReports[lookAroundReports.length - 1]?.id || ""}:${receipts.length}:${openedKey}`;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const anchor = anchorRef.current;
    if (anchor) {
      const firstIndex = items.findIndex((item) => item.id === anchor.firstId);
      if (
        firstIndex > 0 &&
        items.slice(0, firstIndex).some((item) => !anchor.knownIds.has(item.id))
      ) {
        element.scrollTop = anchor.top + (element.scrollHeight - anchor.height);
        anchorRef.current = null;
      } else {
        anchor.height = element.scrollHeight;
        anchor.top = element.scrollTop;
        for (const item of items) anchor.knownIds.add(item.id);
      }
      return;
    }
    if (scrollKey && loaded && restoredScrollKeyRef.current !== scrollKey) {
      restoredScrollKeyRef.current = scrollKey;
      const saved = timelineScrollPositions.get(scrollKey);
      if (saved && !saved.follow) {
        followRef.current = false;
        element.scrollTop = saved.top;
        return;
      }
    }
    if (followRef.current) element.scrollTop = element.scrollHeight;
  }, [contentKey, firstId, items, loaded, scrollKey]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (anchorRef.current || !followRef.current) return;
      element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const loadOlder = () => {
    const element = scrollRef.current;
    const anchor = element
      ? {
          height: element.scrollHeight,
          top: element.scrollTop,
          firstId,
          knownIds: new Set(items.map((item) => item.id)),
        }
      : null;
    anchorRef.current = anchor;
    const clearUnapplied = () =>
      requestAnimationFrame(() => {
        if (anchorRef.current === anchor) anchorRef.current = null;
      });
    try {
      void Promise.resolve(onLoadOlder()).then(clearUnapplied, clearUnapplied);
    } catch (error) {
      anchorRef.current = null;
      throw error;
    }
  };

  const [jump, setJump] = useState<{ id: string; requested?: boolean } | null>(null);
  // Place briefings first: they interrupt a run just like a reply or a voice turn.
  const rows = groupUpdates(
    loaded ? withDated(timelineRows(items), dated, hasOlder) : [],
    (row) => (row.kind === "entry" && row.item.kind === "progress" ? row.item : undefined),
    (updates: ChetProgressItem[]) => [
      {
        kind: "updates" as const,
        updates,
        foldKey: updateFoldKey(
          updates.map((item) => item.id),
          choices,
        ),
      },
    ],
    progressKey,
  );
  const toggleUpdate: ToggleUpdate = (key, open) => {
    if (open) followRef.current = false;
    setOpen(key, open);
  };
  useLayoutEffect(() => {
    const list = scrollRef.current;
    if (!jump || !list || loadingOlder) return;
    for (const row of rows) {
      if (row.kind !== "updates" || !row.updates.some((item) => item.id === jump.id)) continue;
      const detail = updateDetailKey(jump.id);
      if (!choices.get(row.foldKey) || !choices.get(detail)) {
        followRef.current = false;
        setOpen(row.foldKey, true);
        setOpen(detail, true);
        return;
      }
      break;
    }
    const target = Array.from(
      list.querySelectorAll<HTMLElement>(
        "[data-chet-input-id], [data-chet-answer][data-chet-result-ids]",
      ),
    ).find(
      (node) =>
        node.dataset.chetInputId === jump.id ||
        node.dataset.chetResultIds?.split(" ").includes(jump.id),
    );
    if (!target && hasOlder && !jump.requested) {
      setJump({ ...jump, requested: true });
      void onLoadOlder(jump.id);
      return;
    }
    setJump(null);
    if (!target) {
      useUIStore.getState().showError(t("chat:replyTargetNotLoaded"));
      return;
    }
    anchorRef.current = null;
    followRef.current = false;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center", inline: "nearest" });
    target.classList.add("lcd-row-highlighted");
    window.setTimeout(() => target.classList.remove("lcd-row-highlighted"), 1600);
  }, [jump, hasOlder, loadingOlder, onLoadOlder, t, rows, choices, setOpen]);

  const empty = loaded && !items.length && !liveTurns.length && !dated.length;
  let speakingRow = -1;
  let latestSeq = -Infinity;
  rows.forEach((row, index) => {
    if (!liveCallId || row.kind !== "voice" || row.turns[0].callId !== liveCallId) return;
    for (const turn of row.turns) {
      if (turn.seq >= latestSeq) {
        latestSeq = turn.seq;
        speakingRow = index;
      }
    }
  });

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-3 pt-4 pb-5 sm:px-6"
      style={{ position: "relative" }}
      data-chet-timeline
      data-message-column
      onScroll={(event) => {
        const element = event.currentTarget;
        const atBottom = element.scrollHeight - element.clientHeight - element.scrollTop < 80;
        followRef.current = atBottom;
        if (scrollKey) {
          timelineScrollPositions.set(scrollKey, { top: element.scrollTop, follow: atBottom });
        }
        if (anchorRef.current) anchorRef.current.top = element.scrollTop;
      }}
    >
      <div className="chat-reading-width flex flex-col gap-3">
        {branchHeader}
        {notices}
        {hasOlder ? (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-lcd-key
              disabled={loadingOlder}
              onClick={loadOlder}
            >
              {t("chet.loadOlder")}
            </Button>
          </div>
        ) : null}
        {!loaded ? (
          <p className="py-10 text-center text-sm text-[var(--color-text-muted)]" role="status">
            {t("chet.loading")}
          </p>
        ) : null}
        {empty ? (
          <div className="flex flex-col items-center py-12 text-center">
            <div className="mb-5 flex items-center justify-center" data-chet-empty-mascot>
              {assistantAvatar ? (
                <ActorAvatar
                  avatarUrl={assistantAvatar.avatarUrl}
                  avatarBadge={assistantAvatar.avatarBadge}
                  chetId={assistantAvatar.chetId}
                  runtime={assistantAvatar.runtime}
                  title={assistantAvatar.title || chetName}
                  isDark={isDark}
                  sizeClassName="h-16 w-16"
                  textClassName="text-xl"
                />
              ) : (
                <ChetHead
                  size={120}
                  variant="plush"
                  state={emptyMascotBehavior?.state}
                  expression={emptyMascotBehavior?.expression}
                  level={emptyMascotBehavior?.level}
                  liveVoiceLevel
                  working={emptyMascotBehavior?.working}
                  follow
                  brush
                  interactive
                />
              )}
            </div>
            <p className="text-base font-semibold text-[var(--color-text-primary)]">
              {t("chet.emptyTitle", { name: chetName })}
            </p>
            <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-balance text-[var(--color-text-muted)]">
              {assistantAvatar?.emptyHint || t("chet.emptyHint")}
            </p>
          </div>
        ) : null}
        {rows.map((row, index) => {
          if (row.kind === "updates") {
            return (
              <ChetProgressUpdates
                key={row.foldKey}
                updates={row.updates}
                foldKey={row.foldKey}
                choices={choices}
                onToggle={toggleUpdate}
                onOpen={onOpenGroupMessage}
              />
            );
          }
          if (row.kind === "briefing") {
            const { briefing, kind } = row.entry;
            return (
              <ChetBlock
                key={`${kind}:${briefing.id}`}
                meta={
                  <>
                    <span className="lcd-row-name">{chetName}</span>
                    <span className="text-[var(--color-text-tertiary)]">
                      {t(
                        kind === "look_around"
                          ? "chet.personal.lookAroundBriefing"
                          : "chet.personal.briefing",
                      )}
                    </span>
                    <Time value={briefing.created_at} />
                  </>
                }
              >
                <ChetBriefingLines briefing={briefing} onOpenGroup={onOpenGroup} />
              </ChetBlock>
            );
          }
          if (row.kind === "opened") {
            const { session } = row;
            return (
              <ChetBlock
                key={`opened:${session.id}`}
                meta={
                  <>
                    <span className="lcd-row-name">{chetName}</span>
                    <Time value={session.ended_at ?? session.created_at} />
                  </>
                }
              >
                {opened ? <ChetOpenedSessionCard session={session} opened={opened} /> : null}
              </ChetBlock>
            );
          }
          if (row.kind === "voice") {
            let chosen: boolean | undefined;
            for (const turn of row.turns) chosen = turnChoices.get(turn.id) ?? chosen;
            const expanded = chosen ?? index === speakingRow;
            const toggle = () =>
              setTurnChoices((previous) => {
                const next = new Map(previous);
                for (const turn of row.turns) next.set(turn.id, !expanded);
                return next;
              });
            return (
              <VoiceRun
                key={row.turns[0].id}
                turns={row.turns}
                expanded={expanded}
                onToggle={toggle}
              />
            );
          }
          const item = row.item;
          if (item.kind === "progress") {
            return <GroupProgressLine key={item.id} item={item} onOpen={onOpenGroupMessage} />;
          }
          return item.kind === "request" ? (
            <RequestEntry
              key={item.id}
              item={item}
              onOpenReplyTarget={(id) => setJump({ id })}
              isDark={isDark}
              actions={actions}
              liveTurn={item.id === liveOwnerId ? liveTurn : null}
              receipts={receipts}
              receiptBusy={receiptBusy}
              onRestoreReceipt={onRestoreReceipt}
              onOpenPersonalTab={onOpenPersonalTab}
              onOpenGroup={onOpenGroup}
              onOpenGroupMessage={onOpenGroupMessage}
              onBringToTerminal={
                onBringToTerminal
                  ? (command) => onBringToTerminal(command, answerGroupId(items, item, hasOlder))
                  : undefined
              }
            />
          ) : (
            <TranscriptEntry
              key={item.id}
              role={item.role}
              text={item.text}
              note={
                !item.complete
                  ? t(item.final ? "chet.transcriptIncomplete" : "chet.transcriptUnfinished")
                  : undefined
              }
              meta={
                <>
                  <span
                    className={classNames(
                      "lcd-row-name font-semibold",
                      item.role === "user" && "text-[var(--color-text-primary)]",
                    )}
                  >
                    {item.role === "user" ? t("chet.you") : t("chet.realtimeVoice")}
                  </span>
                  <VoiceMark label={t("chet.sourceTranscript")} />
                  <Time value={item.createdAt} />
                </>
              }
            />
          );
        })}
        {liveTurns.map((turn) => (
          <TranscriptEntry
            key={`live:${turn.id}`}
            role={turn.role}
            text={turn.text}
            meta={
              <>
                <span
                  className={classNames(
                    "lcd-row-name font-semibold",
                    turn.role === "user" && "text-[var(--color-text-primary)]",
                  )}
                >
                  {turn.role === "user" ? t("chet.you") : t("chet.realtimeVoice")}
                </span>
                <VoiceMark label={t("chet.sourceTranscript")} />
              </>
            }
          />
        ))}
      </div>
    </div>
  );
}
