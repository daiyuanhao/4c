import { useGroupWarmIntent } from "./useGroupWarmIntent";
import { memo } from "react";
import { HoverTooltip } from "../HoverTooltip";
import { defaultAvatarBadgeColor } from "../../utils/actorAvatarBadge";
import { GroupActorStatusBars } from "./GroupActorStatusBars";
import { useTranslation } from "react-i18next";
import {
  formatSidebarGroupTooltip,
  sidebarGroupInitials,
  groupSidebarButtonClass,
  groupSidebarNameClass,
  groupSidebarRowClass,
} from "./groupSidebarModel";
import { GroupArchiveIcon, GroupArchiveRestoreIcon } from "../Icons";
import { useGroupConnectionMenuItem } from "../../features/connect/groupConnectionMenuItem";
import type { GroupConnectionCount } from "../../features/connect/protocol";
import { GroupMeta } from "../../types";
import { GROUP_STATUS_LABEL_KEYS, getGroupStatusFromSource } from "../../utils/groupStatus";
import { classNames } from "../../utils/classNames";
import { GroupItemMenuTrigger } from "./GroupItemMenuTrigger";
import { useGroupMenu, type GroupMenuActionItem } from "./useGroupMenu";
import { GroupPendingIndicator } from "../../features/pendingReplies/PendingIndicator";
import { usePendingGroupLabel } from "../../features/pendingReplies/usePendingGroupLabel";
import { useVoiceCallMarks } from "../../features/codexVoice/useVoiceCallTargetMarks";
import { VoiceCallTargetBadge } from "../../features/codexVoice/voiceCallMark";
import { SharedGroupBadge } from "../../features/sharedGroups/SharedGroupBadge";
import { useSharedGroupLabel } from "../../features/sharedGroups/useSharedGroupLabel";

interface GroupSidebarItemProps {
  group: GroupMeta;
  isActive: boolean;
  isCollapsed: boolean;
  isArchived?: boolean;
  menuActionLabel?: string;
  menuAriaLabel?: string;
  onMenuAction?: () => void;
  /** Launch/pause/stop entries for this group; listed before the other actions. */
  runActions?: GroupMenuActionItem[];
  /** Destructive entries for this group; listed after the other actions. */
  trailingActions?: GroupMenuActionItem[];
  connectionsLabel?: string;
  connection?: GroupConnectionCount;
  onOpenConnections?: () => void;
  onSelect: () => void;
  onWarm?: () => void;
}

export const GroupSidebarItem = memo(function GroupSidebarItem({
  group,
  isActive,
  isCollapsed,
  isArchived = false,
  menuActionLabel,
  menuAriaLabel,
  onMenuAction,
  runActions,
  trailingActions,
  connectionsLabel,
  connection,
  onOpenConnections,
  onSelect,
  onWarm,
}: GroupSidebarItemProps) {
  const gid = String(group.group_id || "");
  const warmIntent = useGroupWarmIntent(gid, onWarm);
  const collapsedLabel = usePendingGroupLabel(gid, group.title || gid);
  const connectionItems = useGroupConnectionMenuItem(
    connectionsLabel,
    connection,
    onOpenConnections,
  );
  const menu = useGroupMenu(menuAriaLabel || menuActionLabel || "", [
    ...(runActions ?? []),
    ...connectionItems,
    ...(onMenuAction && menuActionLabel
      ? [
          {
            label: menuActionLabel,
            icon: isArchived ? (
              <GroupArchiveRestoreIcon size={15} />
            ) : (
              <GroupArchiveIcon size={15} />
            ),
            onClick: onMenuAction,
          },
        ]
      : []),
    ...(trailingActions ?? []),
  ]);
  const { t } = useTranslation("layout");
  const status = getGroupStatusFromSource(group);
  const groupTitle = group.title || gid;
  // The realtime voice is talking to a member of this Group: the same mark as the member's tile.
  const inVoiceCall = useVoiceCallMarks(gid);
  const inVoiceCallLabel = inVoiceCall ? t("chat:voiceCall.inCall") : "";
  const { sharedLabel, readOnlyLabel } = useSharedGroupLabel(group);
  const rowTitle = [
    formatSidebarGroupTooltip(groupTitle, t(GROUP_STATUS_LABEL_KEYS[status.key])),
    sharedLabel,
    inVoiceCallLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  if (isCollapsed) {
    const initial = sidebarGroupInitials(groupTitle);
    return (
      <HoverTooltip label={rowTitle} placement="right" openOnFocus>
        {(getReferenceProps, setReference) => (
          <button
            type="button"
            ref={setReference}
            {...getReferenceProps({ onClick: onSelect, ...warmIntent })}
            data-sidebar-group-row="collapsed"
            data-sidebar-group-status={status.key}
            data-avatar-badge-color={defaultAvatarBadgeColor(gid)}
            aria-current={isActive ? "page" : undefined}
            className={classNames(
              "sidebar-rail-group",
              isActive ? "glass-group-item-active" : "glass-group-item",
            )}
            aria-label={[collapsedLabel, sharedLabel, inVoiceCallLabel].filter(Boolean).join(" · ")}
          >
            <span data-sidebar-group-name="">{initial}</span>
            {inVoiceCall ? (
              <VoiceCallTargetBadge
                small
                label={inVoiceCallLabel}
                className="absolute bottom-0.5 right-0.5"
              />
            ) : null}
            <SharedGroupBadge label={sharedLabel} readOnlyLabel={readOnlyLabel} collapsed />
            <GroupPendingIndicator groupId={gid} collapsed />
          </button>
        )}
      </HoverTooltip>
    );
  }

  return (
    <div className="group/item relative">
      <div
        data-sidebar-group-row=""
        data-sidebar-group-status={status.key}
        className={classNames(
          groupSidebarRowClass,
          isActive ? "glass-group-item-active" : "glass-group-item",
          isArchived && !isActive && "opacity-90",
        )}
        onContextMenu={menu.onContextMenu}
      >
        <button
          type="button"
          role="button"
          aria-current={isActive ? "page" : undefined}
          title={rowTitle}
          className={groupSidebarButtonClass}
          onClick={onSelect}
          onKeyDown={menu.onKeyDown}
          {...warmIntent}
        >
          <div
            data-sidebar-group-main=""
            className="flex min-w-0 flex-1 flex-col items-start justify-center"
          >
            <span className="flex max-w-full min-w-0 items-center gap-1.5">
              <span
                data-sidebar-group-name=""
                className={classNames(
                  // One weight for every row, as in the sortable list, so choosing a Group does
                  // not shift its name.
                  groupSidebarNameClass,
                  isActive
                    ? "text-[rgb(35,36,37)] dark:text-white"
                    : "text-[var(--color-text-secondary)] group-hover/item:text-[var(--color-text-primary)]",
                )}
                title={rowTitle}
              >
                {groupTitle}
              </span>
              <SharedGroupBadge label={sharedLabel} readOnlyLabel={readOnlyLabel} />
              {inVoiceCall ? <VoiceCallTargetBadge label={inVoiceCallLabel} /> : null}
            </span>
            {/* One bar per member, as before the status line replaced them. */}
            <GroupActorStatusBars groupId={gid} className="mt-0.5" />
          </div>
          <span data-group-pending-slot="" className="ml-2 shrink-0 empty:hidden">
            <GroupPendingIndicator groupId={gid} />
          </span>
        </button>
        <div className="flex w-8 shrink-0 justify-end pointer-coarse:w-[44px]">
          {menu.available && (
            <GroupItemMenuTrigger
              touchTarget
              isActive={isActive}
              label={menuAriaLabel || menuActionLabel || connectionsLabel || ""}
              open={menu.open}
              onToggle={menu.toggle}
            />
          )}
        </div>
      </div>
      {menu.menu}
    </div>
  );
});
