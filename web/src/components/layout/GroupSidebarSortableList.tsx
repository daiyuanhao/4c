import { groupConnectionCount, type GroupConnectionSummary } from "../../features/connect/protocol";
import {
  DndContext,
  DragOverlay,
  useDndContext,
  closestCenter,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useCallback } from "react";
import { createPortal } from "react-dom";
import { GroupMeta } from "../../types";
import { SortableGroupItem } from "./SortableGroupItem";
import type { GroupMenuActionItem } from "./useGroupMenu";
import { getSidebarSensorActivationConstraints, groupSidebarListClass } from "./groupSidebarModel";

// The default 20% zone scrolls several rows while aiming at a visible group.
// Keep vertical auto-scroll near the edge, including on long touch drags.
const sidebarAutoScroll = { threshold: { x: 0.2, y: 0.05 } };

interface GroupSidebarSortableListProps {
  groups: GroupMeta[];
  section: "working" | "archived";
  selectedGroupId: string;
  isDark: boolean;
  isCollapsed: boolean;
  readOnly?: boolean;
  menuActionLabel?: string;
  connectionsLabel?: string;
  connectionSummary?: GroupConnectionSummary | null;
  onOpenConnections?: (groupId: string) => void;
  menuAriaLabel?: string;
  /** Screen-reader instructions for a sortable row; replaces dnd-kit's default. */
  reorderInstructions?: string;
  onMenuAction?: (groupId: string) => void;
  runActionsFor?: (group: GroupMeta) => GroupMenuActionItem[];
  trailingActionsFor?: (group: GroupMeta) => GroupMenuActionItem[];
  onReorderSection: (section: "working" | "archived", fromIndex: number, toIndex: number) => void;
  onSelectGroup: (groupId: string) => void;
  onWarmGroup?: (groupId: string) => void;
  onClose: () => void;
}

export function GroupSidebarSortableList({
  groups,
  section,
  selectedGroupId,
  isDark,
  isCollapsed,
  readOnly,
  menuActionLabel,
  connectionsLabel,
  connectionSummary,
  onOpenConnections,
  menuAriaLabel,
  reorderInstructions,
  onMenuAction,
  runActionsFor,
  trailingActionsFor,
  onReorderSection,
  onSelectGroup,
  onWarmGroup,
  onClose,
}: GroupSidebarSortableListProps) {
  // Viewport width does not identify the input device: a narrow desktop or a
  // tablet may still use a mouse. Both sensors stay registered so each input
  // gets the activation gesture that suits it.
  const activation = getSidebarSensorActivationConstraints();
  // No KeyboardSensor: the row keeps Enter/Space for selection, so dnd-kit's
  // pick-up gesture can never start. Keyboard reordering is Alt+Arrow on the
  // row instead, wired through onMoveBy below.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: activation.mouse }),
    useSensor(TouchSensor, { activationConstraint: activation.touch }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const ids = groups.map((g) => String(g.group_id || ""));
      const oldIndex = ids.indexOf(String(active.id));
      const newIndex = ids.indexOf(String(over.id));
      if (oldIndex !== -1 && newIndex !== -1) {
        onReorderSection(section, oldIndex, newIndex);
      }
    },
    [groups, onReorderSection, section],
  );

  const macOverlay =
    typeof document !== "undefined" && document.documentElement.dataset.desktopShell === "macos";
  const sortableIds = groups.map((g) => String(g.group_id || ""));
  const isArchivedSection = section === "archived";

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      autoScroll={sidebarAutoScroll}
      onDragEnd={handleDragEnd}
      accessibility={
        reorderInstructions
          ? { screenReaderInstructions: { draggable: reorderInstructions } }
          : undefined
      }
    >
      <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
        <div className={groupSidebarListClass(isCollapsed, true)}>
          {groups.map((group, index) => {
            const gid = String(group.group_id || "");
            return (
              <SortableGroupItem
                key={gid}
                group={group}
                isActive={gid === selectedGroupId}
                isDark={isDark}
                isCollapsed={isCollapsed}
                isArchived={isArchivedSection}
                dragDisabled={!!readOnly}
                macOverlay={macOverlay}
                menuActionLabel={menuActionLabel}
                connectionsLabel={connectionsLabel}
                connection={groupConnectionCount(connectionSummary, gid)}
                onOpenConnections={onOpenConnections ? () => onOpenConnections(gid) : undefined}
                menuAriaLabel={
                  menuAriaLabel ? `${menuAriaLabel} · ${group.title || gid}` : undefined
                }
                onMenuAction={onMenuAction ? () => onMenuAction(gid) : undefined}
                runActions={runActionsFor?.(group)}
                trailingActions={trailingActionsFor?.(group)}
                onMoveBy={(delta) => {
                  const target = index + delta;
                  if (target < 0 || target >= groups.length) return;
                  onReorderSection(section, index, target);
                }}
                onSelect={() => {
                  onSelectGroup(gid);
                  if (window.matchMedia("(max-width: 767px)").matches) onClose();
                }}
                onWarm={gid === selectedGroupId ? undefined : () => onWarmGroup?.(gid)}
              />
            );
          })}
        </div>
      </SortableContext>
      {macOverlay && <MacGroupDragPreview groups={groups} />}
    </DndContext>
  );
}

// In WKWebView the moving layer must be outside the scrolling rail. It has no
// controls and cannot catch the pointer while dragging or after a drop.
function MacGroupDragPreview({ groups }: { groups: GroupMeta[] }) {
  const { active } = useDndContext();
  const group = active && groups.find((item) => item.group_id === active.id);
  return createPortal(
    <DragOverlay dropAnimation={null} style={{ pointerEvents: "none" }}>
      {group ? (
        <div
          aria-hidden="true"
          data-sidebar-drag-preview=""
          className="flex h-full min-w-0 items-center rounded-lg bg-[var(--color-bg-elevated)] px-2 text-sm font-medium text-[var(--color-text-primary)] shadow-lg ring-1 ring-[var(--color-border-primary)]"
        >
          <span className="truncate">{group.title || group.group_id}</span>
        </div>
      ) : null}
    </DragOverlay>,
    document.body,
  );
}
