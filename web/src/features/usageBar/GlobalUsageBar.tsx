import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertIcon, RefreshIcon } from "../../components/Icons";
import { ClaudeLogo } from "../../components/runtimeLogos/ClaudeLogo";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { ActorUsageSummary } from "../../components/usage/ActorUsageSummary";
import { useMinuteClock } from "../../hooks/useMinuteClock";
import { fetchUsageAccount } from "../../services/api/usageLimits";
import type { ActorUsageLimits } from "../../types";
import {
  formatDurationUntil,
  isUsageWindowStale,
  primaryUsageReading,
  shortWindowToken,
  usageDisplayPercent,
  type UsageBarDensity,
  type UsageDisplayMetric,
} from "../../utils/actorUsageLimits";
import { classNames } from "../../utils/classNames";
import { getRuntimeLogoSrc } from "../../utils/runtimeLogos";
import {
  refreshGlobalUsageLimits,
  useGlobalUsageLimits,
  type GlobalUsageProvider,
} from "./useGlobalUsageLimits";
import {
  setUsageBarDensity,
  setUsageDisplayMetric,
  toggleUsageDisplayMetric,
  useUsageDisplayPrefs,
} from "./usageDisplayPrefs";

/**
 * 全局各 Runtime 额度条：
 * - statusbar：桌面端 24px 细底栏最左侧横向紧凑展示（已用/剩余 + 图标 + 百分比/分池）
 * - sidebar：移动端侧栏抽屉底部紧凑一行展示
 */
export function GlobalUsageBar({
  enabled,
  variant = "statusbar",
}: {
  enabled: boolean;
  variant?: "statusbar" | "sidebar";
}) {
  const { t } = useTranslation("layout");
  const state = useGlobalUsageLimits(enabled);
  const prefs = useUsageDisplayPrefs();
  useMinuteClock();

  if (!enabled || state.unavailable) return null;
  if (state.providers.length === 0 && !state.refreshing) return null;

  const now = Date.now();
  const isStatusbar = variant === "statusbar";
  const metricLabel = prefs.metric === "remaining" ? t("usageBar.remaining") : t("usageBar.used");

  return (
    <div
      data-global-usage-bar={variant}
      data-usage-metric={prefs.metric}
      data-usage-density={prefs.density}
      className={classNames(
        isStatusbar
          ? "inline-flex h-full min-w-0 shrink-0 items-center gap-1.5 text-[11px] leading-none tabular-nums text-[var(--color-text-tertiary)]"
          : "flex w-full shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-[var(--glass-border-subtle)] px-4 py-1.5 text-xs leading-5 tabular-nums text-[var(--color-text-tertiary)]",
      )}
    >
      <button
        type="button"
        data-usage-metric-toggle
        title={t("usageBar.toggleMetricHint")}
        aria-label={t("usageBar.toggleMetricHint")}
        onClick={toggleUsageDisplayMetric}
        className="shrink-0 rounded px-0.5 py-0.5 opacity-80 transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-text-secondary)]"
      >
        {metricLabel}
      </button>
      <div className="flex min-w-0 items-center gap-1">
        {state.providers.map((provider) => (
          <ProviderUsagePill
            key={provider.runtime}
            provider={provider}
            now={now}
            compact={isStatusbar}
            refreshing={state.refreshing}
            metric={prefs.metric}
            density={prefs.density}
          />
        ))}
      </div>
    </div>
  );
}

function toneTextClass(tone: "ok" | "high" | "reached"): string {
  if (tone === "reached") return "font-medium text-rose-600 dark:text-rose-300";
  if (tone === "high") return "text-amber-600 dark:text-amber-300";
  return "text-[var(--color-text-secondary)]";
}

function ProviderUsagePill({
  provider,
  now,
  compact,
  refreshing,
  metric,
  density,
}: {
  provider: GlobalUsageProvider;
  now: number;
  compact: boolean;
  refreshing: boolean;
  metric: UsageDisplayMetric;
  density: UsageBarDensity;
}) {
  const { t } = useTranslation("layout");
  const reading = primaryUsageReading(provider.usage, now);
  const showPoolsInline =
    Boolean(reading && reading.pools.length > 1) &&
    (density === "detailed" || Boolean(reading?.partiallyReached));
  const activeWindows =
    density === "detailed" && reading && reading.pools.length === 1 && provider.usage
      ? provider.usage.windows.filter((window) => !isUsageWindowStale(window, now))
      : [];
  const showWindowsInline = activeWindows.length > 1;

  const summaryPercent = reading
    ? metric === "remaining"
      ? reading.remainingPercent
      : reading.percent
    : null;

  const ariaValueText = (() => {
    if (provider.error && !reading) return t("usageBar.error");
    if (!reading) return "—";
    if (showPoolsInline) {
      return reading.pools
        .map((pool) => {
          const pct = metric === "remaining" ? pool.remainingPercent : pool.usedPercent;
          return pool.shortLabel ? `${pool.shortLabel} ${pct}%` : `${pct}%`;
        })
        .join(" · ");
    }
    if (showWindowsInline) {
      return activeWindows
        .map((window) => {
          const pct = usageDisplayPercent(window.used_percent, metric);
          return `${shortWindowToken(window)} ${pct}%`;
        })
        .join(" · ");
    }
    return `${summaryPercent}%`;
  })();

  const toneClass =
    provider.error && !reading
      ? "text-amber-500 dark:text-amber-300"
      : reading
        ? toneTextClass(reading.tone)
        : "text-[var(--color-text-secondary)]";

  const reachedCountdown =
    density === "detailed" && reading?.reached && reading.resetsAt
      ? formatDurationUntil(reading.resetsAt, now)
      : null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-usage-provider={provider.runtime}
          data-usage-tone={reading?.tone ?? (provider.error ? "error" : "stale")}
          aria-label={t("usageBar.itemAria", { name: provider.displayName, value: ariaValueText })}
          className={classNames(
            "inline-flex shrink-0 items-center gap-1 rounded transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-text-secondary)]",
            compact ? "h-5 px-1" : "px-1.5 py-0.5",
          )}
        >
          <ProviderLogo runtime={provider.runtime} size={compact ? 12 : 14} />
          {provider.error && !reading ? (
            <AlertIcon size={compact ? 11 : 12} className={toneClass} />
          ) : !reading ? (
            <span className={toneClass}>—</span>
          ) : showPoolsInline ? (
            <span className="inline-flex items-center gap-1">
              {reading.pools.map((pool, index) => {
                const pct = metric === "remaining" ? pool.remainingPercent : pool.usedPercent;
                const resetIn =
                  density === "detailed" && pool.reached && pool.resetsAt
                    ? formatDurationUntil(pool.resetsAt, now)
                    : null;
                return (
                  <Fragment key={pool.id}>
                    {index > 0 ? (
                      <span aria-hidden="true" className="opacity-45">
                        ·
                      </span>
                    ) : null}
                    <span
                      data-usage-pool={pool.id}
                      data-usage-pool-tone={pool.tone}
                      className={classNames(
                        "inline-flex items-center gap-0.5",
                        toneTextClass(pool.tone),
                      )}
                    >
                      {pool.shortLabel ? (
                        <span className="opacity-80">{pool.shortLabel}</span>
                      ) : null}
                      <span>{pct}%</span>
                      {resetIn ? <span className="text-[10px] opacity-75">({resetIn})</span> : null}
                    </span>
                  </Fragment>
                );
              })}
            </span>
          ) : showWindowsInline ? (
            <span className="inline-flex items-center gap-1">
              {activeWindows.map((window, index) => {
                const pct = usageDisplayPercent(window.used_percent, metric);
                const winTone: "ok" | "high" | "reached" =
                  window.reached || window.used_percent >= 100
                    ? "reached"
                    : window.used_percent >= 80
                      ? "high"
                      : "ok";
                const resetIn =
                  window.reached && window.resets_at
                    ? formatDurationUntil(window.resets_at, now)
                    : null;
                return (
                  <Fragment key={window.id}>
                    {index > 0 ? (
                      <span aria-hidden="true" className="opacity-45">
                        ·
                      </span>
                    ) : null}
                    <span
                      data-usage-pill-window={window.id}
                      className={classNames(
                        "inline-flex items-center gap-0.5",
                        toneTextClass(winTone),
                      )}
                    >
                      <span className="opacity-75">{shortWindowToken(window)}</span>
                      <span>{pct}%</span>
                      {resetIn ? <span className="text-[10px] opacity-75">({resetIn})</span> : null}
                    </span>
                  </Fragment>
                );
              })}
            </span>
          ) : (
            <span className={classNames("inline-flex items-center gap-0.5", toneClass)}>
              <span>{summaryPercent}%</span>
              {reachedCountdown ? (
                <span className="text-[10px] opacity-75">({reachedCountdown})</span>
              ) : null}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-[min(21rem,calc(100vw-1rem))] space-y-2 p-3 text-xs leading-5"
        data-usage-provider-details={provider.runtime}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--color-text-primary)]">
            <ProviderLogo runtime={provider.runtime} size={14} />
            <span className="truncate">{provider.displayName}</span>
          </span>
          {provider.refreshable ? (
            <button
              type="button"
              data-usage-provider-refresh
              disabled={refreshing}
              onClick={() => refreshGlobalUsageLimits()}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-50"
            >
              <RefreshIcon size={11} className={refreshing ? "animate-spin" : undefined} />
              <span>{t("usageBar.refresh")}</span>
            </button>
          ) : (
            <span
              data-usage-provider-passive
              className="shrink-0 text-[11px] text-[var(--color-text-tertiary)]"
            >
              {t("usageBar.passive")}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[var(--glass-border-subtle)] py-1.5 text-[11px]">
          <div
            role="group"
            aria-label={t("usageBar.metricLabel")}
            className="inline-flex items-center rounded-md bg-[var(--glass-tab-bg)] p-0.5"
          >
            {(["used", "remaining"] as const).map((option) => {
              const active = metric === option;
              return (
                <button
                  key={option}
                  type="button"
                  data-usage-metric-option={option}
                  aria-pressed={active}
                  onClick={() => setUsageDisplayMetric(option)}
                  className={classNames(
                    "rounded px-1.5 py-0.5 leading-4 transition-colors",
                    active
                      ? "bg-[var(--glass-accent-bg)] font-medium text-[var(--color-text-primary)]"
                      : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]",
                  )}
                >
                  {option === "used" ? t("usageBar.used") : t("usageBar.remaining")}
                </button>
              );
            })}
          </div>
          <div
            role="group"
            aria-label={t("usageBar.densityLabel")}
            className="inline-flex items-center rounded-md bg-[var(--glass-tab-bg)] p-0.5"
          >
            {(["compact", "detailed"] as const).map((option) => {
              const active = density === option;
              return (
                <button
                  key={option}
                  type="button"
                  data-usage-density-option={option}
                  aria-pressed={active}
                  onClick={() => setUsageBarDensity(option)}
                  className={classNames(
                    "rounded px-1.5 py-0.5 leading-4 transition-colors",
                    active
                      ? "bg-[var(--glass-accent-bg)] font-medium text-[var(--color-text-primary)]"
                      : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]",
                  )}
                >
                  {option === "compact" ? t("usageBar.compact") : t("usageBar.detailed")}
                </button>
              );
            })}
          </div>
        </div>
        {provider.error ? (
          <p className="text-[11px] text-amber-600 dark:text-amber-300">{provider.error}</p>
        ) : null}
        {provider.usage && !provider.error && !refreshing ? (
          <UsageDetails
            key={provider.usage.updated_at}
            runtime={provider.runtime}
            usage={provider.usage}
            metric={metric}
          />
        ) : (
          <ActorUsageSummary usage={provider.usage} metric={metric} />
        )}
      </PopoverContent>
    </Popover>
  );
}

// PopoverContent mounts its children only while open. A new report or a close
// discards the previous login, even if its request finishes later.
function UsageDetails({
  runtime,
  usage,
  metric,
}: {
  runtime: string;
  usage: ActorUsageLimits;
  metric: UsageDisplayMetric;
}) {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]);
    void fetchUsageAccount(runtime, signal)
      .then((response) => {
        if (signal.aborted || !response.ok || response.result?.reported_at !== usage.updated_at)
          return;
        const value = response.result.account_email;
        if (typeof value === "string" && value.trim()) setEmail(value.trim());
      })
      .catch(() => {
        // The usage and source are still useful when the local login is unavailable.
      });
    return () => controller.abort();
  }, [runtime, usage.updated_at]);
  return <ActorUsageSummary usage={usage} accountEmail={email} metric={metric} />;
}

function ProviderLogo({ runtime, size }: { runtime: string; size: number }) {
  const key = runtime.trim().toLowerCase();
  const dim = { width: size, height: size };
  if (key === "claude") {
    return (
      <ClaudeLogo className={classNames("shrink-0", size <= 12 ? "h-3 w-3" : "h-3.5 w-3.5")} />
    );
  }
  const src = getRuntimeLogoSrc(key);
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      style={dim}
      className={classNames(
        "shrink-0 object-contain",
        // Codex 为纯黑单色图标，深色主题下反色为浅色线条以融入暗底栏。
        key === "codex" && "dark:invert dark:opacity-90",
      )}
    />
  );
}
