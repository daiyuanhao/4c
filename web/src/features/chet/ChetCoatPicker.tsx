import { useTranslation } from "react-i18next";
import { Popover, PopoverTrigger, PopoverContent } from "../../components/ui/popover";
import { CheckIcon } from "../../components/Icons";
import { ChetHead } from "./ChetHead";
import { useChetScope } from "./chetScope";
import { chetCoats, chooseChetCoat, useChetCoat } from "./chetCoat";
import type { StateId } from "@meowsora/bloub-react";

export function ChetCoatPicker({
  size,
  state,
  working,
}: {
  size: number;
  state: StateId;
  working: boolean;
}) {
  const { t } = useTranslation("modals");
  const scope = useChetScope();
  const [selected, hex] = useChetCoat();
  const label = t("chet.avatarColor");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="flex shrink-0 items-center justify-center rounded-full outline-offset-2 hover:bg-[var(--color-bg-hover)] max-[350px]:hidden"
        >
          <ChetHead size={size} state={state} working={working} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-64 rounded-2xl p-3">
        <div className="flex items-center justify-between px-1 text-sm font-medium">
          {label}
          <span className="font-mono text-xs text-[var(--color-text-secondary)]">{hex}</span>
        </div>
        <div className="mx-auto my-2 flex justify-center">
          <ChetHead size={96} />
        </div>
        <div className="grid grid-cols-6 gap-y-1" role="group" aria-label={label}>
          {chetCoats.map(([id, color]) => (
            <button
              key={id}
              type="button"
              title={color}
              aria-label={color}
              aria-pressed={selected === id}
              className="flex h-9 items-center justify-center rounded-full"
              onClick={() => chooseChetCoat(scope?.id ?? "", id)}
            >
              <span
                className="flex size-7 items-center justify-center rounded-full border border-[var(--glass-border-subtle)]"
                style={{
                  backgroundColor: color,
                  color: id === "ink" ? "black" : "white",
                  outline: selected === id ? "1.5px solid var(--color-text-primary)" : undefined,
                  outlineOffset: 2,
                }}
              >
                {selected === id ? <CheckIcon size={16} /> : null}
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
