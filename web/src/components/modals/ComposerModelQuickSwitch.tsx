import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, RotateCw, Zap } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Button } from "../ui/button";
import {
  fetchRuntimeModels,
  type ListedModelRuntime,
  type RuntimeModel,
} from "../../services/api/system";
import type { RuntimeMode } from "../../types";
import { classNames } from "../../utils/classNames";
import { defaultCommandForRuntime, formatRuntimeCommand } from "./runtimeProfileControlsModel";
import {
  CLAUDE_EFFORT_OPTIONS,
  CLAUDE_PRESET_MODELS,
  formatEffortDisplay,
  hasSeparateEffort,
  isModelRuntime,
  modelFlag,
  parseComposerRuntimeDisplay,
  readEffort,
  readModel,
  withModelSelection,
  type ModelRuntime,
} from "./runtimeModelCommand";

export type ComposerQuickSaveResult =
  | { ok: true }
  | { ok: false; error?: string; needsBusyConfirm?: boolean };

export type ComposerModelQuickSwitchProps = {
  runtime: string;
  runtimeMode?: RuntimeMode;
  command?: string | string[] | null;
  modelLabel?: string | null;
  /** 仅用于展示 tooltip / aria-label 的归属名称（如成员名或 Chet）。 */
  subjectLabel?: string;
  /** 是否允许点击快切模型/思考强度（绑定 Profile、非模型 Runtime 或只读时为 false）。 */
  canSwitch: boolean;
  /** 当前目标是否处于运行中（决定按钮文案「保存并重启」还是「保存」）。 */
  running?: boolean;
  disabled?: boolean;
  /** 标记属性名，分别兼容 Chet (`data-chet-runtime-pill`) 与 Group (`data-composer-runtime-pill`)。 */
  pillAttribute: "data-chet-runtime-pill" | "data-composer-runtime-pill";
  onSaveCommand?: (
    nextCommand: string,
    options?: { allowDiscardBusy?: boolean },
  ) => Promise<ComposerQuickSaveResult>;
};

type Listing =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; models: RuntimeModel[] }
  | { status: "failed"; notInstalled: boolean };

const CODEX_FALLBACK_EFFORTS = ["low", "medium", "high", "xhigh"].map((value) => ({ value }));

/**
 * Chet 与 Group 输入栏共用的「模型 & 思考强度」快切浮层：
 * - 严格只改当前 Runtime 的模型与思考强度，不切换 Runtime；
 * - 支持独立思考强度的引擎（Codex / Claude）默认展示离散分档滑块，点顶部模型名切入模型单选列表；
 * - 无独立思考强度的引擎（如 Antigravity）直接展示模型单选列表。
 */
export function ComposerModelQuickSwitch({
  runtime,
  runtimeMode,
  command,
  modelLabel,
  subjectLabel,
  canSwitch,
  running = false,
  disabled = false,
  pillAttribute,
  onSaveCommand,
}: ComposerModelQuickSwitchProps) {
  const { t } = useTranslation("actors");
  const normalizedRuntime = String(runtime || "").trim();
  const display = useMemo(
    () => parseComposerRuntimeDisplay({ runtime: normalizedRuntime, command, modelLabel }),
    [normalizedRuntime, command, modelLabel],
  );
  const modelRuntime: ModelRuntime | null = isModelRuntime(normalizedRuntime)
    ? normalizedRuntime
    : null;
  const interactive = Boolean(canSwitch && modelRuntime && onSaveCommand);

  const savedCommand = useMemo(() => {
    const formatted = formatRuntimeCommand(command);
    if (formatted) return formatted;
    return modelRuntime ? defaultCommandForRuntime(modelRuntime, runtimeMode) : "";
  }, [command, modelRuntime, runtimeMode]);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(savedCommand);
  const [view, setView] = useState<"effort" | "models">("effort");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [busyConfirmPending, setBusyConfirmPending] = useState(false);

  const listedRuntime: ListedModelRuntime | null =
    modelRuntime && modelRuntime !== "claude" ? modelRuntime : null;
  const [listing, setListing] = useState<Listing>(
    listedRuntime ? { status: "idle" } : { status: "ready", models: CLAUDE_PRESET_MODELS },
  );

  // Runtime 变更时重置模型缓存。
  useEffect(() => {
    setListing(
      listedRuntime ? { status: "idle" } : { status: "ready", models: CLAUDE_PRESET_MODELS },
    );
  }, [listedRuntime]);

  const loadModels = useCallback(
    async (refresh: boolean) => {
      if (!listedRuntime) return;
      setListing({ status: "loading" });
      const response = await fetchRuntimeModels(listedRuntime, { refresh });
      setListing(
        response.ok
          ? { status: "ready", models: response.result.models }
          : { status: "failed", notInstalled: response.error.code === "runtime_not_installed" },
      );
    },
    [listedRuntime],
  );

  const models = listing.status === "ready" ? listing.models : [];
  const draftModel = readModel(draft);
  const draftEffort = modelRuntime ? readEffort(modelRuntime, draft) : "";
  const defaultModel = models.find((item) => item.is_default);
  const currentModelEntry =
    models.find((item) => item.id === draftModel) || (draftModel ? undefined : defaultModel);

  const rawEfforts = useMemo(() => {
    if (!modelRuntime || !hasSeparateEffort(modelRuntime)) return [];
    if (currentModelEntry) return currentModelEntry.efforts;
    if (modelRuntime === "claude") return CLAUDE_EFFORT_OPTIONS;
    // Codex 首次拉取列表期间提供标准档位，让滑块立即可拖动；列表返回后自动同步真实档位。
    return CODEX_FALLBACK_EFFORTS;
  }, [currentModelEntry, modelRuntime]);

  const effortStops = useMemo(() => {
    if (rawEfforts.length === 0) return [];
    const values = ["", ...rawEfforts.map((item) => item.value)];
    if (draftEffort && !values.includes(draftEffort)) values.push(draftEffort);
    return values;
  }, [draftEffort, rawEfforts]);

  const supportsSlider = effortStops.length > 1;
  const effectiveView: "effort" | "models" = supportsSlider ? view : "models";

  const activeEffortIndex = Math.max(0, effortStops.indexOf(draftEffort));
  const changed = draft.trim() !== savedCommand.trim();

  const applySelection = useCallback(
    (next: { model: string; effort: string }) => {
      if (!modelRuntime) return;
      setError("");
      setBusyConfirmPending(false);
      setDraft(
        withModelSelection(
          modelRuntime,
          draft.trim() || defaultCommandForRuntime(modelRuntime, runtimeMode),
          next,
        ),
      );
    },
    [draft, modelRuntime, runtimeMode],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (saving) return;
    if (nextOpen) {
      setDraft(savedCommand);
      setError("");
      setBusyConfirmPending(false);
      setView(modelRuntime && hasSeparateEffort(modelRuntime) ? "effort" : "models");
      if (listedRuntime && listing.status === "idle") {
        void loadModels(false);
      }
    }
    setOpen(nextOpen);
  };

  const handleSave = async (allowDiscardBusy = false) => {
    if (!onSaveCommand || !changed || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await onSaveCommand(draft, { allowDiscardBusy });
      if (result.ok) {
        setBusyConfirmPending(false);
        setOpen(false);
      } else if (result.needsBusyConfirm) {
        setBusyConfirmPending(true);
      } else {
        setError(result.error || t("common:error"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common:error"));
    } finally {
      setSaving(false);
    }
  };

  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const selectEffortFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || effortStops.length <= 1) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const idx = Math.round(ratio * (effortStops.length - 1));
      const nextEffort = effortStops[idx] ?? "";
      if (nextEffort !== draftEffort) {
        applySelection({ model: draftModel, effort: nextEffort });
      }
    },
    [applySelection, draftEffort, draftModel, effortStops],
  );

  if (!display.summary) return null;

  const pillDataProp = { [pillAttribute]: "" };
  const pillContent = (
    <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
      <span className="truncate font-medium text-[var(--color-text-primary)]">
        {display.primaryText}
      </span>
      {display.secondaryText ? (
        <span className="shrink-0 text-[var(--color-text-tertiary)]">{display.secondaryText}</span>
      ) : null}
    </span>
  );

  const tooltip = subjectLabel ? `${subjectLabel} · ${display.summary}` : display.summary;

  if (!interactive || !modelRuntime) {
    return (
      <span
        {...pillDataProp}
        title={tooltip}
        className="inline-flex h-7 max-w-[20rem] max-sm:max-w-[11rem] items-center rounded-full px-2.5 text-xs text-[var(--color-text-secondary)]"
      >
        {pillContent}
      </span>
    );
  }

  const currentEffortHeading = draftEffort
    ? formatEffortDisplay(draftEffort)
    : currentModelEntry?.default_effort
      ? t("runtimeEffortDefaultNamed", {
          name: formatEffortDisplay(currentModelEntry.default_effort),
        })
      : t("runtimeModelDefault", { runtime: display.runtimeLabel });

  const currentModelDisplayName = draftModel
    ? currentModelEntry?.label || draftModel
    : defaultModel
      ? defaultModel.label
      : t("runtimeModelDefault", { runtime: display.runtimeLabel });

  const modelChoices: Array<{ id: string; label: string; isDefault?: boolean }> = [
    {
      id: "",
      label: defaultModel
        ? t("runtimeModelDefaultNamed", { runtime: display.runtimeLabel, name: defaultModel.label })
        : t("runtimeModelDefault", { runtime: display.runtimeLabel }),
      isDefault: true,
    },
    ...models.map((item) => ({ id: item.id, label: item.label })),
    ...(draftModel && !models.some((item) => item.id === draftModel)
      ? [{ id: draftModel, label: draftModel }]
      : []),
  ];

  const handleSelectModel = (nextModelId: string) => {
    const targetEntry =
      models.find((item) => item.id === nextModelId) || (nextModelId ? undefined : defaultModel);
    const targetEfforts =
      targetEntry?.efforts ??
      (modelRuntime === "claude"
        ? CLAUDE_EFFORT_OPTIONS
        : hasSeparateEffort(modelRuntime)
          ? CODEX_FALLBACK_EFFORTS
          : []);
    const keepEffort =
      draftEffort && targetEfforts.some((item) => item.value === draftEffort) ? draftEffort : "";
    applySelection({ model: nextModelId, effort: keepEffort });
    if (hasSeparateEffort(modelRuntime) && targetEfforts.length > 0) {
      setView("effort");
    }
  };

  const progressPct =
    effortStops.length > 1 ? (activeEffortIndex / (effortStops.length - 1)) * 100 : 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...pillDataProp}
          disabled={disabled}
          title={tooltip}
          aria-label={t("runtimeModelSwitch", { model: display.summary })}
          className="inline-flex h-7 max-w-[20rem] max-sm:max-w-[11rem] items-center rounded-full px-2.5 text-xs transition-colors hover:bg-[var(--glass-tab-bg)] disabled:opacity-50"
        >
          {pillContent}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        data-composer-model-popover
        className="w-[276px] max-w-[calc(100vw-24px)] rounded-2xl p-3 shadow-xl"
      >
        {effectiveView === "effort" ? (
          <div className="space-y-3" data-composer-model-view="effort">
            {/* 顶部三列：左思考图标、中当前思考强度 + 模型切换入口、右刷新/重置 */}
            <div className="flex items-center justify-between gap-2">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)]"
                aria-hidden="true"
              >
                <Zap className="h-4 w-4" strokeWidth={1.8} />
              </span>
              <button
                type="button"
                data-composer-model-open-list
                disabled={saving}
                onClick={() => setView("models")}
                className="flex min-w-0 flex-1 flex-col items-center rounded-xl bg-[var(--glass-tab-bg)] px-3 py-1.5 text-center transition-colors hover:bg-[var(--glass-tab-bg-hover)] disabled:opacity-60"
              >
                <span className="truncate text-[13px] font-semibold leading-tight text-sky-600 dark:text-sky-400">
                  {currentEffortHeading}
                </span>
                <span className="mt-0.5 inline-flex max-w-full items-center gap-0.5 text-xs leading-tight text-[var(--color-text-secondary)]">
                  <span className="truncate">{currentModelDisplayName}</span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                </span>
              </button>
              <button
                type="button"
                data-composer-model-refresh
                disabled={saving || listing.status === "loading"}
                title={
                  listedRuntime
                    ? t("runtimeModelsRefresh")
                    : t("runtimeModelDefault", { runtime: display.runtimeLabel })
                }
                aria-label={
                  listedRuntime
                    ? t("runtimeModelsRefresh")
                    : t("runtimeModelDefault", { runtime: display.runtimeLabel })
                }
                onClick={() => {
                  if (listedRuntime) {
                    void loadModels(true);
                  } else {
                    applySelection({ model: "", effort: "" });
                  }
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
              >
                <RotateCw
                  className={classNames("h-4 w-4", listing.status === "loading" && "animate-spin")}
                  strokeWidth={1.8}
                />
              </button>
            </div>

            {/* 离散分档思考强度滑块 */}
            <div className="px-0.5 pt-0.5">
              <div
                ref={trackRef}
                role="slider"
                tabIndex={saving ? -1 : 0}
                data-composer-effort-slider
                aria-label={t("runtimeEffort")}
                aria-valuemin={0}
                aria-valuemax={Math.max(0, effortStops.length - 1)}
                aria-valuenow={activeEffortIndex}
                aria-valuetext={currentEffortHeading}
                onPointerDown={(event) => {
                  if (saving) return;
                  draggingRef.current = true;
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  selectEffortFromClientX(event.clientX);
                }}
                onPointerMove={(event) => {
                  if (!draggingRef.current || saving) return;
                  selectEffortFromClientX(event.clientX);
                }}
                onPointerUp={(event) => {
                  draggingRef.current = false;
                  event.currentTarget.releasePointerCapture?.(event.pointerId);
                }}
                onPointerCancel={() => {
                  draggingRef.current = false;
                }}
                onKeyDown={(event) => {
                  if (saving || effortStops.length <= 1) return;
                  let nextIdx = activeEffortIndex;
                  if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                    nextIdx = Math.max(0, activeEffortIndex - 1);
                  } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                    nextIdx = Math.min(effortStops.length - 1, activeEffortIndex + 1);
                  } else if (event.key === "Home") {
                    nextIdx = 0;
                  } else if (event.key === "End") {
                    nextIdx = effortStops.length - 1;
                  } else {
                    return;
                  }
                  event.preventDefault();
                  applySelection({ model: draftModel, effort: effortStops[nextIdx] ?? "" });
                }}
                className="relative flex h-8 w-full cursor-pointer select-none items-center rounded-full bg-black/10 p-1 outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60 dark:bg-white/12"
              >
                {/* 蓝色已选进度条 */}
                <div
                  className="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-sky-500 transition-[width] duration-150"
                  style={{
                    width:
                      activeEffortIndex === 0
                        ? "2rem"
                        : `calc(${progressPct}% + ${1 - progressPct / 100}rem)`,
                  }}
                />
                {/* 刻度点 */}
                <div className="relative z-10 flex w-full items-center justify-between px-2.5">
                  {effortStops.map((stop, idx) => {
                    const isSelected = idx === activeEffortIndex;
                    const isPassed = idx < activeEffortIndex;
                    return (
                      <button
                        key={stop || "default"}
                        type="button"
                        tabIndex={-1}
                        data-composer-effort-stop={stop || "default"}
                        aria-label={stop ? formatEffortDisplay(stop) : currentEffortHeading}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!saving) applySelection({ model: draftModel, effort: stop });
                        }}
                        className="flex h-6 w-6 items-center justify-center rounded-full"
                      >
                        <span
                          className={classNames(
                            "h-1.5 w-1.5 rounded-full transition-opacity",
                            isSelected
                              ? "opacity-0"
                              : isPassed
                                ? "bg-white/60"
                                : "bg-[var(--color-text-tertiary)]/55",
                          )}
                        />
                      </button>
                    );
                  })}
                </div>
                {/* 白色滑块圆球 */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 z-20 h-8 w-8 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] ring-1 ring-black/5 transition-[left] duration-150"
                  style={{ left: `calc(${progressPct}% - ${(progressPct / 100) * 2}rem)` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between px-1 text-[10.5px] text-[var(--color-text-tertiary)]">
                <span>
                  {effortStops[0]
                    ? formatEffortDisplay(effortStops[0])
                    : t("common:default", { defaultValue: "默认" })}
                </span>
                <span>{formatEffortDisplay(effortStops[effortStops.length - 1] || "")}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2" data-composer-model-view="models">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1">
                {supportsSlider ? (
                  <button
                    type="button"
                    data-composer-model-back
                    onClick={() => setView("effort")}
                    aria-label={t("common:back", { defaultValue: "返回" })}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
                  >
                    <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
                  </button>
                ) : null}
                <span className="truncate text-xs font-medium text-[var(--color-text-secondary)]">
                  {t("runtimeModel")}
                </span>
              </div>
              {listedRuntime ? (
                <button
                  type="button"
                  data-composer-model-refresh
                  disabled={saving || listing.status === "loading"}
                  title={t("runtimeModelsRefresh")}
                  aria-label={t("runtimeModelsRefresh")}
                  onClick={() => void loadModels(true)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
                >
                  <RotateCw
                    className={classNames(
                      "h-3.5 w-3.5",
                      listing.status === "loading" && "animate-spin",
                    )}
                    strokeWidth={1.8}
                  />
                </button>
              ) : null}
            </div>

            {listing.status === "loading" ? (
              <p className="px-2 py-2 text-xs text-[var(--color-text-tertiary)]">
                {t("runtimeModelsLoading", { runtime: display.runtimeLabel })}
              </p>
            ) : null}
            {listing.status === "failed" ? (
              <p className="px-2 py-1 text-xs text-[var(--color-text-tertiary)]">
                {listing.notInstalled
                  ? t("runtimeModelsNotInstalled", { runtime: display.runtimeLabel })
                  : t("runtimeModelsFailed", {
                      runtime: display.runtimeLabel,
                      flag: modelFlag(modelRuntime),
                    })}
              </p>
            ) : null}

            <div className="max-h-52 space-y-0.5 overflow-y-auto pr-0.5" role="listbox">
              {modelChoices.map((item) => {
                const selected = item.id === draftModel;
                return (
                  <button
                    key={item.id || "__default__"}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-composer-model-option={item.id || "default"}
                    disabled={saving}
                    onClick={() => handleSelectModel(item.id)}
                    className={classNames(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                      selected
                        ? "bg-sky-500/12 font-medium text-sky-600 dark:bg-sky-400/15 dark:text-sky-300"
                        : "text-[var(--color-text-primary)] hover:bg-[var(--glass-tab-bg)]",
                    )}
                  >
                    <span className="truncate">{item.label}</span>
                    {selected ? <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} /> : null}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {error ? (
          <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </p>
        ) : null}

        {busyConfirmPending ? (
          <div
            data-composer-model-busy-confirm
            className="mt-2.5 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-[var(--color-text-primary)]"
          >
            <p className="leading-relaxed">
              {t("modals:codexVoiceAnalystSettingsDiscardConfirm", {
                defaultValue: "正在执行任务，保存并重启会中断当前回复。确认继续？",
              })}
            </p>
            <div className="flex justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => setBusyConfirmPending(false)}
              >
                {t("common:cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={saving}
                onClick={() => void handleSave(true)}
              >
                {saving ? t("common:loading") : t("runtimeModelSaveRestart")}
              </Button>
            </div>
          </div>
        ) : changed ? (
          <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-[var(--glass-border-subtle)] pt-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setDraft(savedCommand);
                setError("");
                setOpen(false);
              }}
            >
              {t("common:cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              data-composer-model-apply
              disabled={saving}
              onClick={() => void handleSave(false)}
            >
              {saving
                ? t("common:loading")
                : t(running ? "runtimeModelSaveRestart" : "runtimeModelSave")}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
