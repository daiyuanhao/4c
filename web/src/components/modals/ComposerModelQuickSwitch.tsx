import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronLeft, ChevronRight, RotateCw, Zap } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Button } from "../ui/button";
import { ModelSwitchConfirmation } from "./ModelSwitchConfirmation";
import type { ListedModelRuntime, RuntimeModel } from "../../services/api/system";
import type { RuntimeMode } from "../../types";
import { classNames } from "../../utils/classNames";
import { defaultCommandForRuntime, formatRuntimeCommand } from "./runtimeProfileControlsModel";
import {
  CLAUDE_EFFORT_OPTIONS,
  CLAUDE_PRESET_MODELS,
  fetchCachedRuntimeModels,
  formatEffortDisplay,
  groupAntigravityModelFamilies,
  hasSeparateEffort,
  isModelRuntime,
  matchAntigravityModel,
  modelFlag,
  parseComposerRuntimeDisplay,
  readCachedRuntimeModels,
  readEffort,
  readModel,
  splitAntigravityModelLabel,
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
  /** 运行中会话后端上报的真实模型 ID/名称。 */
  effectiveModel?: string | null;
  /** 运行中会话后端上报的真实思考强度。 */
  effectiveEffort?: string | null;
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
const EMPTY_MODELS: RuntimeModel[] = [];

/**
 * Chet 与 Group 输入栏共用的「模型 & 思考强度」快切浮层：
 * - 严格只改当前 Runtime 的模型与思考强度，不切换 Runtime；
 * - 挂载后静默预热模块级模型列表缓存，使默认配置成员也能在胶囊直接展示真实默认模型与思考强度；
 * - Codex / Claude 及带多档思考强度的 Antigravity 模型系列均支持同款离散分档滑块与简洁模型选择列表。
 */
export const ComposerModelQuickSwitch = memo(function ComposerModelQuickSwitch({
  runtime,
  runtimeMode,
  command,
  modelLabel,
  effectiveModel,
  effectiveEffort,
  subjectLabel,
  canSwitch,
  running = false,
  disabled = false,
  pillAttribute,
  onSaveCommand,
}: ComposerModelQuickSwitchProps) {
  const { t } = useTranslation("actors");
  const normalizedRuntime = String(runtime || "").trim();
  const modelRuntime: ModelRuntime | null = isModelRuntime(normalizedRuntime)
    ? normalizedRuntime
    : null;
  const interactive = Boolean(canSwitch && modelRuntime && onSaveCommand);

  const savedCommand = useMemo(() => {
    const formatted = formatRuntimeCommand(command);
    if (formatted) return formatted;
    return modelRuntime ? defaultCommandForRuntime(modelRuntime, runtimeMode) : "";
  }, [command, modelRuntime, runtimeMode]);

  const listedRuntime: ListedModelRuntime | null =
    modelRuntime && modelRuntime !== "claude" ? modelRuntime : null;
  const [listing, setListing] = useState<Listing>(() => {
    if (!listedRuntime) return { status: "ready", models: CLAUDE_PRESET_MODELS };
    const cached = readCachedRuntimeModels(listedRuntime);
    return cached ? { status: "ready", models: cached } : { status: "idle" };
  });

  const loadModels = useCallback(
    async (refresh: boolean) => {
      if (!listedRuntime) return;
      if (refresh || !readCachedRuntimeModels(listedRuntime)) {
        setListing({ status: "loading" });
      }
      const outcome = await fetchCachedRuntimeModels(listedRuntime, refresh);
      setListing(
        outcome.ok
          ? { status: "ready", models: outcome.models }
          : { status: "failed", notInstalled: outcome.notInstalled },
      );
    },
    [listedRuntime],
  );

  // Runtime 切换时优先复用已拉取过的模块级缓存，不在普通挂载时偷偷启动本机 CLI。
  useEffect(() => {
    if (!listedRuntime) {
      setListing({ status: "ready", models: CLAUDE_PRESET_MODELS });
      return;
    }
    const cached = readCachedRuntimeModels(listedRuntime);
    setListing(cached ? { status: "ready", models: cached } : { status: "idle" });
  }, [listedRuntime]);

  const models = listing.status === "ready" ? listing.models : EMPTY_MODELS;
  const defaultWord = t("runtimeEffortDefault");
  const display = useMemo(
    () =>
      parseComposerRuntimeDisplay({
        runtime: normalizedRuntime,
        command,
        modelLabel,
        effectiveModel,
        effectiveEffort,
        models,
        defaultText: defaultWord,
      }),
    [normalizedRuntime, command, modelLabel, effectiveModel, effectiveEffort, models, defaultWord],
  );

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(savedCommand);
  const [view, setView] = useState<"effort" | "models">("effort");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [busyConfirmPending, setBusyConfirmPending] = useState(false);

  const isAntigravity = modelRuntime === "antigravity";
  const draftModel = readModel(draft);
  const draftEffort = modelRuntime ? readEffort(modelRuntime, draft) : "";
  const liveModel = String(effectiveModel || "").trim();
  const liveEffort = String(effectiveEffort || "").trim();
  const defaultModel = models.find((item) => item.is_default);
  // Antigravity 真实 agy 握手会返回拆分形式（model="gemini-4-neon" + effort="high"），
  // 命令里是拼接形式（"gemini-4-neon-high"）；未改动草稿且命令缺省模型时按后端真实值对齐选中态。
  const effectiveAgyEntry = useMemo(() => {
    if (!isAntigravity) return undefined;
    if (draftModel) return matchAntigravityModel(models, draftModel, "");
    if (liveModel) return matchAntigravityModel(models, liveModel, liveEffort);
    return undefined;
  }, [draftModel, isAntigravity, liveEffort, liveModel, models]);
  const selectedAgyId = effectiveAgyEntry?.id || draftModel;
  const currentModelEntry = isAntigravity
    ? effectiveAgyEntry
    : models.find((item) => item.id.toLowerCase() === (draftModel || liveModel).toLowerCase()) ||
      (draftModel ? undefined : defaultModel);

  // Antigravity 按模型系列聚合（如 Gemini Neon -> Low / Medium / High / XHigh）
  const agyFamilies = useMemo(
    () => (isAntigravity ? groupAntigravityModelFamilies(models) : []),
    [isAntigravity, models],
  );
  const currentAgyFamily = useMemo(() => {
    if (!isAntigravity || !selectedAgyId) return undefined;
    return agyFamilies.find(
      (family) =>
        family.directId === selectedAgyId ||
        family.variants.some((variant) => variant.id === selectedAgyId),
    );
  }, [agyFamilies, isAntigravity, selectedAgyId]);
  const currentAgyVariant = useMemo(() => {
    if (!currentAgyFamily || !selectedAgyId) return undefined;
    return currentAgyFamily.variants.find((variant) => variant.id === selectedAgyId);
  }, [currentAgyFamily, selectedAgyId]);

  // 统一抽象滑块档位：Codex/Claude 走 `"" + efforts`，Antigravity 选中多档系列时走该系列的 variants。
  const effortStops = useMemo<Array<{ key: string; label: string; apply: () => void }>>(() => {
    if (!modelRuntime) return [];
    if (isAntigravity) {
      if (!currentAgyFamily || currentAgyFamily.variants.length <= 1) return [];
      return currentAgyFamily.variants.map((variant) => ({
        key: variant.effort,
        label: formatEffortDisplay(variant.effort),
        apply: () => {
          setError("");
          setBusyConfirmPending(false);
          setDraft(
            withModelSelection(
              "antigravity",
              draft.trim() || defaultCommandForRuntime("antigravity", runtimeMode),
              { model: variant.id, effort: "" },
            ),
          );
        },
      }));
    }
    if (!hasSeparateEffort(modelRuntime)) return [];
    const rawEfforts = currentModelEntry
      ? currentModelEntry.efforts
      : modelRuntime === "claude"
        ? CLAUDE_EFFORT_OPTIONS
        : CODEX_FALLBACK_EFFORTS;
    if (rawEfforts.length === 0) return [];
    const values = ["", ...rawEfforts.map((item) => item.value)];
    if (draftEffort && !values.includes(draftEffort)) values.push(draftEffort);
    const defaultEffortHint = (!draftModel && liveEffort) || currentModelEntry?.default_effort;
    return values.map((stop) => ({
      key: stop || "default",
      label: stop
        ? formatEffortDisplay(stop)
        : defaultEffortHint
          ? t("runtimeEffortDefaultNamed", { name: formatEffortDisplay(defaultEffortHint) })
          : defaultWord,
      apply: () => {
        setError("");
        setBusyConfirmPending(false);
        setDraft(
          withModelSelection(
            modelRuntime,
            draft.trim() || defaultCommandForRuntime(modelRuntime, runtimeMode),
            { model: draftModel, effort: stop },
          ),
        );
      },
    }));
  }, [
    currentAgyFamily,
    currentModelEntry,
    defaultWord,
    draft,
    draftEffort,
    draftModel,
    isAntigravity,
    liveEffort,
    modelRuntime,
    runtimeMode,
    t,
  ]);

  const supportsSlider = effortStops.length > 1;
  const effectiveView: "effort" | "models" = supportsSlider ? view : "models";

  const activeEffortKey = isAntigravity
    ? currentAgyVariant?.effort || ""
    : draftEffort || "default";
  const activeEffortIndex = Math.max(
    0,
    effortStops.findIndex((stop) => stop.key === activeEffortKey),
  );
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
      // 优先以 "effort" 打开：无可用滑块时 effectiveView 自动回落为 "models"，
      // 一旦 Antigravity/Codex 列表就绪且该模型含多档思考强度即可无缝呈现滑块。
      setView("effort");
      if (listedRuntime && listing.status !== "ready") {
        void loadModels(false);
      }
    }
    setOpen(nextOpen);
  };

  const handleSave = async (allowDiscardBusy = false) => {
    if (!onSaveCommand || saving || (!changed && !(allowDiscardBusy && busyConfirmPending))) return;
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
        setBusyConfirmPending(false);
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
      // The stop centres run from one thumb radius inside each end of the track.
      const travel = rect.width - rect.height;
      if (travel <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left - rect.height / 2) / travel));
      const idx = Math.round(ratio * (effortStops.length - 1));
      const targetStop = effortStops[idx];
      if (targetStop && idx !== activeEffortIndex) {
        targetStop.apply();
      }
    },
    [activeEffortIndex, effortStops],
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

  const currentEffortHeading =
    effortStops[activeEffortIndex]?.label ||
    (draftEffort ? formatEffortDisplay(draftEffort) : defaultWord);

  const currentModelDisplayName = isAntigravity
    ? currentAgyFamily?.family ||
      (selectedAgyId || liveModel
        ? splitAntigravityModelLabel(currentModelEntry?.label || selectedAgyId || liveModel).family
        : t("runtimeModelDefault", { runtime: display.runtimeLabel }))
    : draftModel
      ? currentModelEntry?.label || draftModel
      : liveModel
        ? currentModelEntry?.label || liveModel
        : defaultModel
          ? defaultModel.label
          : t("runtimeModelDefault", { runtime: display.runtimeLabel });

  const modelChoices: Array<{
    key: string;
    id: string;
    label: string;
    selected: boolean;
    hasSlider: boolean;
  }> = isAntigravity
    ? [
        {
          key: "__default__",
          id: "",
          label: t("runtimeModelDefault", { runtime: display.runtimeLabel }),
          selected: !selectedAgyId,
          hasSlider: false,
        },
        ...agyFamilies.map((family) => {
          if (family.directId) {
            return {
              key: family.directId,
              id: family.directId,
              label: family.family,
              selected: selectedAgyId === family.directId,
              hasSlider: false,
            };
          }
          // 切换模型系列时优先保留当前思考强度（如之前是 High），否则选 High / 第一档。
          const preferred =
            family.variants.find((item) => item.effort === currentAgyVariant?.effort) ||
            family.variants.find((item) => item.effort === "high") ||
            family.variants[0];
          return {
            key: family.family,
            id: preferred.id,
            label: family.family,
            selected: currentAgyFamily?.family === family.family,
            hasSlider: family.variants.length > 1,
          };
        }),
        ...(draftModel && !currentAgyFamily
          ? [
              {
                key: draftModel,
                id: draftModel,
                label: draftModel,
                selected: true,
                hasSlider: false,
              },
            ]
          : []),
      ]
    : [
        {
          key: "__default__",
          id: "",
          label: defaultModel
            ? t("runtimeModelDefaultNamed", {
                runtime: display.runtimeLabel,
                name: defaultModel.label,
              })
            : t("runtimeModelDefault", { runtime: display.runtimeLabel }),
          selected: !draftModel,
          hasSlider: hasSeparateEffort(modelRuntime) && (defaultModel?.efforts.length ?? 1) > 0,
        },
        ...models.map((item) => ({
          key: item.id,
          id: item.id,
          label: item.label,
          selected: item.id === draftModel,
          hasSlider: hasSeparateEffort(modelRuntime) && item.efforts.length > 0,
        })),
        ...(draftModel && !models.some((item) => item.id === draftModel)
          ? [
              {
                key: draftModel,
                id: draftModel,
                label: draftModel,
                selected: true,
                hasSlider: hasSeparateEffort(modelRuntime),
              },
            ]
          : []),
      ];

  const handleSelectModel = (choice: (typeof modelChoices)[number]) => {
    if (isAntigravity) {
      applySelection({ model: choice.id, effort: "" });
      if (choice.hasSlider) setView("effort");
      return;
    }
    const targetEntry =
      models.find((item) => item.id === choice.id) || (choice.id ? undefined : defaultModel);
    const targetEfforts =
      targetEntry?.efforts ??
      (modelRuntime === "claude"
        ? CLAUDE_EFFORT_OPTIONS
        : hasSeparateEffort(modelRuntime)
          ? CODEX_FALLBACK_EFFORTS
          : []);
    const keepEffort =
      draftEffort && targetEfforts.some((item) => item.value === draftEffort) ? draftEffort : "";
    applySelection({ model: choice.id, effort: keepEffort });
    if (hasSeparateEffort(modelRuntime) && targetEfforts.length > 0) {
      setView("effort");
    }
  };

  const progressPct =
    effortStops.length > 1 ? (activeEffortIndex / (effortStops.length - 1)) * 100 : 0;
  const atPeak = supportsSlider && activeEffortIndex === effortStops.length - 1;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          {...pillDataProp}
          disabled={disabled}
          title={tooltip}
          aria-label={t("runtimeModelSwitch", { model: display.summary })}
          className="relative inline-flex h-7 !min-h-0 !min-w-0 max-w-[20rem] max-sm:max-w-[10.5rem] items-center rounded-full px-2.5 text-xs transition-colors after:absolute after:-inset-y-1.5 after:-inset-x-0.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] disabled:opacity-50"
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
          <div
            className="space-y-3"
            data-composer-model-view="effort"
            data-composer-effort-peak={atPeak || undefined}
          >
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
                <span
                  className={classNames(
                    "truncate text-[13px] font-semibold leading-tight transition-colors",
                    atPeak
                      ? "text-violet-700 dark:text-violet-400"
                      : "text-sky-600 dark:text-sky-400",
                  )}
                >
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
                className="relative flex h-8 w-8 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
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
                  effortStops[nextIdx]?.apply();
                }}
                className="relative flex h-8 w-full cursor-pointer touch-pan-y select-none items-center rounded-full bg-black/10 p-1 outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60 dark:bg-white/12"
              >
                {/* The decorative layer tracks the fill without changing pointer geometry. */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden rounded-full bg-sky-500 transition-[width] duration-150"
                  style={{
                    width:
                      activeEffortIndex === 0
                        ? "2rem"
                        : `calc(${progressPct}% + ${1 - progressPct / 100}rem)`,
                  }}
                >
                  <span className="composer-effort-sky" />
                </div>
                {/* 刻度点（使用 span 避免触屏下全局 button min-width: 44px 撑爆轨道） */}
                <div className="relative z-10 flex w-full items-center justify-between">
                  {effortStops.map((stop, idx) => {
                    const isSelected = idx === activeEffortIndex;
                    const isPassed = idx < activeEffortIndex;
                    return (
                      <span
                        key={stop.key}
                        role="presentation"
                        data-composer-effort-stop={stop.key}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!saving) stop.apply();
                        }}
                        className="flex h-6 w-6 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-full"
                      >
                        <span
                          className={classNames(
                            "h-1.5 w-1.5 rounded-full transition-[opacity,transform]",
                            isSelected
                              ? "opacity-0"
                              : isPassed
                                ? "bg-white/60"
                                : "bg-[var(--color-text-tertiary)]/55",
                          )}
                        />
                      </span>
                    );
                  })}
                </div>
                {/* 白色滑块圆球 */}
                <span
                  aria-hidden="true"
                  data-composer-effort-thumb
                  className="pointer-events-none absolute top-0 z-20 h-8 w-8 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] ring-1 ring-black/5 transition-[left] duration-150"
                  style={{ left: `calc(${progressPct}% - ${(progressPct / 100) * 2}rem)` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between px-1 text-[10.5px] text-[var(--color-text-tertiary)]">
                <span>{effortStops[0]?.label || defaultWord}</span>
                <span>{effortStops[effortStops.length - 1]?.label || ""}</span>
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
                    className="relative flex h-7 w-7 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)]"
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
                  className="relative flex h-7 w-7 !min-h-0 !min-w-0 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-[var(--glass-tab-bg)] hover:text-[var(--color-text-primary)] disabled:opacity-40"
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
              {modelChoices.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={item.selected}
                  data-composer-model-option={item.id || "default"}
                  disabled={saving}
                  onClick={() => handleSelectModel(item)}
                  className={classNames(
                    "flex w-full !min-h-9 !min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                    item.selected
                      ? "bg-sky-500/12 font-medium text-sky-600 dark:bg-sky-400/15 dark:text-sky-300"
                      : "text-[var(--color-text-primary)] hover:bg-[var(--glass-tab-bg)]",
                  )}
                >
                  <span className="truncate">{item.label}</span>
                  {item.selected ? (
                    <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} />
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        )}

        {error ? (
          <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">
            {error}
          </p>
        ) : null}

        {busyConfirmPending ? (
          <ModelSwitchConfirmation
            memberName={
              pillAttribute === "data-composer-runtime-pill"
                ? subjectLabel || display.runtimeLabel
                : undefined
            }
            saving={saving}
            onCancel={() => setBusyConfirmPending(false)}
            onConfirm={() => void handleSave(true)}
          />
        ) : (
          /* 底部操作栏常驻固定高度，避免拖动滑块时 side="top" 浮层突然增高导致滑块在手指下跳动 */
          <div className="mt-3 flex items-center justify-end gap-1.5 border-t border-[var(--glass-border-subtle)] pt-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="!h-8 !min-h-8"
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
              className="!h-8 !min-h-8"
              data-composer-model-apply
              disabled={!changed || saving}
              onClick={() => void handleSave(false)}
            >
              {saving
                ? t("common:loading")
                : t(
                    running && !(isAntigravity && Boolean(draftModel))
                      ? "runtimeModelSaveRestart"
                      : "runtimeModelSave",
                  )}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
