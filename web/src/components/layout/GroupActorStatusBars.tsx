import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../../types";
import { fetchActors } from "../../services/api/actors";
import { getCachedGroupActors } from "../../stores/groupStoreCore";
import { useGroupStore } from "../../stores/useGroupStore";
import { useLiveWorkPhase } from "../../stores/useLiveWorkPhaseStore";
import { useActorDisplayState } from "../../hooks/useActorDisplayState";
import { useStartupInputWaiting } from "../../hooks/useStartupInputWaiting";
import { classNames } from "../../utils/classNames";
import {
  type ActorBarTone,
  GROUP_BARS_REFRESH_MS,
  getActorBarTone,
  getBarActors,
  getGroupRuntimeKey,
} from "./groupActorStatusModel";
import { limitRead, useGroupActivity, useGroupBarsBeat, useInView } from "./groupBarsRefresh";

const moduleActorsCache = new Map<string, { actors: Actor[]; timestamp: number }>();
const CACHE_TTL_MS = 10_000;

/** When each Group list entry's member summary arrived, so an old one is not taken for new. */
const summaryArrivedAt = new WeakMap<Actor[], number>();

interface GroupActorStatusBarsProps {
  groupId: string;
  className?: string;
}

/**
 * One thin bar per enabled member under a Group's name, in member order, coloured as the
 * member dock colours it: working, idle, needing attention, or stopped (a broken line).
 */
export function GroupActorStatusBars({ groupId, className }: GroupActorStatusBarsProps) {
  const { t } = useTranslation("actors");
  const gid = String(groupId || "").trim();
  const selectedGroupId = useGroupStore((state) => state.selectedGroupId);
  const selectedActors = useGroupStore((state) => state.actors);
  const runtimeKey = useGroupStore((state) =>
    getGroupRuntimeKey(state.groups.find((group) => group.group_id === gid)),
  );
  // A Group with nothing running has no work to show changing; it waits for a member to start.
  const anyRunning = useGroupStore((state) => {
    const group = state.groups.find((item) => item.group_id === gid);
    return group?.runtime_status?.runtime_running !== false && group?.running !== false;
  });
  // Newer daemons send the members' state with the Group list, which spares a read per Group.
  const summary = useGroupStore(
    (state) => state.groups.find((group) => group.group_id === gid)?.actor_summaries,
  );
  const latestSummary = useRef(summary);
  useEffect(() => {
    latestSummary.current = summary;
    if (summary && !summaryArrivedAt.has(summary)) summaryArrivedAt.set(summary, Date.now());
  }, [summary]);
  const barsRef = useRef<HTMLDivElement>(null);
  const inView = useInView(barsRef);

  const isSelected = gid === selectedGroupId;

  const [cachedActors, setCachedActors] = useState<Actor[]>(() => {
    if (isSelected && selectedActors.length > 0) return selectedActors;
    const storeCached = getCachedGroupActors(gid);
    if (storeCached.length > 0) return storeCached;
    return moduleActorsCache.get(gid)?.actors || [];
  });

  const actors = getBarActors(isSelected ? selectedActors : cachedActors);
  const lastRuntimeKey = useRef(runtimeKey);
  // A Group that is not open has no live signals, so its members are read again on the shared
  // beat to show who is working: only while its bars are on screen and something runs in it.
  const tick = useGroupBarsBeat(
    GROUP_BARS_REFRESH_MS,
    !isSelected && !!gid && inView && anyRunning,
  );
  const lastTick = useRef(tick);
  // A member starting or finishing work reads the list again at once, even between beats.
  const activity = useGroupActivity(gid, !isSelected && inView);
  const lastActivity = useRef(activity);
  // A due read stays due until one succeeds, also when scrolling away drops its result.
  const readDue = useRef(false);
  // The summary only stands in for the first read; later changes always read the members.
  const firstRead = useRef(true);

  useEffect(() => {
    if (isSelected) firstRead.current = false;
    if (isSelected || !gid || !inView) return;

    const first = firstRead.current;
    firstRead.current = false;
    if (first) {
      // The beat and the activity count only start to be followed on screen; that is no change.
      lastTick.current = tick;
      lastActivity.current = activity;
    }
    // A runtime change (a member started or stopped) or a refresh makes the cached list stale.
    const runtimeChanged = lastRuntimeKey.current !== runtimeKey;
    lastRuntimeKey.current = runtimeKey;
    if (runtimeChanged || lastTick.current !== tick || lastActivity.current !== activity) {
      readDue.current = true;
    }
    lastTick.current = tick;
    lastActivity.current = activity;
    const now = Date.now();
    const seed = first ? latestSummary.current : undefined;
    let memoryCache = moduleActorsCache.get(gid);
    if (seed && !(memoryCache && now - memoryCache.timestamp < CACHE_TTL_MS)) {
      memoryCache = { actors: seed, timestamp: summaryArrivedAt.get(seed) ?? now };
      moduleActorsCache.set(gid, memoryCache);
      setCachedActors((current) => (current.length > 0 ? current : seed));
    }
    if (!readDue.current && memoryCache && now - memoryCache.timestamp < CACHE_TTL_MS) {
      setCachedActors(memoryCache.actors);
      return;
    }

    let cancelled = false;
    // A read still waiting for its turn is not sent once it is no longer wanted.
    void limitRead(async () => (cancelled ? null : fetchActors(gid, false, { noCache: true })))
      .then((resp) => {
        if (cancelled || !resp) return;
        if (resp.ok && resp.result?.actors) {
          const fetched = resp.result.actors;
          readDue.current = false;
          moduleActorsCache.set(gid, { actors: fetched, timestamp: Date.now() });
          // Most beats change nothing; keep the same list so the row does not re-render.
          setCachedActors((current) =>
            barSignature(current) === barSignature(fetched) ? current : fetched,
          );
        }
      })
      .catch(() => {
        // A failed fetch keeps the bars already shown.
      });

    return () => {
      cancelled = true;
    };
  }, [activity, gid, inView, isSelected, runtimeKey, tick]);

  if (actors.length === 0) return <div ref={barsRef} aria-hidden="true" />;

  return (
    <div
      ref={barsRef}
      data-group-actor-bars={gid}
      className={classNames("flex w-full items-center gap-1 overflow-hidden", className)}
      role="img"
      aria-label={t("memberBarsLabel", { count: actors.length })}
    >
      {actors.map((actor) =>
        isSelected ? (
          <LiveActorBar key={actor.id} groupId={gid} actor={actor} />
        ) : (
          <ActorBar key={actor.id} actor={actor} tone={getActorBarTone(actor, null)} />
        ),
      )}
    </div>
  );
}

/** What a bar shows of a member; two lists with the same signature draw the same bars. */
function barSignature(actors: readonly Actor[]): string {
  return getBarActors(actors)
    .map((actor) => [actor.id, actor.title, getActorBarTone(actor, null)].join("\u0001"))
    .join("\u0002");
}

/** The selected Group's members carry live signals, exactly as in the member dock. */
function LiveActorBar({ groupId, actor }: { groupId: string; actor: Actor }) {
  const { isRunning, workingState } = useActorDisplayState({ groupId, actor });
  const liveWorkPhase = useLiveWorkPhase(groupId, actor.id);
  const startupWaiting = useStartupInputWaiting(groupId, actor);
  const tone = getActorBarTone(actor, { isRunning, workingState, liveWorkPhase, startupWaiting });
  return <ActorBar actor={actor} tone={tone} />;
}

const TONE_LABEL_KEY: Record<ActorBarTone, string> = {
  active: "working",
  idle: "running",
  attention: "needsAttention",
  stopped: "stopped",
};

function ActorBar({ actor, tone }: { actor: Actor; tone: ActorBarTone }) {
  const { t } = useTranslation("actors");
  return (
    <span
      data-actor-bar-tone={tone}
      className={classNames(
        "h-px min-w-[8px] max-w-[28px] flex-1 rounded-full transition-colors duration-300",
        // Muted hues without glow, so state reads without shouting.
        tone === "active" && "bg-emerald-600/80 dark:bg-emerald-400/60",
        tone === "attention" && "bg-amber-500/80 dark:bg-amber-300/60",
        tone === "idle" && "bg-zinc-500/80 dark:bg-zinc-300/75",
        // A stopped member is a broken line, so running and not running differ by shape as
        // well as by shade.
        tone === "stopped" &&
          "bg-[repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_6px)] text-zinc-400 dark:text-zinc-500/80",
      )}
      title={`${actor.title || actor.id} (${t(TONE_LABEL_KEY[tone])})`}
    />
  );
}
