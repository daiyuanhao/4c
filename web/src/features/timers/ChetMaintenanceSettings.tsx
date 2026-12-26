import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectMenu } from "../../components/ui/select-menu";
import { Switch } from "../../components/ui/switch";
import { useUIStore } from "../../stores";
import { formatFullTime, formatMessageTimestamp } from "../../utils/time";
import { useChetName } from "../chet/chetScope";
import type { ChetPersonalState } from "../chet/useChetPersonal";

const LOOK_AROUND_HOURS = [1, 2, 4, 6, 8, 12, 24];
const START_HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const END_HOURS = Array.from({ length: 24 }, (_, index) => index + 1);

const withCurrent = (choices: number[], current: number) =>
  choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);

const formatHourClock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

const ROW_CLASS = "flex min-h-8 items-center justify-between gap-3";

/** 只读巡检展开配置：频率、仅工作日、生效时段。 */
export function ChetLookAroundSettings({ personal }: { personal: ChetPersonalState }) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [failed, setFailed] = useState(false);
  const settings = personal.data?.look_around?.settings;
  if (!settings) return null;

  const save = (change: Parameters<ChetPersonalState["setLookAround"]>[0]) =>
    void personal.setLookAround(change).then((error) => setFailed(Boolean(error)));

  return (
    <div
      className="space-y-2 px-2.5 pt-1 pb-2 text-xs text-[var(--color-text-secondary)]"
      data-chet-look-around-settings
    >
      <p className="leading-5 text-[var(--color-text-tertiary)]">
        {t("chet.personal.lookAroundHint", { name })}
      </p>
      <div className={ROW_CLASS}>
        {t("chet.personal.interval")}
        <SelectMenu
          value={settings.interval_hours}
          options={withCurrent(LOOK_AROUND_HOURS, settings.interval_hours).map((value) => ({
            value,
            label: t("chet.personal.everyHours", { count: value }),
          }))}
          disabled={readOnly || personal.busy}
          ariaLabel={t("chet.personal.interval")}
          onChange={(value) => save({ interval_hours: value })}
        />
      </div>
      <div className={ROW_CLASS}>
        <span>{t("chet.personal.weekdaysOnly")}</span>
        <Switch
          checked={settings.weekdays_only}
          disabled={readOnly || personal.busy}
          aria-label={t("chet.personal.weekdaysOnly")}
          onChange={(event) => save({ weekdays_only: event.target.checked })}
          className="scale-75 -mr-1"
        />
      </div>
      <div className={ROW_CLASS}>
        <span>{t("chet.personal.activeHours")}</span>
        <span className="inline-flex items-center gap-1.5">
          <SelectMenu
            value={settings.start_hour}
            options={START_HOURS.map((hour) => ({ value: hour, label: formatHourClock(hour) }))}
            disabled={readOnly || personal.busy}
            ariaLabel={t("chet.personal.startHour")}
            onChange={(start_hour) =>
              save({
                start_hour,
                end_hour: Math.max(settings.end_hour, Math.min(24, start_hour + 1)),
              })
            }
          />
          <span aria-hidden="true" className="text-[var(--color-text-tertiary)]">
            –
          </span>
          <SelectMenu
            value={settings.end_hour}
            options={END_HOURS.filter((hour) => hour > settings.start_hour).map((hour) => ({
              value: hour,
              label: formatHourClock(hour),
            }))}
            disabled={readOnly || personal.busy}
            ariaLabel={t("chet.personal.endHour")}
            onChange={(end_hour) => save({ end_hour })}
          />
        </span>
      </div>
      {failed ? (
        <p role="alert" className="text-rose-600 dark:text-rose-300">
          {t("chet.personal.saveFailed")}
        </p>
      ) : null}
    </div>
  );
}

/** 定时记忆整理展开配置：每天/每周频率、执行整点与上次运行结果。 */
export function ChetUpkeepSettings({ personal }: { personal: ChetPersonalState }) {
  const { t } = useTranslation("modals");
  const name = useChetName();
  const readOnly = useUIStore((state) => state.webReadOnly);
  const [failed, setFailed] = useState(false);
  const upkeep = personal.data?.upkeep;
  if (!upkeep) return null;
  const { settings, last_run: lastRun } = upkeep;
  const hasSecret = Boolean(personal.data?.files.some((file) => file.has_secret));

  const save = (change: Parameters<ChetPersonalState["setUpkeep"]>[0]) =>
    void personal.setUpkeep(change).then((error) => setFailed(Boolean(error)));

  return (
    <div
      className="space-y-2 px-2.5 pt-1 pb-2 text-xs text-[var(--color-text-secondary)]"
      data-chet-upkeep-settings
    >
      <p className="leading-5 text-[var(--color-text-tertiary)]">
        {t("chet.personal.upkeepHint", { name })}
      </p>
      {hasSecret ? (
        <p
          role="status"
          data-chet-upkeep-secret-paused
          className="text-[11px] leading-5 text-amber-700 dark:text-amber-300"
        >
          {t("chet.personal.upkeepPausedSecret")}
        </p>
      ) : null}
      <div className={ROW_CLASS}>
        {t("chet.personal.upkeepCadence")}
        <SelectMenu
          value={settings.every}
          options={[
            { value: "day", label: t("chet.personal.everyDay") },
            { value: "week", label: t("chet.personal.everyWeek") },
          ]}
          disabled={readOnly || personal.busy}
          ariaLabel={t("chet.personal.upkeepCadence")}
          onChange={(every) => save({ every })}
        />
      </div>
      <div className={ROW_CLASS}>
        {t("chet.personal.upkeepHour")}
        <SelectMenu
          value={settings.hour}
          options={START_HOURS.map((hour) => ({ value: hour, label: formatHourClock(hour) }))}
          disabled={readOnly || personal.busy}
          ariaLabel={t("chet.personal.upkeepHour")}
          onChange={(hour) => save({ hour })}
        />
      </div>
      {lastRun ? (
        <p className="text-[11px] text-[var(--color-text-tertiary)]" data-chet-upkeep-last-run>
          <span title={formatFullTime(lastRun.at)}>
            {t("chet.personal.upkeepLastRun", {
              time: formatMessageTimestamp(lastRun.at),
              outcome: t(`chet.personal.upkeepOutcome.${lastRun.outcome}`),
            })}
          </span>
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-rose-600 dark:text-rose-300">
          {t("chet.personal.saveFailed")}
        </p>
      ) : null}
    </div>
  );
}
