import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SidePanelHeader } from "../../components/layout/SidePanelHeader";
import { formatInterval } from "../../components/modals/settings/automationUtils";
import { SmoothDisclosure } from "../../components/ui/SmoothDisclosure";
import { useUIStore } from "../../stores";
import { useChetName } from "../chet/chetScope";
import type { ChetPersonalState } from "../chet/useChetPersonal";
import { ChetFollowUpSettings } from "./ChetFollowUpSettings";
import { ChetLookAroundSettings, ChetUpkeepSettings } from "./ChetMaintenanceSettings";
import { GroupTimers } from "./GroupTimers";
import { TimerRow } from "./TimerRow";
import { useGroupTimers } from "./useGroupTimers";

const formatHourClock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

function nextUpkeepAtMs(every: "day" | "week", hour: number, now = Date.now()): number {
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  next.setHours(hour);
  if (next.getTime() <= now) {
    next.setDate(next.getDate() + (every === "week" ? 7 : 1));
  }
  return next.getTime();
}

/** What runs on a schedule for Chet: its own checks, then its Groups' timers. */
export function ChetTimersPanel({
  id,
  groups,
  personal,
  onOpenGroupTimers,
  onClose,
}: {
  id: string;
  groups: readonly { group_id: string; title?: string }[];
  personal: ChetPersonalState;
  onOpenGroupTimers(groupId: string): void;
  /** Absent where a tab closes it. */
  onClose?(): void;
}) {
  const { t } = useTranslation(["chat", "modals", "settings"]);
  const name = useChetName();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const shown = useMemo(
    () => groups.map((group) => ({ id: group.group_id, title: group.title || group.group_id })),
    [groups],
  );
  const timers = useGroupTimers(shown.map((group) => group.id));
  const proactiveSettingsId = useId();
  const lookAroundSettingsId = useId();
  const upkeepSettingsId = useId();
  const [openSection, setOpenSection] = useState<"proactive" | "look_around" | "upkeep" | null>(
    null,
  );
  const [switchFailed, setSwitchFailed] = useState<{
    proactive?: boolean;
    look_around?: boolean;
    upkeep?: boolean;
  }>({});
  const settingsText = ((key: string, options?: Record<string, unknown>) =>
    t(`settings:${key}`, options)) as ReturnType<typeof useTranslation>["t"];
  const proactive = personal.data?.proactive;
  const lookAround = personal.data?.look_around;
  const upkeep = personal.data?.upkeep;
  const hasSecretFile = Boolean(personal.data?.files.some((file) => file.has_secret));
  const checkedAt = Date.parse(personal.data?.checked_at ?? "");
  const lookAroundCheckedAt = Date.parse(lookAround?.checked_at ?? "");
  const hasChetTimers = Boolean(proactive || lookAround || upkeep);

  const toggleSection = (section: "proactive" | "look_around" | "upkeep") =>
    setOpenSection((current) => (current === section ? null : section));

  return (
    <section
      id={id}
      aria-label={t("chat:timers.title")}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-bg-secondary)]"
      data-chet-timers
    >
      {onClose ? (
        <SidePanelHeader
          title={t("chat:timers.title")}
          onClose={onClose}
          closeLabel={t("chat:timers.close")}
        />
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {hasChetTimers ? (
          <ul className="mb-3 space-y-0.5">
            {proactive ? (
              <>
                <TimerRow
                  timer={{
                    name: t("modals:chet.personal.proactive"),
                    detail: [
                      name,
                      formatInterval(proactive.interval_minutes * 60, settingsText),
                    ].join(" · "),
                    enabled: personal.following,
                    nextAt: Number.isNaN(checkedAt)
                      ? Date.now()
                      : checkedAt + proactive.interval_minutes * 60_000,
                    error: switchFailed.proactive ? t("chat:timers.saveFailed") : undefined,
                  }}
                  disabled={personal.busy || readOnly}
                  onToggle={(enabled) => {
                    setSwitchFailed((prev) => ({ ...prev, proactive: false }));
                    void personal
                      .setProactive({ enabled })
                      .then((error) =>
                        setSwitchFailed((prev) => ({ ...prev, proactive: Boolean(error) })),
                      );
                  }}
                  onOpen={() => toggleSection("proactive")}
                  expanded={openSection === "proactive"}
                  controls={proactiveSettingsId}
                />
                <li id={proactiveSettingsId}>
                  <SmoothDisclosure open={openSection === "proactive"}>
                    <ChetFollowUpSettings personal={personal} />
                  </SmoothDisclosure>
                </li>
              </>
            ) : null}

            {lookAround ? (
              <>
                <TimerRow
                  timer={{
                    name: t("modals:chet.personal.lookAround"),
                    detail: [
                      formatInterval(lookAround.settings.interval_hours * 3600, settingsText),
                      lookAround.settings.weekdays_only
                        ? t("modals:chet.personal.weekdaysShort")
                        : "",
                      `${formatHourClock(lookAround.settings.start_hour)}–${formatHourClock(lookAround.settings.end_hour)}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    enabled: personal.lookAroundEnabled,
                    nextAt: Number.isNaN(lookAroundCheckedAt)
                      ? null
                      : lookAroundCheckedAt + lookAround.settings.interval_hours * 3_600_000,
                    error: switchFailed.look_around ? t("chat:timers.saveFailed") : undefined,
                  }}
                  disabled={personal.busy || readOnly}
                  onToggle={(enabled) => {
                    setSwitchFailed((prev) => ({ ...prev, look_around: false }));
                    void personal
                      .setLookAround({ enabled })
                      .then((error) =>
                        setSwitchFailed((prev) => ({ ...prev, look_around: Boolean(error) })),
                      );
                  }}
                  onOpen={() => toggleSection("look_around")}
                  expanded={openSection === "look_around"}
                  controls={lookAroundSettingsId}
                />
                <li id={lookAroundSettingsId}>
                  <SmoothDisclosure open={openSection === "look_around"}>
                    <ChetLookAroundSettings personal={personal} />
                  </SmoothDisclosure>
                </li>
              </>
            ) : null}

            {upkeep ? (
              <>
                <TimerRow
                  timer={{
                    name: t("modals:chet.personal.upkeep"),
                    detail: [
                      t(
                        upkeep.settings.every === "week"
                          ? "modals:chet.personal.everyWeekAt"
                          : "modals:chet.personal.everyDayAt",
                        { time: formatHourClock(upkeep.settings.hour) },
                      ),
                      hasSecretFile
                        ? t("modals:chet.personal.upkeepPausedShort")
                        : upkeep.last_run
                          ? t(`modals:chet.personal.upkeepOutcome.${upkeep.last_run.outcome}`)
                          : "",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                    enabled: personal.upkeepEnabled,
                    nextAt: nextUpkeepAtMs(upkeep.settings.every, upkeep.settings.hour),
                    error: switchFailed.upkeep ? t("chat:timers.saveFailed") : undefined,
                  }}
                  disabled={personal.busy || readOnly}
                  onToggle={(enabled) => {
                    setSwitchFailed((prev) => ({ ...prev, upkeep: false }));
                    void personal
                      .setUpkeep({ enabled })
                      .then((error) =>
                        setSwitchFailed((prev) => ({ ...prev, upkeep: Boolean(error) })),
                      );
                  }}
                  onOpen={() => toggleSection("upkeep")}
                  expanded={openSection === "upkeep"}
                  controls={upkeepSettingsId}
                />
                <li id={upkeepSettingsId}>
                  <SmoothDisclosure open={openSection === "upkeep"}>
                    <ChetUpkeepSettings personal={personal} />
                  </SmoothDisclosure>
                </li>
              </>
            ) : null}
          </ul>
        ) : null}
        <h3 className="px-2.5 pb-1 text-xs font-medium text-[var(--color-text-tertiary)]">
          {t("chat:timers.groups")}
        </h3>
        <GroupTimers
          groups={shown}
          timers={timers}
          readOnly={readOnly}
          emptyText={t("chat:timers.emptyGroups")}
          onOpen={onOpenGroupTimers}
        />
      </div>
    </section>
  );
}
