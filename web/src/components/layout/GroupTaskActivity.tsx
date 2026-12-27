import { useTranslation } from "react-i18next";
import { useLiveActorStatus } from "./groupActorStatusModel";
import type { TaskActivityLink } from "./useTaskActivityLinks";

export function GroupTaskActivity({
  groupId,
  activity,
}: {
  groupId: string;
  activity: TaskActivityLink;
}) {
  const { t } = useTranslation(["actors", "chat"]);
  const { working } = useLiveActorStatus(groupId, activity.actor);
  if (!working) return null;
  if (!activity.linked) {
    return (
      <span data-task-activity="member" className="shrink-0">
        {t("chat:tasksPanel.memberBusy")}
      </span>
    );
  }
  return (
    <span
      data-task-activity="working"
      className="inline-flex shrink-0 items-center gap-1.5 text-emerald-700 dark:text-emerald-400"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t("actors:working")}
    </span>
  );
}
