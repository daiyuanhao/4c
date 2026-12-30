import CCCCCompanionCore
import Foundation

/// M4 原生工作台工具（任务板、成员管理、工作组管理）独立三语词条表。
///
/// Key 命名严格遵循全原生 iOS 约定（`tasks.*` / `members.*` / `settings.*` / `groups.*` / `runtime.*` / `common.*`），
/// 便于与 M6 `NativeWorkspaceStrings` 零成本合流对齐。
public enum WorkspaceToolsStrings {
    /// 返回当前语言对应的文案，并支持 `{key}` 占位符替换。
    public static func t(
        _ key: String,
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        args: [String: String] = [:]
    ) -> String {
        let entry = table[key]
        var text: String
        switch language.resolved {
        case .en:
            text = entry?.en ?? key
        case .zhHans:
            text = entry?.zhHans ?? entry?.en ?? key
        case .ja:
            text = entry?.ja ?? entry?.en ?? key
        }
        for (name, value) in args {
            text = text.replacingOccurrences(of: "{\(name)}", with: value)
        }
        return text
    }

    /// 供审计与 M6 词条表对齐检查使用。
    public static var allKeys: [String] {
        table.keys.sorted()
    }

    private struct Entry: Sendable {
        let en: String
        let zhHans: String
        let ja: String
    }

    private static let table: [String: Entry] = [
        // MARK: - Common
        "common.close": Entry(en: "Close", zhHans: "关闭", ja: "閉じる"),
        "common.cancel": Entry(en: "Cancel", zhHans: "取消", ja: "キャンセル"),
        "common.save": Entry(en: "Save", zhHans: "保存", ja: "保存"),
        "common.create": Entry(en: "Create", zhHans: "创建", ja: "作成"),
        "common.delete": Entry(en: "Delete", zhHans: "删除", ja: "削除"),
        "common.edit": Entry(en: "Edit", zhHans: "编辑", ja: "編集"),
        "common.refresh": Entry(en: "Refresh", zhHans: "刷新", ja: "更新"),
        "common.retry": Entry(en: "Retry", zhHans: "重试", ja: "再試行"),
        "common.loading": Entry(en: "Loading…", zhHans: "加载中…", ja: "読み込み中…"),
        "common.search": Entry(en: "Search", zhHans: "搜索", ja: "検索"),
        "common.done": Entry(en: "Done", zhHans: "完成", ja: "完了"),
        "common.confirm": Entry(en: "Confirm", zhHans: "确认", ja: "確認"),
        "common.none": Entry(en: "None", zhHans: "无", ja: "なし"),
        "common.default": Entry(en: "Default", zhHans: "默认", ja: "デフォルト"),
        "common.all": Entry(en: "All", zhHans: "全部", ja: "すべて"),
        "common.optional": Entry(en: "Optional", zhHans: "选填", ja: "任意"),
        "common.errorGeneric": Entry(en: "Something went wrong.", zhHans: "操作失败，请稍后重试。", ja: "処理に失敗しました。"),
        "common.authRequired": Entry(en: "Sign in to this host to continue.", zhHans: "请先登录主机管理员后再试。", ja: "続けるにはホストへログインしてください。"),
        "common.adminRequired": Entry(en: "Administrator access is required.", zhHans: "需要主机管理员权限。", ja: "管理者権限が必要です。"),
        "tasks.archiveInsteadHint": Entry(en: "Active or completed tasks keep their history. Archive instead of deleting.", zhHans: "已有执行记录的任务无法直接删除，请改为归档。", ja: "履歴のあるタスクは削除できません。アーカイブしてください。"),

        // MARK: - Tasks
        "tasks.title": Entry(en: "Tasks", zhHans: "任务板", ja: "タスク"),
        "tasks.newTask": Entry(en: "New Task", zhHans: "新建任务", ja: "新規タスク"),
        "tasks.editTask": Entry(en: "Edit Task", zhHans: "编辑任务", ja: "タスクを編集"),
        "tasks.searchPlaceholder": Entry(en: "Search tasks, assignees, notes…", zhHans: "搜索任务、负责人或备注…", ja: "タスク・担当者・メモを検索…"),
        "tasks.emptyTitle": Entry(en: "No tasks yet", zhHans: "暂无任务", ja: "タスクはまだありません"),
        "tasks.emptyFiltered": Entry(en: "No matching tasks", zhHans: "没有符合条件的任务", ja: "一致するタスクがありません"),
        "tasks.filterAll": Entry(en: "All", zhHans: "全部", ja: "すべて"),
        "tasks.filterActive": Entry(en: "In Progress", zhHans: "进行中", ja: "進行中"),
        "tasks.filterPlanned": Entry(en: "To Do", zhHans: "待办", ja: "未着手"),
        "tasks.filterDone": Entry(en: "Done", zhHans: "已完成", ja: "完了"),
        "tasks.filterAttention": Entry(en: "Needs Attention", zhHans: "需关注", ja: "要確認"),
        "tasks.sectionActive": Entry(en: "In Progress", zhHans: "进行中", ja: "進行中"),
        "tasks.sectionPlanned": Entry(en: "To Do", zhHans: "待办", ja: "未着手"),
        "tasks.sectionDone": Entry(en: "Completed", zhHans: "已完成", ja: "完了"),
        "tasks.sectionArchived": Entry(en: "Archived", zhHans: "已归档", ja: "アーカイブ済み"),
        "tasks.completedCollapsedHint": Entry(en: "{count} completed", zhHans: "{count} 项已完成", ja: "{count} 件完了"),
        "tasks.showCompleted": Entry(en: "Show completed", zhHans: "展开已完成", ja: "完了を表示"),
        "tasks.hideCompleted": Entry(en: "Hide completed", zhHans: "收起已完成", ja: "完了を折りたたむ"),
        "tasks.fieldTitle": Entry(en: "Title", zhHans: "标题", ja: "タイトル"),
        "tasks.fieldTitlePlaceholder": Entry(en: "What needs to get done?", zhHans: "输入任务标题", ja: "タスクの内容を入力"),
        "tasks.fieldStatus": Entry(en: "Status", zhHans: "状态", ja: "ステータス"),
        "tasks.fieldPriority": Entry(en: "Priority", zhHans: "优先级", ja: "優先度"),
        "tasks.fieldAssignee": Entry(en: "Assignee", zhHans: "负责人", ja: "担当者"),
        "tasks.fieldWaitingOn": Entry(en: "Waiting On", zhHans: "等待对象", ja: "待機対象"),
        "tasks.fieldOutcome": Entry(en: "Outcome", zhHans: "产出 / 验收标准", ja: "成果 / 完了条件"),
        "tasks.fieldOutcomePlaceholder": Entry(en: "Expected result or delivered summary", zhHans: "预期结果或交付说明", ja: "期待する結果や完了メモ"),
        "tasks.fieldNotes": Entry(en: "Notes", zhHans: "备注", ja: "メモ"),
        "tasks.fieldNotesPlaceholder": Entry(en: "Context, links, constraints…", zhHans: "补充背景、约束或上下文…", ja: "補足や制約事項…"),
        "tasks.fieldChecklist": Entry(en: "Checklist", zhHans: "检查清单", ja: "チェックリスト"),
        "tasks.addChecklistItem": Entry(en: "Add step", zhHans: "添加步骤", ja: "項目を追加"),
        "tasks.checklistPlaceholder": Entry(en: "Step description", zhHans: "步骤内容", ja: "手順を入力"),
        "tasks.unassigned": Entry(en: "Unassigned", zhHans: "未指派", ja: "未割当"),
        "tasks.assigneeUser": Entry(en: "You (user)", zhHans: "我 (user)", ja: "自分 (user)"),
        "tasks.priorityP0": Entry(en: "P0 · Critical", zhHans: "P0 · 紧急", ja: "P0 · 最優先"),
        "tasks.priorityP1": Entry(en: "P1 · High", zhHans: "P1 · 高", ja: "P1 · 高"),
        "tasks.priorityP2": Entry(en: "P2 · Normal", zhHans: "P2 · 中", ja: "P2 · 中"),
        "tasks.priorityP3": Entry(en: "P3 · Low", zhHans: "P3 · 低", ja: "P3 · 低"),
        "tasks.waitingNone": Entry(en: "None", zhHans: "无等待", ja: "なし"),
        "tasks.waitingUser": Entry(en: "Waiting on you", zhHans: "等你回复", ja: "ユーザー待ち"),
        "tasks.waitingActor": Entry(en: "Waiting on teammate", zhHans: "等成员处理", ja: "メンバー待ち"),
        "tasks.waitingExternal": Entry(en: "Waiting externally", zhHans: "等外部依赖", ja: "外部待ち"),
        "tasks.blockedBadge": Entry(en: "Blocked", zhHans: "已阻塞", ja: "ブロック中"),
        "tasks.handoffBadge": Entry(en: "Handoff → {target}", zhHans: "交接 → {target}", ja: "引継ぎ → {target}"),
        "tasks.jumpToMessage": Entry(en: "Jump to message", zhHans: "定位关联消息", ja: "関連メッセージへ"),
        "tasks.moveTo": Entry(en: "Move to", zhHans: "切换状态", ja: "ステータス変更"),
        "tasks.assignTo": Entry(en: "Assign to", zhHans: "指派给", ja: "担当者を変更"),
        "tasks.deleteConfirmTitle": Entry(en: "Delete this task?", zhHans: "删除该任务？", ja: "このタスクを削除しますか？"),
        "tasks.deleteConfirmMessage": Entry(en: "This action cannot be undone.", zhHans: "删除后无法恢复。", ja: "この操作は取り消せません。"),
        "tasks.conflictError": Entry(en: "Task was updated elsewhere. Refresh and try again.", zhHans: "任务已被其他人修改，请刷新后重试。", ja: "タスクが他で更新されました。再読み込みしてやり直してください。"),
        "tasks.titleRequired": Entry(en: "Please enter a task title.", zhHans: "请填写任务标题。", ja: "タスクのタイトルを入力してください。"),
        "tasks.checklistProgress": Entry(en: "{done}/{total} done", zhHans: "已完成 {done}/{total}", ja: "{done}/{total} 完了"),

        // MARK: - Members
        "members.title": Entry(en: "Members", zhHans: "群成员", ja: "メンバー"),
        "members.addMember": Entry(en: "Add Member", zhHans: "添加成员", ja: "メンバーを追加"),
        "members.editMember": Entry(en: "Edit Member", zhHans: "编辑成员", ja: "メンバーを編集"),
        "members.emptyTitle": Entry(en: "No members in this group", zhHans: "工作组暂无成员", ja: "メンバーはまだいません"),
        "members.sectionLocal": Entry(en: "Local Agents", zhHans: "本机成员", ja: "ローカルメンバー"),
        "members.sectionRemote": Entry(en: "Shared Group Remote", zhHans: "共享群远端成员", ja: "共有グループのリモート"),
        "members.modeAgent": Entry(en: "Agent", zhHans: "普通 Agent", ja: "エージェント"),
        "members.modeChet": Entry(en: "Invite Chet", zhHans: "拉 Chet 进群", ja: "Chet を招待"),
        "members.roleForeman": Entry(en: "Foreman", zhHans: "领班", ja: "フォアマン"),
        "members.rolePeer": Entry(en: "Peer", zhHans: "成员", ja: "ピア"),
        "members.badgeChet": Entry(en: "Chet", zhHans: "Chet", ja: "Chet"),
        "members.badgeRemote": Entry(en: "Remote", zhHans: "远端", ja: "リモート"),
        "members.stateWorking": Entry(en: "Working", zhHans: "忙碌中", ja: "作業中"),
        "members.stateFree": Entry(en: "Online", zhHans: "在线空闲", ja: "オンライン"),
        "members.stateBlocked": Entry(en: "Blocked", zhHans: "阻塞 / 待处理", ja: "ブロック中"),
        "members.stateStopped": Entry(en: "Stopped", zhHans: "已停止", ja: "停止中"),
        "members.stateUnknown": Entry(en: "Unknown", zhHans: "状态未知", ja: "不明"),
        "members.actionStart": Entry(en: "Start", zhHans: "启动", ja: "起動"),
        "members.actionStop": Entry(en: "Stop", zhHans: "停止", ja: "停止"),
        "members.actionRestart": Entry(en: "Restart", zhHans: "重启", ja: "再起動"),
        "members.actionStartAll": Entry(en: "Start All", zhHans: "全部启动", ja: "すべて起動"),
        "members.actionStopAll": Entry(en: "Stop All", zhHans: "全部停止", ja: "すべて停止"),
        "members.actionRemove": Entry(en: "Remove Member", zhHans: "移除成员", ja: "メンバーを削除"),
        "members.removeConfirmTitle": Entry(en: "Remove {name}?", zhHans: "移除 {name}？", ja: "{name} を削除しますか？"),
        "members.removeConfirmMessage": Entry(en: "The agent process will stop and be removed from this group.", zhHans: "将停止该成员进程并移出当前工作组。", ja: "プロセスを停止し、このグループから除外します。"),
        "members.fieldID": Entry(en: "Member ID", zhHans: "成员 ID", ja: "メンバー ID"),
        "members.fieldIDPlaceholder": Entry(en: "e.g. dev, reviewer, designer", zhHans: "例如 dev、reviewer、design", ja: "例: dev, reviewer"),
        "members.fieldTitle": Entry(en: "Display Name", zhHans: "显示名称", ja: "表示名"),
        "members.fieldTitlePlaceholder": Entry(en: "Optional display title", zhHans: "可选显示名称", ja: "任意の表示名"),
        "members.fieldRole": Entry(en: "Role", zhHans: "角色", ja: "役割"),
        "members.fieldChet": Entry(en: "Choose Chet", zhHans: "选择 Chet", ja: "Chet を選択"),
        "members.fieldMemoryShared": Entry(en: "Allow memory in shared group", zhHans: "在共享群中启用记忆", ja: "共有グループでメモリを使用"),
        "members.noChetAvailable": Entry(en: "No Chets available on this host.", zhHans: "本机暂无可拉入的 Chet。", ja: "利用可能な Chet がありません。"),
        "members.unreadCount": Entry(en: "{count} unread", zhHans: "{count} 未读", ja: "{count} 未読"),
        "members.workingOnTask": Entry(en: "Task {taskID}", zhHans: "处理 {taskID}", ja: "タスク {taskID}"),
        "members.remoteReadOnly": Entry(en: "Managed on {owner}'s host", zhHans: "由 {owner} 的主机托管", ja: "{owner} のホストで管理"),
        "members.idRequired": Entry(en: "Please enter a valid member ID.", zhHans: "请填写成员 ID。", ja: "メンバー ID を入力してください。"),
        "members.applyLive": Entry(en: "Apply model live without restarting", zhHans: "尽量热切模型（不重启会话）", ja: "再起動せずにモデルを切替"),

        // MARK: - Runtime & Models
        "runtime.label": Entry(en: "Runtime", zhHans: "运行时", ja: "ランタイム"),
        "runtime.mode": Entry(en: "Mode", zhHans: "运行模式", ja: "モード"),
        "runtime.modeDefault": Entry(en: "Standard", zhHans: "标准模式", ja: "標準"),
        "runtime.modeACP": Entry(en: "ACP Headless", zhHans: "ACP 无头模式", ja: "ACP ヘッドレス"),
        "runtime.model": Entry(en: "Model", zhHans: "模型", ja: "モデル"),
        "runtime.effort": Entry(en: "Thinking Effort", zhHans: "思考强度", ja: "思考レベル"),
        "runtime.command": Entry(en: "Launch Command", zhHans: "启动命令", ja: "起動コマンド"),
        "runtime.commandPlaceholder": Entry(en: "Leave empty to use runtime default", zhHans: "留空则使用 Runtime 默认命令", ja: "空欄でデフォルトを使用"),
        "runtime.available": Entry(en: "Installed", zhHans: "已安装", ja: "利用可能"),
        "runtime.unavailable": Entry(en: "Not installed", zhHans: "未安装", ja: "未導入"),
        "runtime.modelsLoading": Entry(en: "Fetching models…", zhHans: "正在读取模型列表…", ja: "モデルを取得中…"),
        "runtime.modelsFallback": Entry(en: "Showing built-in presets", zhHans: "当前显示内置预设", ja: "プリセットを表示中"),
        "runtime.refreshModels": Entry(en: "Refresh models", zhHans: "刷新模型", ja: "モデルを再取得"),
        "runtime.effortLow": Entry(en: "Low", zhHans: "低", ja: "低"),
        "runtime.effortMedium": Entry(en: "Medium", zhHans: "中", ja: "中"),
        "runtime.effortHigh": Entry(en: "High", zhHans: "高", ja: "高"),
        "runtime.effortXHigh": Entry(en: "Extra High", zhHans: "超高", ja: "最高"),
        "runtime.effortMax": Entry(en: "Max", zhHans: "极限", ja: "最大"),

        // MARK: - Group Settings & Creation
        "groups.createTitle": Entry(en: "New Group", zhHans: "新建工作组", ja: "新規グループ"),
        "groups.fieldName": Entry(en: "Group Name", zhHans: "工作组名称", ja: "グループ名"),
        "groups.fieldNamePlaceholder": Entry(en: "e.g. Mobile App, Release Prep", zhHans: "例如：移动端开发、版本发布", ja: "例: モバイル開発、リリース準備"),
        "groups.fieldTopic": Entry(en: "Topic", zhHans: "工作主题", ja: "トピック"),
        "groups.fieldTopicPlaceholder": Entry(en: "Short goal or context for this group", zhHans: "一句话描述本组目标", ja: "このグループの目的"),
        "groups.fieldPath": Entry(en: "Workspace Directory", zhHans: "工作目录", ja: "作業ディレクトリ"),
        "groups.fieldPathPlaceholder": Entry(en: "/path/to/project (optional)", zhHans: "/path/to/project（留空则自动创建）", ja: "/path/to/project（任意）"),
        "groups.fieldTemplate": Entry(en: "Template", zhHans: "模板预设", ja: "テンプレート"),
        "groups.templateBlank": Entry(en: "Blank", zhHans: "空白工作组", ja: "空のグループ"),
        "groups.templateEngineering": Entry(en: "Engineering", zhHans: "代码研发", ja: "開発"),
        "groups.templateResearch": Entry(en: "Research", zhHans: "研究分析", ja: "リサーチ"),
        "groups.templateOps": Entry(en: "Operations", zhHans: "发布与运维", ja: "運用・リリース"),
        "groups.nameRequired": Entry(en: "Please enter a group name.", zhHans: "请填写工作组名称。", ja: "グループ名を入力してください。"),

        "settings.title": Entry(en: "Group Settings", zhHans: "工作组设置", ja: "グループ設定"),
        "settings.sectionGeneral": Entry(en: "General", zhHans: "基本信息", ja: "基本情報"),
        "settings.sectionMessaging": Entry(en: "Messaging & Notices", zhHans: "协作与提醒", ja: "通知・送信設定"),
        "settings.sectionLifecycle": Entry(en: "Lifecycle & Archive", zhHans: "状态与归档", ja: "状態とアーカイブ"),
        "settings.sectionShared": Entry(en: "Shared Group", zhHans: "共享群成员", ja: "共有グループ"),
        "settings.sectionConnect": Entry(en: "Cross-Group Connections", zhHans: "跨群连接", ja: "グループ間接続"),
        "settings.groupState": Entry(en: "Group State", zhHans: "运行状态", ja: "稼働状態"),
        "settings.stateActive": Entry(en: "Active", zhHans: "运行中", ja: "アクティブ"),
        "settings.stateIdle": Entry(en: "Idle", zhHans: "空闲", ja: "アイドル"),
        "settings.statePaused": Entry(en: "Paused", zhHans: "已暂停", ja: "一時停止"),
        "settings.stateStopped": Entry(en: "Stopped", zhHans: "已停止", ja: "停止中"),
        "settings.defaultRecipient": Entry(en: "Default Recipient", zhHans: "默认收件人", ja: "既定の宛先"),
        "settings.recipientForeman": Entry(en: "Foreman (@foreman)", zhHans: "领班 (@foreman)", ja: "フォアマン (@foreman)"),
        "settings.recipientAll": Entry(en: "Everyone (@all)", zhHans: "全体成员 (@all)", ja: "全員 (@all)"),
        "settings.mailNoticeMinutes": Entry(en: "Mail reminder (min)", zhHans: "未读邮件提醒（分钟）", ja: "メール通知（分）"),
        "settings.idleNoticeSeconds": Entry(en: "Idle reminder (sec)", zhHans: "空闲后提醒（秒）", ja: "待機時通知（秒）"),
        "settings.replyNoticeMinutes": Entry(en: "Reply reminder (min)", zhHans: "待回复提醒（分钟）", ja: "返信リマインド（分）"),
        "settings.terminalVisibility": Entry(en: "Terminal Transcript", zhHans: "终端内容可见性", ja: "ターミナル可視範囲"),
        "settings.visibilityForeman": Entry(en: "Foreman only", zhHans: "仅领班可见", ja: "フォアマンのみ"),
        "settings.visibilityAll": Entry(en: "All members", zhHans: "全员可见", ja: "全メンバー"),
        "settings.visibilityNone": Entry(en: "Hidden", zhHans: "隐藏", ja: "非表示"),
        "settings.archiveGroup": Entry(en: "Archive Group", zhHans: "归档工作组", ja: "グループをアーカイブ"),
        "settings.restoreGroup": Entry(en: "Restore Group", zhHans: "恢复工作组", ja: "グループを復元"),
        "settings.archivedBadge": Entry(en: "Archived", zhHans: "已归档", ja: "アーカイブ済み"),
        "settings.archiveConfirmTitle": Entry(en: "Archive this group?", zhHans: "归档该工作组？", ja: "このグループをアーカイブしますか？"),
        "settings.archiveConfirmMessage": Entry(en: "It moves out of the main list and can be restored anytime.", zhHans: "归档后将从主列表收起，随时可以恢复。", ja: "メイン一覧から移動されます。いつでも復元できます。"),
        "settings.notShared": Entry(en: "Local group only (not shared).", zhHans: "当前为本机独立工作组，未开启共享。", ja: "ローカル専用グループです。"),
        "settings.sharedRoleHost": Entry(en: "Host", zhHans: "群主", ja: "ホスト"),
        "settings.sharedRoleMember": Entry(en: "Member", zhHans: "协作者", ja: "メンバー"),
        "settings.sharedAgentsCount": Entry(en: "{count} agents", zhHans: "{count} 个 Agent", ja: "{count} エージェント"),
        "settings.connectNone": Entry(en: "No linked instances or external groups.", zhHans: "暂无已批准的跨群或跨设备连接。", ja: "接続済みのインスタンスはありません。"),
        "settings.connectDirect": Entry(en: "Direct Connection", zhHans: "直连群", ja: "ダイレクト接続"),
        "settings.connectInstance": Entry(en: "Linked Instance", zhHans: "同账号实例", ja: "連携インスタンス"),
        "settings.savedBanner": Entry(en: "Settings saved", zhHans: "设置已保存", ja: "設定を保存しました"),
    ]
}
