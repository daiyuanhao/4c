import { describe, expect, it } from "vite-plus/test";

import {
  getSidebarReorderActivation,
  groupSidebarListClass,
  sidebarGroupInitials,
} from "./groupSidebarModel";

describe("sidebarGroupInitials", () => {
  it.each([
    ["ts-im", "TI"],
    ["ts-clash", "TC"],
    ["truesight-api", "TA"],
    ["AdStudio", "AS"],
    ["  Browser Hand  ", "BH"],
    ["  基础设施  ", "基础"],
    ["🪴", "🪴"],
    ["A", "A"],
    ["", "#"],
  ])("uses a compact label for %s", (name, expected) => {
    expect(sidebarGroupInitials(name)).toBe(expected);
  });
});

describe("getSidebarReorderActivation", () => {
  it("disables reordering when collapsed or read-only", () => {
    expect(getSidebarReorderActivation({ isCollapsed: true, readOnly: false })).toBe("disabled");
    expect(getSidebarReorderActivation({ isCollapsed: false, readOnly: true })).toBe("disabled");
  });

  // The collapsed rail and the expanded list get different padding; the safe-area inset is what
  // keeps the last row above the home indicator in both.
});

describe("groupSidebarListClass", () => {
  it("indents expanded group lists inside the section header while leaving collapsed rails centered", () => {
    expect(groupSidebarListClass(false, true)).toContain("pl-2");
    expect(groupSidebarListClass(false)).not.toContain("pl-2");
    expect(groupSidebarListClass(true, true)).not.toContain("pl-2");
  });
});
