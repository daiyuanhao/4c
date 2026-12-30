import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useChetScope } from "./chetScope";

// The four-column texture contains the same 12 Bloub Core 3.0.1 Plush
// renders as iPhone, sampled at icon size with the eyes on a separate layer.
export const chetCoats = [
  ["ink", "#FFFFFF"],
  ["black", "#000000"],
  ["brown", "#A36E3A"],
  ["red", "#FE3342"],
  ["orange", "#FD690D"],
  ["amber", "#F79411"],
  ["green", "#13C16F"],
  ["turquoise", "#15BAA6"],
  ["blue", "#1F87FC"],
  ["purple", "#935EFD"],
  ["pink", "#FD369B"],
  ["gray", "#777777"],
] as const;
export type Coat = (typeof chetCoats)[number][0];

const useCoats = create<{ colors: Record<string, Coat> }>()(
  persist(() => ({ colors: {} }), { name: "cccc.chet.coats.v1" }),
);

export function useChetCoat(chetId?: string) {
  const scope = useChetScope();
  const key = chetId ?? scope?.id ?? "";
  const value = useCoats((s) => s.colors?.[key]);
  return chetCoats.find(([name]) => name === value) ?? chetCoats[0];
}

export function chooseChetCoat(chetId: string, color: Coat) {
  useCoats.setState((s) => ({ colors: { ...s.colors, [chetId]: color } }));
}
