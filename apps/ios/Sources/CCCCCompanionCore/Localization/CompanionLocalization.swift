import Foundation

/// iOS 伴侣端支持的显示语言：默认跟随系统，支持在 App 内一键切换英文、简体中文、日语（零重启生效，并经 App Group 同步至通知扩展与小组件）。
public enum CompanionLanguage: String, Codable, Sendable, CaseIterable, Identifiable {
    case system
    case en
    case zhHans = "zh-Hans"
    case ja

    public var id: String { rawValue }

    /// 供用户识别的语言名称（非跟随系统选项采用各自母语写法，避免切错语言后找不到切回入口）。
    public var nativeDisplayName: String {
        switch self {
        case .system: return L10n.t("language.system")
        case .en: return "English"
        case .zhHans: return "简体中文"
        case .ja: return "日本語"
        }
    }

    /// 将 `.system` 解析为具体落地的三语之一（中文 → `.zhHans`，日语 → `.ja`，其余 → `.en`）。
    public var resolved: ResolvedLanguage {
        switch self {
        case .en: return .en
        case .zhHans: return .zhHans
        case .ja: return .ja
        case .system:
            return Self.resolveSystemPreferred(Locale.preferredLanguages)
        }
    }

    public var locale: Locale {
        switch resolved {
        case .en: return Locale(identifier: "en")
        case .zhHans: return Locale(identifier: "zh-Hans")
        case .ja: return Locale(identifier: "ja")
        }
    }

    public static func resolveSystemPreferred(_ preferredLanguages: [String]) -> ResolvedLanguage {
        for raw in preferredLanguages {
            let lower = raw.lowercased()
            if lower.hasPrefix("zh") { return .zhHans }
            if lower.hasPrefix("ja") { return .ja }
            if lower.hasPrefix("en") { return .en }
        }
        return .en
    }

    /// 具体落地的三种内置语言。
    public enum ResolvedLanguage: String, Sendable, CaseIterable {
        case en
        case zhHans = "zh-Hans"
        case ja
    }
}

/// 跨进程（主 App / NotificationServiceExtension / WidgetExtension）共享的语言偏好读写与当前活跃语言缓存。
public enum CompanionLanguagePreference {
    private static let defaultsKey = "cccc.companion.preferred_language"
    private static let sharedFileName = "language.txt"
    private static let lock = NSLock()
    private nonisolated(unsafe) static var cachedLanguage: CompanionLanguage?

    public static func current() -> CompanionLanguage {
        if let existing = lock.withLock({ cachedLanguage }) {
            return existing
        }
        let loaded = loadFromStorage()
        lock.withLock { cachedLanguage = loaded }
        return loaded
    }

    public static func set(_ language: CompanionLanguage) {
        lock.withLock { cachedLanguage = language }
        UserDefaults.standard.set(language.rawValue, forKey: defaultsKey)
        let url = CompanionAppGroup.sharedDirectoryURL().appendingPathComponent(sharedFileName)
        try? Data(language.rawValue.utf8).write(to: url, options: [.atomic])
    }

    /// 每次扩展进程被唤醒时重新从 App Group 读取，确保与主 App 刚切换的语言保持一致。
    public static func reloadFromStorage() -> CompanionLanguage {
        let loaded = loadFromStorage()
        lock.withLock { cachedLanguage = loaded }
        return loaded
    }

    private static func loadFromStorage() -> CompanionLanguage {
        let url = CompanionAppGroup.sharedDirectoryURL().appendingPathComponent(sharedFileName)
        if let data = try? Data(contentsOf: url),
           let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           let lang = CompanionLanguage(rawValue: raw)
        {
            return lang
        }
        if let raw = UserDefaults.standard.string(forKey: defaultsKey),
           let lang = CompanionLanguage(rawValue: raw)
        {
            return lang
        }
        return .system
    }
}

/// 统一三语（English / 简体中文 / 日本語）本地化引擎，遵循极简自然口吻并与 CCCC Web 术语对齐。
public enum L10n {
    public static func t(
        _ key: String,
        language: CompanionLanguage? = nil
    ) -> String {
        let resolved = (language ?? CompanionLanguagePreference.current()).resolved
        return table(for: resolved)[key] ?? en[key] ?? key
    }

    public static func f(
        _ key: String,
        _ args: any CVarArg...,
        language: CompanionLanguage? = nil
    ) -> String {
        let resolved = (language ?? CompanionLanguagePreference.current()).resolved
        let format = table(for: resolved)[key] ?? en[key] ?? key
        return String(format: format, locale: (language ?? CompanionLanguagePreference.current()).locale, arguments: args)
    }

    public static var allKeys: Set<String> {
        Set(en.keys)
    }

    public static func missingKeys(for language: CompanionLanguage.ResolvedLanguage) -> Set<String> {
        let target = table(for: language)
        return allKeys.filter { key in
            guard let value = target[key] else { return true }
            return value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private static func table(for language: CompanionLanguage.ResolvedLanguage) -> [String: String] {
        switch language {
        case .en: return en
        case .zhHans: return zhHans
        case .ja: return ja
        }
    }

    // MARK: - English

    private static let en: [String: String] = [
        "chet.avatarColor": "Avatar color",
        "chet.coat.ink": "White",
        "chet.coat.black": "Black",
        "chet.coat.brown": "Brown",
        "chet.coat.red": "Red",
        "chet.coat.orange": "Orange",
        "chet.coat.amber": "Amber",
        "chet.coat.green": "Green",
        "chet.coat.turquoise": "Turquoise",
        "chet.coat.blue": "Blue",
        "chet.coat.purple": "Purple",
        "chet.coat.pink": "Pink",
        "chet.coat.gray": "Gray",
        "chet.call": "Call %@",
        "chet.close": "Close",
        "chet.new": "New Chet",
        "chet.cancel": "Cancel",
        "chet.name": "Chet name",
        "chet.runtime": "Runtime",
        "chet.create": "Create",
        "chet.workspace": "Open workspace",
        "chet.retry": "Try again",
        "chet.clear": "Clear",
        "chet.search": "Search Chets",
        "chet.start": "Start a conversation",
        "chet.input": "Message",
        "chet.resume": "Start Chet",
        "chet.send": "Send",
        "chet.sending": "Sending…",
        "chet.older": "Earlier messages",
        "chet.briefing.lookAround": "Look around",
        "chet.briefing.report": "Report",
        "chet.briefing.done": "Done",
        "chet.briefing.waiting_for_user": "Waiting for you",
        "chet.briefing.waiting_for_person": "%@ is waiting for you",
        "chet.briefing.member_stopped": "%@ stopped running",
        "chet.briefing.no_progress": "%@ made no progress after reminders",
        "chet.briefing.not_started": "%@ has not started",
        "chet.briefing.count": "Showing %ld of %ld",
        "chet.briefing.openGroup": "Open %@ in the workspace",
        "chet.briefing.leaveDraft": "Opening this group will discard your draft.",
        "chet.briefing.discard": "Discard draft and open group",
        "chet.copy": "Copy",
        "chet.stopped": "Stopped",
        "chet.working": "Working",
        "chet.ready": "Ready",
        "chet.finished": "Call ended",
        "chet.failed": "Not connected",
        "chet.connecting": "Calling…",
        "chet.settings": "Open Settings",
        "chet.muted": "Microphone muted",
        "chet.speaking": "Speaking",
        "chet.listening": "Listening",
        "chet.mute": "Mute",
        "chet.unmute": "Unmute",
        "chet.speaker": "Speaker",
        "chet.hangup": "End",
        "chet.error.login": "Sign in as an administrator in this host’s workspace.",
        "chet.error.unavailable": "Chet is unavailable. Check its settings on the host.",
        "chet.error.update": "Update 4C on this host to use this feature.",
        "chet.error.busy": "A call is already in progress. End it before trying again.",
        "chet.error.stopped": "This Chet is stopped.",
        "chet.error.microphone": "Allow microphone access in Settings to talk to Chet.",
        "chet.error.voice": "Check Codex Voice on the host, then call again.",
        "chet.error.audio": "Audio was interrupted. Check the microphone and try again.",
        "chet.error.missing": "This Chet no longer exists.",
        "chet.error.invalid": "Check the name and runtime.",
        "chet.error.connection": "Couldn’t connect to the host.",
        "chet.error.voiceTimeout": "The voice connection timed out. Check the host’s network and call again.",
        "chet.error.voiceLogin": "Sign in to Codex again on the host before calling.",
        "chet.error.voiceLimit": "The voice service has reached its limit. Try again later.",
        "chet.error.voiceBridge": "The host couldn’t maintain the voice connection. Check Codex Voice on the host.",
        "chet.error.noInput": "No microphone data reached the app. Check your input device and call again.",
        "chet.error.audioUpload": "Audio stopped sending. Check your connection and call again.",
        "chet.error.callDisconnected": "The voice connection closed unexpectedly. Call again.",
        "chet.silentInput": "No sound detected. Check the microphone or headset.",
        // Common
        "common.all": "All",
        "common.cancel": "Cancel",
        "common.close": "Close",
        "common.continue": "Continue",
        "common.done": "Done",
        "common.save": "Save",
        "common.saving": "Saving…",
        "common.search": "Search",
        "common.retry": "Retry",
        "common.drop": "Drop",
        "common.enable": "Enable",
        "common.enabled": "Enabled",
        "common.preview": "Preview",
        "common.now": "Now",
        "common.unavailable": "Unavailable",

        // Language & Appearance
        "language.title": "Language",
        "language.system": "Follow System",
        "appearance.title": "Appearance",
        "appearance.solar_auto": "Sunrise to Sunset",
        "appearance.system": "Follow System",
        "appearance.light": "Light",
        "appearance.dark": "Dark",
        "appearance.solar_schedule_hint": "%@ · Sunrise %@ / Sunset %@",
        "appearance.solar_polar_day": "%@ · Midnight sun",
        "appearance.solar_polar_night": "%@ · Polar night",

        // Relative time
        "time.minutes_short": "%dm",
        "time.hours_short": "%dh",
        "time.days_short": "%dd",

        // Needs You kind & buckets
        "kind.approval": "Approval",
        "kind.reply": "Reply",
        "kind.error": "Error",
        "kind.done": "Done",
        "bucket.needs_you": "Needs you",
        "bucket.working": "Working",
        "bucket.settled": "Settled",

        // Scope
        "scope.read": "Read",
        "scope.reply": "Reply",
        "scope.approve": "Approve",

        // Transport & connection
        "transport.direct": "LAN Direct",
        "transport.relay": "Encrypted Relay",
        "transport.offline": "Offline",
        "connection.connected": "Connected",
        "connection.syncing": "Syncing",
        "connection.offline": "Offline",
        "connection.revoked": "Revoked",

        // Inbox
        "inbox.title": "Needs you",
        "inbox.empty_no_hosts": "No hosts paired",
        "inbox.empty_pair_action": "Pair a host",
        "inbox.empty_all_clear": "All clear",
        "inbox.select_item": "Select an item",
        "inbox.empty_no_matches": "No matching items",
        "inbox.host_unreachable_single": "%@ unreachable",
        "inbox.hosts_unreachable_count": "%d hosts unreachable",
        "inbox.queued_offline_count": "%d queued offline",
        "inbox.queued_offline_a11y": "Queued offline",
        "inbox.draft_a11y": "Unsent draft",
        "inbox.working_active_count": "%d active",
        "inbox.other_groups": "Other groups",
        "inbox.more": "More",
        "hosts.device_id": "Device ID",

        // Actions & detail sheet
        "action.approve": "Approve",
        "action.deny": "Deny",
        "action.reply": "Reply",
        "action.send": "Send",
        "action.mark_read": "Mark as read",
        "action.recommended": "Recommended",
        "action.dismiss_request": "Dismiss",
        "action.dismiss_alert": "Dismiss alert",
        "inbox.quota_reset": "5-hour limit reached. Resets at %@.",
        "action.dismissing_request": "Dismissing…",
        "detail.dismiss_confirm_title": "Dismiss this request?",
        "detail.dismiss_confirm_message": "Marks this question as withdrawn so it leaves Needs you. This cannot be undone.",
        "detail.stale_requester_hint": "Original requester changed or is unavailable. Dismiss this request or send a new message.",
        "detail.recent_context": "Recent group context",
        "detail.no_recent_messages": "No recent messages loaded.",
        "detail.optional_note": "Optional note…",
        "detail.reply_placeholder": "Reply to %@…",
        "detail.reply_a11y_send": "Send reply",
        "detail.dictate_start_a11y": "Dictate reply",
        "detail.dictate_stop_a11y": "Stop dictation",
        "detail.open_chat_a11y": "Open group chat",
        "detail.open_web_a11y": "Open full conversation in Web",
        "detail.loading_full_message": "Loading full message…",

        // Web workspace
        "web.title": "Workspace",
        "web.open_inbox": "Needs you",
        "web.workspace_tab": "Workspace",
        "web.workspace_menu_a11y": "Workspace menu",
        "web.switch_host_a11y": "Switch host",
        "web.back_a11y": "Go back",
        "web.reload_a11y": "Reload page",
        "web.more_a11y": "More actions",
        "web.open_in_safari": "Open in Safari",
        "web.paste_login_link": "Open login link…",
        "web.login_link_title": "Open Web login link",
        "web.login_link_placeholder": "Paste https://…/api/v1/web_access/exchange?code=…",
        "web.login_link_message": "Paste a one-time Web login link from your host to sign in inside the app.",
        "web.login_link_open": "Open",
        "web.login_link_invalid": "Enter a valid http:// or https:// login link for a paired host.",
        "web.manage_hosts": "Manage hosts",
        "web.pair_host": "Pair a host",
        "web.empty_no_hosts": "No web-reachable host paired",
        "web.empty_relay_only": "This host connects via Encrypted Relay only",
        "web.empty_relay_action": "Open native group chat",
        "web.load_failed_title": "Could not load workspace",
        "web.load_failed_retry": "Try again",
        "web.connecting_to_host": "Connecting to %@…",
        "web.connecting_open_inbox": "Needs you",
        "web.connecting_retry": "Retry",
        "web.process_failed": "The page keeps closing. Please try again.",
        "web.switch_workspace_section": "Workspaces",
        "web.switched_to_host": "Switched to %@",
        "web.workspace_pending_count": "%d pending",

        // Group chat
        "chat.groups_section": "Groups",
        "chat.empty_messages": "No messages yet. Send one to start.",
        "chat.message_placeholder": "Message %@…",
        "chat.send_a11y": "Send message",
        "chat.refresh_a11y": "Refresh messages",
        "chat.you": "You",
        "chat.copy_message": "Copy message",
        "chat.copy_unsent": "Message not sent · Copy text",
        "chat.copied": "Copied",
        "chat.reply_to_sender": "Message %@",

        // Feedback banners
        "banner.approved": "Approved",
        "banner.denied": "Denied",
        "banner.sent_option": "Sent %@",
        "banner.reply_sent": "Reply sent",
        "banner.request_dismissed": "Request dismissed",
        "banner.message_sent": "Message sent",
        "banner.action_synced": "Action synced",
        "banner.action_rejected": "Action rejected by host",
        "banner.queued_offline": "Queued offline · will sync when reconnected",
        "banner.synced_queued": "Synced %d queued action(s)",
        "banner.queued_attention": "Some queued actions need attention",
        "banner.paired_with": "Paired with %@",
        "banner.disconnected": "Disconnected %@",
        "banner.relay_saved": "Remote relay saved",
        "banner.relay_cleared": "Remote relay cleared",
        "banner.host_renamed": "Renamed to %@",

        // Hosts management
        "hosts.title": "Hosts",
        "hosts.section_paired": "Paired hosts",
        "hosts.pair_first": "Pair your first host",
        "hosts.pair_another_a11y": "Pair another host",
        "hosts.section_offline_queue": "Offline queue",
        "hosts.waiting_connection": "Waiting for host connection",
        "hosts.retry_queued": "Retry queued actions",
        "hosts.section_security": "Device & security",
        "hosts.biometric_lock": "%@ lock",
        "hosts.wake_notifications": "Wake-only notifications",
        "hosts.apns_ready": "APNs ready",
        "hosts.denied_in_settings": "Denied in Settings",
        "hosts.open_settings": "Open Settings",
        "hosts.device_key": "Device key",
        "hosts.relay_configured_suffix": "%@ · Relay configured",
        "hosts.remote_relay": "Remote Relay",
        "hosts.rename": "Rename",
        "hosts.rename_title": "Rename host",
        "hosts.rename_placeholder": "Host display name",
        "hosts.retry_connect": "Retry",
        "hosts.re_pair": "Re-pair",
        "hosts.disconnect": "Disconnect",

        // App updates
        "update.section_title": "App & updates",
        "update.current_version": "Version",
        "update.check_now": "Check for updates",
        "update.checking": "Checking…",
        "update.up_to_date": "Up to date",
        "update.banner_available": "Update available · %@",
        "update.available_title": "New version %@",
        "update.action_update": "Update",
        "update.open_testflight": "Open TestFlight",
        "update.dismiss_a11y": "Dismiss update notice",
        "update.check_failed": "Could not check for updates",
        "hosts.last_synced": "Last synced · %@",
        "hosts.last_synced_now": "Synced just now",
        "hosts.disconnect_confirm_title": "Disconnect %@?",
        "hosts.disconnect_confirm_action": "Revoke & disconnect",
        "hosts.disconnect_confirm_message": "Revokes this device token on that host and clears its local queue. Other hosts remain unaffected.",

        // Remote relay sheet
        "relay.title": "Remote Relay",
        "relay.host_label": "Host",
        "relay.status_label": "Status",
        "relay.e2ee_fingerprint": "E2EE Fingerprint",
        "relay.url_placeholder": "https://relay.example.com",
        "relay.token_placeholder": "Relay access token (optional)",
        "relay.footer": "Traffic through the relay is end-to-end encrypted. Leave the address empty to use LAN direct only.",
        "relay.clear_action": "Clear Remote Relay",
        "relay.invalid_scheme": "Enter a valid https:// or wss:// relay address.",
        "relay.invalid_url": "Enter a valid relay address.",

        // Pairing
        "pairing.title": "Pair host",
        "pairing.rescan": "Rescan",
        "pairing.camera_unavailable": "Camera unavailable",
        "pairing.camera_denied": "Camera access is off",
        "pairing.enable_camera": "Allow Camera",
        "pairing.open_settings": "Open Settings",
        "pairing.paste_heading": "Or paste pairing payload",
        "pairing.paste_placeholder": "Paste QR JSON or cccc://pair link",
        "pairing.clipboard_empty": "Clipboard is empty.",
        "pairing.host_id": "Host ID",
        "pairing.host_key": "Host Key",
        "pairing.device_key": "Device Key",
        "pairing.per_host_generated": "Generated per host (Ed25519)",
        "pairing.scopes": "Scopes",
        "pairing.host_address": "Host address",
        "pairing.lan_address_optional": "LAN address (optional)",
        "pairing.lan_address_placeholder": "http://192.168.1.24:8848",
        "pairing.relay_only_placeholder": "Leave blank to pair over Encrypted Relay",
        "pairing.relay_token_label": "Relay access token (optional)",
        "pairing.relay_token_placeholder": "Optional relay passphrase",
        "pairing.host_name": "Host name",
        "pairing.host_name_placeholder": "Mac Studio",
        "pairing.this_device": "This device",
        "pairing.this_device_placeholder": "iPhone",
        "pairing.submit": "Pair with Ed25519 key",
        "pairing.submitting": "Pairing…",
        "pairing.invalid_address": "Enter a valid http:// or https:// host address.",

        // Biometrics & speech
        "biometric.locked_title": "CCCC Locked",
        "biometric.unlock_with": "Unlock with %@",
        "biometric.passcode": "Passcode",
        "biometric.reason": "Unlock CCCC Companion to review and approve host requests.",
        "speech.permission_required": "Speech recognition permission is required.",
        "speech.mic_required": "Microphone permission is required.",
        "speech.unavailable": "Speech recognizer is currently unavailable.",
        "speech.ios_only": "Voice dictation is available on iOS devices.",

        // Notifications & Widgets
        "notify.fallback_approval": "An agent is waiting for your approval.",
        "notify.fallback_reply": "An agent is waiting for your reply.",
        "notify.fallback_error": "A member reported an error.",
        "notify.fallback_done": "New completed work is ready to review.",
        "notify.inbox_updated": "Inbox updated.",
        "notify.item_unavailable": "This item is no longer available.",
        "notify.reply_placeholder": "Reply to agent…",
        "widget.description": "Cross-host waiting count and top pending actions.",
        "widget.waiting_compact": "CCCC · %d waiting",
        "widget.waiting_count": "%d waiting",
        "widget.waiting_label": "waiting",
        "widget.approval_count": "%d approval",
        "widget.reply_count": "%d reply",
        "widget.error_count": "%d error",
        "widget.all_clear_hosts": "All clear across hosts",
        "widget.no_pending_hosts": "No pending items across hosts",

        // Errors
        "error.host_unreachable": "Host unreachable: %@",
        "error.unauthorized_revoked": "Device access was revoked on this host.",
        "error.insufficient_scope": "This device does not have '%@' permission on this host.",
        "error.invalid_pairing": "Invalid pairing code: %@",
        "error.pairing_expired": "This pairing code has expired. Generate a new QR code on your host.",
        "error.invalid_response": "Unexpected host response: %@",
        "error.missing_credential": "Missing device credential in Keychain. Pair this host again.",
        "error.conflict": "Action conflict: %@",
        "error.host_mismatch": "A different host answered at this address.",
        "error.secure_storage": "Secure storage unavailable: %@",
        "error.offline_cached": "Offline · showing cached snapshot",
        "error.host_not_in_core": "Host is not paired on this device.",
        "error.requester_unknown": "Cannot verify the original requester. Dismiss this request or send a new message.",
        "error.requester_unavailable": "The member who asked is no longer available. Dismiss this request.",
        "error.reply_request_closed": "This request has already been answered or closed.",
        "error.unsupported_request_source": "This request came from another group. Reply in group chat instead.",
        "error.question_unavailable": "Cannot load options for this question. Send a text reply instead.",
        "error.attachments_unsupported": "This member accepts text replies only.",
        "error.scope_denied": "This host version or device scope does not allow this action yet.",
        "error.dismiss_requires_update": "Update the app and host to dismiss from iPhone, or dismiss on desktop.",
        "error.dismiss_host_outdated": "This host does not support dismissing from iPhone yet. Update the host or dismiss on desktop.",
    ]

    // MARK: - 简体中文

    private static let zhHans: [String: String] = [
        "chet.avatarColor": "角色颜色",
        "chet.coat.ink": "白色",
        "chet.coat.black": "黑色",
        "chet.coat.brown": "棕色",
        "chet.coat.red": "红色",
        "chet.coat.orange": "橙色",
        "chet.coat.amber": "琥珀色",
        "chet.coat.green": "绿色",
        "chet.coat.turquoise": "青绿色",
        "chet.coat.blue": "蓝色",
        "chet.coat.purple": "紫色",
        "chet.coat.pink": "粉色",
        "chet.coat.gray": "灰色",
        "chet.call": "呼叫%@",
        "chet.close": "关闭",
        "chet.new": "新建 Chet",
        "chet.cancel": "取消",
        "chet.name": "Chet 名称",
        "chet.runtime": "运行环境",
        "chet.create": "创建",
        "chet.workspace": "打开工作台",
        "chet.retry": "重试",
        "chet.clear": "清空",
        "chet.search": "搜索 Chet",
        "chet.start": "开始对话",
        "chet.input": "发消息",
        "chet.resume": "启动 Chet",
        "chet.send": "发送",
        "chet.sending": "发送中…",
        "chet.older": "更早的消息",
        "chet.briefing.lookAround": "定时巡检",
        "chet.briefing.report": "主动汇报",
        "chet.briefing.done": "已完成",
        "chet.briefing.waiting_for_user": "等你确认",
        "chet.briefing.waiting_for_person": "%@ 在等你确认",
        "chet.briefing.member_stopped": "%@ 已停止运行",
        "chet.briefing.no_progress": "%@ 提醒后仍没有进展",
        "chet.briefing.not_started": "%@ 还没有开始",
        "chet.briefing.count": "列出 %ld 项，共 %ld 项",
        "chet.briefing.openGroup": "在工作台打开%@",
        "chet.briefing.leaveDraft": "打开工作组会丢弃当前草稿。",
        "chet.briefing.discard": "丢弃草稿并打开工作组",
        "chet.copy": "复制",
        "chet.stopped": "已停止",
        "chet.working": "处理中",
        "chet.ready": "空闲",
        "chet.finished": "通话已结束",
        "chet.failed": "未接通",
        "chet.connecting": "正在呼叫…",
        "chet.settings": "打开设置",
        "chet.muted": "麦克风已静音",
        "chet.speaking": "正在说话",
        "chet.listening": "正在听",
        "chet.mute": "静音",
        "chet.unmute": "取消静音",
        "chet.speaker": "扬声器",
        "chet.hangup": "挂断",
        "chet.error.login": "请先在这台主机的工作台登录管理员账号。",
        "chet.error.unavailable": "Chet 暂不可用，请检查主机上的设置。",
        "chet.error.update": "请先更新这台主机上的 4C。",
        "chet.error.busy": "已有通话，结束后再拨。",
        "chet.error.stopped": "这个 Chet 已停止。",
        "chet.error.microphone": "请在设置中允许访问麦克风后再拨。",
        "chet.error.voice": "请检查主机上的 Codex 语音是否可用，再重新拨打。",
        "chet.error.audio": "音频中断，请检查麦克风后再拨。",
        "chet.error.missing": "这个 Chet 已被移除。",
        "chet.error.invalid": "请检查名称和运行环境。",
        "chet.error.connection": "无法连接主机，请检查网络。",
        "chet.error.voiceTimeout": "语音连接超时，请检查主机网络后重拨。",
        "chet.error.voiceLogin": "主机的语音授权已失效，请在主机上重新登录 Codex。",
        "chet.error.voiceLimit": "语音服务已达使用限制，请稍后重试。",
        "chet.error.voiceBridge": "主机与语音服务的连接失败，请检查主机上的 Codex 语音。",
        "chet.error.noInput": "没有收到麦克风数据，请检查输入设备后重拨。",
        "chet.error.audioUpload": "声音发送中断，请检查网络后重拨。",
        "chet.error.callDisconnected": "语音连接意外断开，请重新拨打。",
        "chet.silentInput": "暂时没有检测到声音，请检查麦克风或耳机。",
        // Common
        "common.all": "全部",
        "common.cancel": "取消",
        "common.close": "关闭",
        "common.continue": "继续",
        "common.done": "完成",
        "common.save": "保存",
        "common.saving": "保存中…",
        "common.search": "搜索",
        "common.retry": "重试",
        "common.drop": "移除",
        "common.enable": "开启",
        "common.enabled": "已开启",
        "common.preview": "示例",
        "common.now": "刚刚",
        "common.unavailable": "不可用",

        // Language & Appearance
        "language.title": "语言",
        "language.system": "跟随系统",
        "appearance.title": "外观",
        "appearance.solar_auto": "按地区日出日落",
        "appearance.system": "跟随系统",
        "appearance.light": "浅色",
        "appearance.dark": "深色",
        "appearance.solar_schedule_hint": "%@ · 日出 %@ / 日落 %@",
        "appearance.solar_polar_day": "%@ · 极昼",
        "appearance.solar_polar_night": "%@ · 极夜",

        // Relative time
        "time.minutes_short": "%d分钟",
        "time.hours_short": "%d小时",
        "time.days_short": "%d天",

        // Needs You kind & buckets
        "kind.approval": "待审批",
        "kind.reply": "待回复",
        "kind.error": "异常",
        "kind.done": "已完成",
        "bucket.needs_you": "待你处理",
        "bucket.working": "进行中",
        "bucket.settled": "已处理",

        // Scope
        "scope.read": "只读",
        "scope.reply": "回复",
        "scope.approve": "审批",

        // Transport & connection
        "transport.direct": "局域网直连",
        "transport.relay": "加密中转",
        "transport.offline": "离线",
        "connection.connected": "已连接",
        "connection.syncing": "同步中",
        "connection.offline": "离线",
        "connection.revoked": "已撤销",

        // Inbox
        "inbox.title": "待你处理",
        "inbox.empty_no_hosts": "尚未配对主机",
        "inbox.empty_pair_action": "配对主机",
        "inbox.empty_all_clear": "暂无待处理事项",
        "inbox.select_item": "选一项查看详情",
        "inbox.empty_no_matches": "没有匹配的结果",
        "inbox.host_unreachable_single": "%@ 暂时无法连接",
        "inbox.hosts_unreachable_count": "%d 台主机暂时无法连接",
        "inbox.queued_offline_count": "%d 项离线待同步",
        "inbox.queued_offline_a11y": "离线排队中",
        "inbox.draft_a11y": "有未发送草稿",
        "inbox.working_active_count": "%d 个运行中",
        "inbox.other_groups": "其他工作组",
        "inbox.more": "更多",
        "hosts.device_id": "设备 ID",

        // Actions & detail sheet
        "action.approve": "允许",
        "action.deny": "拒绝",
        "action.reply": "回复",
        "action.send": "发送",
        "action.mark_read": "标记已读",
        "action.recommended": "推荐",
        "action.dismiss_request": "废弃",
        "action.dismiss_alert": "移除告警",
        "inbox.quota_reset": "5 小时额度已用完，%@ 重置。",
        "action.dismissing_request": "正在废弃…",
        "detail.dismiss_confirm_title": "废弃这条请求？",
        "detail.dismiss_confirm_message": "将这个问题标为已撤回并移出待处理列表，无法撤销。",
        "detail.stale_requester_hint": "原提问成员已变更，无法直接答复。可废弃此请求或在群聊发送新消息。",
        "detail.recent_context": "最近群聊上下文",
        "detail.no_recent_messages": "暂无最近消息。",
        "detail.optional_note": "补充说明（可选）…",
        "detail.reply_placeholder": "回复 %@…",
        "detail.reply_a11y_send": "发送回复",
        "detail.dictate_start_a11y": "语音输入",
        "detail.dictate_stop_a11y": "停止录音",
        "detail.open_chat_a11y": "打开群聊",
        "detail.open_web_a11y": "在完整对话中打开",
        "detail.loading_full_message": "正在加载完整内容…",

        // Web workspace
        "web.title": "工作台",
        "web.open_inbox": "待处理",
        "web.workspace_tab": "工作台",
        "web.workspace_menu_a11y": "工作台菜单",
        "web.switch_host_a11y": "切换主机",
        "web.back_a11y": "返回上一页",
        "web.reload_a11y": "刷新页面",
        "web.more_a11y": "更多操作",
        "web.open_in_safari": "在 Safari 中打开",
        "web.paste_login_link": "打开登录链接…",
        "web.login_link_title": "打开 Web 登录链接",
        "web.login_link_placeholder": "粘贴 https://…/api/v1/web_access/exchange?code=…",
        "web.login_link_message": "粘贴主机生成的一次性 Web 登录链接，直接在应用内完成免密登录。",
        "web.login_link_open": "打开",
        "web.login_link_invalid": "请粘贴已配对主机的有效登录链接。",
        "web.manage_hosts": "管理主机",
        "web.pair_host": "扫码配对",
        "web.empty_no_hosts": "暂无可直连的 Web 主机",
        "web.empty_relay_only": "当前主机仅通过加密中转连接",
        "web.empty_relay_action": "使用原生轻聊",
        "web.load_failed_title": "无法加载工作台",
        "web.load_failed_retry": "重新加载",
        "web.connecting_to_host": "正在连接 %@…",
        "web.connecting_open_inbox": "先看待处理",
        "web.connecting_retry": "重试",
        "web.process_failed": "页面多次意外关闭，请重试。",
        "web.switch_workspace_section": "切换工作台",
        "web.switched_to_host": "已切换至 %@",
        "web.workspace_pending_count": "%d 项待处理",

        // Group chat
        "chat.groups_section": "工作组",
        "chat.empty_messages": "暂无消息，发一条开始对话。",
        "chat.message_placeholder": "发给 %@…",
        "chat.send_a11y": "发送消息",
        "chat.refresh_a11y": "刷新消息",
        "chat.you": "我",
        "chat.copy_message": "复制消息",
        "chat.copy_unsent": "上一条未发送，点此复制",
        "chat.copied": "已复制",
        "chat.reply_to_sender": "发给 %@",

        // Feedback banners
        "banner.approved": "已允许",
        "banner.denied": "已拒绝",
        "banner.sent_option": "已发送：%@",
        "banner.reply_sent": "已发送回复",
        "banner.request_dismissed": "已废弃该请求",
        "banner.message_sent": "消息已发送",
        "banner.action_synced": "操作已同步",
        "banner.action_rejected": "主机拒绝了此操作",
        "banner.queued_offline": "已离线排队，重连后自动同步",
        "banner.synced_queued": "已同步 %d 项离线操作",
        "banner.queued_attention": "部分离线操作需要处理",
        "banner.paired_with": "已配对 %@",
        "banner.disconnected": "已断开 %@",
        "banner.relay_saved": "远端中转已保存",
        "banner.relay_cleared": "已清空远端中转",
        "banner.host_renamed": "已重命名为 %@",

        // Hosts management
        "hosts.title": "主机",
        "hosts.section_paired": "已配对主机",
        "hosts.pair_first": "配对第一台主机",
        "hosts.pair_another_a11y": "配对新主机",
        "hosts.section_offline_queue": "离线队列",
        "hosts.waiting_connection": "等待主机重连",
        "hosts.retry_queued": "立即重试排队操作",
        "hosts.section_security": "设备与安全",
        "hosts.biometric_lock": "%@ 锁定",
        "hosts.wake_notifications": "静默唤醒通知",
        "hosts.apns_ready": "APNs 已就绪",
        "hosts.denied_in_settings": "已在系统设置中关闭",
        "hosts.open_settings": "前往设置",
        "hosts.device_key": "设备密钥",
        "hosts.relay_configured_suffix": "%@ · 已配中转",
        "hosts.remote_relay": "远端中转",
        "hosts.rename": "重命名",
        "hosts.rename_title": "重命名主机",
        "hosts.rename_placeholder": "主机显示名称",
        "hosts.retry_connect": "重试",
        "hosts.re_pair": "重新配对",
        "hosts.disconnect": "断开",

        // App updates
        "update.section_title": "应用与更新",
        "update.current_version": "当前版本",
        "update.check_now": "检查更新",
        "update.checking": "检查中…",
        "update.up_to_date": "已是最新版本",
        "update.banner_available": "发现新版本 %@",
        "update.available_title": "可更新至 %@",
        "update.action_update": "更新",
        "update.open_testflight": "打开 TestFlight",
        "update.dismiss_a11y": "忽略更新提示",
        "update.check_failed": "检查更新失败，请稍后重试",
        "hosts.last_synced": "上次同步 · %@",
        "hosts.last_synced_now": "刚刚同步",
        "hosts.disconnect_confirm_title": "断开 %@？",
        "hosts.disconnect_confirm_action": "撤销并断开",
        "hosts.disconnect_confirm_message": "将在该主机撤销当前设备授权并清空其本地队列，不影响其他主机。",

        // Remote relay sheet
        "relay.title": "远端中转",
        "relay.host_label": "主机",
        "relay.status_label": "当前状态",
        "relay.e2ee_fingerprint": "端到端加密指纹",
        "relay.url_placeholder": "https://relay.example.com",
        "relay.token_placeholder": "中转访问口令（可选）",
        "relay.footer": "经由中转的流量全程端到端加密。留空中转地址则仅使用局域网直连。",
        "relay.clear_action": "清空远端中转",
        "relay.invalid_scheme": "请输入有效的 https:// 或 wss:// 中转地址。",
        "relay.invalid_url": "请输入有效的中转地址。",

        // Pairing
        "pairing.title": "配对主机",
        "pairing.rescan": "重扫",
        "pairing.camera_unavailable": "相机不可用",
        "pairing.camera_denied": "相机权限未开启",
        "pairing.enable_camera": "开启相机扫码",
        "pairing.open_settings": "前往设置",
        "pairing.paste_heading": "或粘贴配对内容",
        "pairing.paste_placeholder": "粘贴二维码 JSON 或 cccc://pair 链接",
        "pairing.clipboard_empty": "剪贴板为空。",
        "pairing.host_id": "主机 ID",
        "pairing.host_key": "主机公钥",
        "pairing.device_key": "设备密钥",
        "pairing.per_host_generated": "配对时自动生成独立密钥 (Ed25519)",
        "pairing.scopes": "权限",
        "pairing.host_address": "主机地址",
        "pairing.lan_address_optional": "局域网地址（可选）",
        "pairing.lan_address_placeholder": "http://192.168.1.24:8848",
        "pairing.relay_only_placeholder": "留空则直接通过加密中转配对",
        "pairing.relay_token_label": "中转访问口令（可选）",
        "pairing.relay_token_placeholder": "如中转服务设了口令请填写",
        "pairing.host_name": "主机名称",
        "pairing.host_name_placeholder": "Mac Studio",
        "pairing.this_device": "本机名称",
        "pairing.this_device_placeholder": "iPhone",
        "pairing.submit": "使用 Ed25519 密钥配对",
        "pairing.submitting": "配对中…",
        "pairing.invalid_address": "请输入有效的 http:// 或 https:// 主机地址。",

        // Biometrics & speech
        "biometric.locked_title": "CCCC 已锁定",
        "biometric.unlock_with": "使用 %@ 解锁",
        "biometric.passcode": "密码",
        "biometric.reason": "解锁 CCCC 以查看并处理主机请求。",
        "speech.permission_required": "需要开启语音识别权限。",
        "speech.mic_required": "需要开启麦克风权限。",
        "speech.unavailable": "语音识别当前不可用。",
        "speech.ios_only": "语音输入仅在 iOS 设备可用。",

        // Notifications & Widgets
        "notify.fallback_approval": "有成员正在等待你的审批。",
        "notify.fallback_reply": "有成员正在等待你的回复。",
        "notify.fallback_error": "有成员报告了运行异常。",
        "notify.fallback_done": "有已完成的工作等你查看。",
        "notify.inbox_updated": "收件箱已更新。",
        "notify.item_unavailable": "这条待办已不在列表中。",
        "notify.reply_placeholder": "回复成员…",
        "widget.description": "跨主机待处理数量与重点提醒。",
        "widget.waiting_compact": "CCCC · %d 项待处理",
        "widget.waiting_count": "%d 项待处理",
        "widget.waiting_label": "待处理",
        "widget.approval_count": "%d 审批",
        "widget.reply_count": "%d 回复",
        "widget.error_count": "%d 异常",
        "widget.all_clear_hosts": "全部主机暂无待办",
        "widget.no_pending_hosts": "当前没有待处理事项",

        // Errors
        "error.host_unreachable": "无法连接主机：%@",
        "error.unauthorized_revoked": "此设备在该主机的授权已被撤销。",
        "error.insufficient_scope": "此设备在该主机没有「%@」权限。",
        "error.invalid_pairing": "配对码无效：%@",
        "error.pairing_expired": "配对码已过期，请在主机上重新生成二维码。",
        "error.invalid_response": "主机返回数据异常：%@",
        "error.missing_credential": "钥匙串中缺少设备凭据，请重新配对此主机。",
        "error.conflict": "操作冲突：%@",
        "error.host_mismatch": "该地址响应的主机身份与记录不符。",
        "error.secure_storage": "安全存储不可用：%@",
        "error.offline_cached": "离线 · 正在显示缓存数据",
        "error.host_not_in_core": "此主机尚未在本机配对。",
        "error.requester_unknown": "无法确认原提问成员，请废弃此请求或在群聊发送新消息。",
        "error.requester_unavailable": "原提问成员已离开或被替换，请废弃此请求。",
        "error.reply_request_closed": "这条请求已答复或已关闭。",
        "error.unsupported_request_source": "这条请求来自其他工作组，请在群聊中直接回复。",
        "error.question_unavailable": "无法读取该问题的选项，请直接输入文字回复。",
        "error.attachments_unsupported": "该成员仅支持文字回复。",
        "error.scope_denied": "当前设备权限或主机版本暂不支持此操作。",
        "error.dismiss_requires_update": "请更新客户端与主机以在手机端废弃，也可先在电脑端废弃。",
        "error.dismiss_host_outdated": "当前主机版本暂不支持从手机废弃，请更新主机或在电脑端废弃。",
    ]

    // MARK: - 日本語

    private static let ja: [String: String] = [
        "chet.avatarColor": "アバターの色",
        "chet.coat.ink": "白",
        "chet.coat.black": "黒",
        "chet.coat.brown": "ブラウン",
        "chet.coat.red": "赤",
        "chet.coat.orange": "オレンジ",
        "chet.coat.amber": "アンバー",
        "chet.coat.green": "緑",
        "chet.coat.turquoise": "ターコイズ",
        "chet.coat.blue": "青",
        "chet.coat.purple": "紫",
        "chet.coat.pink": "ピンク",
        "chet.coat.gray": "グレー",
        "chet.call": "%@ に電話",
        "chet.close": "閉じる",
        "chet.new": "新しい Chet",
        "chet.cancel": "キャンセル",
        "chet.name": "Chet の名前",
        "chet.runtime": "ランタイム",
        "chet.create": "作成",
        "chet.workspace": "ワークスペースを開く",
        "chet.retry": "再試行",
        "chet.clear": "消去",
        "chet.search": "Chet を検索",
        "chet.start": "会話を始める",
        "chet.input": "メッセージ",
        "chet.resume": "Chet を起動",
        "chet.send": "送信",
        "chet.sending": "送信中…",
        "chet.older": "以前のメッセージ",
        "chet.briefing.lookAround": "定期巡回",
        "chet.briefing.report": "報告",
        "chet.briefing.done": "完了",
        "chet.briefing.waiting_for_user": "確認をお待ちしています",
        "chet.briefing.waiting_for_person": "%@ が確認を待っています",
        "chet.briefing.member_stopped": "%@ が停止しました",
        "chet.briefing.no_progress": "%@ は催促後も進展がありません",
        "chet.briefing.not_started": "%@ はまだ着手していません",
        "chet.briefing.count": "%1$ld 件を表示（全 %2$ld 件）",
        "chet.briefing.openGroup": "ワークスペースで%@を開く",
        "chet.briefing.leaveDraft": "グループを開くと下書きが破棄されます。",
        "chet.briefing.discard": "下書きを破棄してグループを開く",
        "chet.copy": "コピー",
        "chet.stopped": "停止中",
        "chet.working": "処理中",
        "chet.ready": "待機中",
        "chet.finished": "通話終了",
        "chet.failed": "接続できませんでした",
        "chet.connecting": "発信中…",
        "chet.settings": "設定を開く",
        "chet.muted": "マイクはミュート中です",
        "chet.speaking": "応答中",
        "chet.listening": "聞いています",
        "chet.mute": "ミュート",
        "chet.unmute": "解除",
        "chet.speaker": "スピーカー",
        "chet.hangup": "終了",
        "chet.error.login": "このホストのワークスペースで管理者としてログインしてください。",
        "chet.error.unavailable": "Chet を利用できません。ホストの設定を確認してください。",
        "chet.error.update": "ホスト側の 4C を更新してください。",
        "chet.error.busy": "通話中です。終了してからかけ直してください。",
        "chet.error.stopped": "この Chet は停止しています。",
        "chet.error.microphone": "通話するには設定でマイクを許可してください。",
        "chet.error.voice": "ホストの Codex Voice を確認して、かけ直してください。",
        "chet.error.audio": "音声が中断しました。マイクを確認してください。",
        "chet.error.missing": "この Chet は削除されました。",
        "chet.error.invalid": "名前とランタイムを確認してください。",
        "chet.error.connection": "ホストに接続できません。",
        "chet.error.voiceTimeout": "音声接続がタイムアウトしました。ホストの接続を確認し、かけ直してください。",
        "chet.error.voiceLogin": "ホストで Codex に再度サインインしてから、かけ直してください。",
        "chet.error.voiceLimit": "音声サービスの利用上限に達しました。しばらくしてからお試しください。",
        "chet.error.voiceBridge": "ホストの音声接続に失敗しました。ホストの Codex Voice を確認してください。",
        "chet.error.noInput": "マイクのデータを受信できません。入力機器を確認し、かけ直してください。",
        "chet.error.audioUpload": "音声の送信が止まりました。ネットワークを確認し、かけ直してください。",
        "chet.error.callDisconnected": "音声接続が切れました。かけ直してください。",
        "chet.silentInput": "音声が検出されません。マイクやヘッドセットを確認してください。",
        // Common
        "common.all": "すべて",
        "common.cancel": "キャンセル",
        "common.close": "閉じる",
        "common.continue": "続行",
        "common.done": "完了",
        "common.save": "保存",
        "common.saving": "保存中…",
        "common.search": "検索",
        "common.retry": "再試行",
        "common.drop": "削除",
        "common.enable": "有効化",
        "common.enabled": "有効",
        "common.preview": "プレビュー",
        "common.now": "たった今",
        "common.unavailable": "利用不可",

        // Language & Appearance
        "language.title": "言語",
        "language.system": "システムに従う",
        "appearance.title": "外観",
        "appearance.solar_auto": "地域の日の出・日の入",
        "appearance.system": "システムに従う",
        "appearance.light": "ライト",
        "appearance.dark": "ダーク",
        "appearance.solar_schedule_hint": "%@ · 日の出 %@ / 日の入 %@",
        "appearance.solar_polar_day": "%@ · 白夜",
        "appearance.solar_polar_night": "%@ · 極夜",

        // Relative time
        "time.minutes_short": "%d分",
        "time.hours_short": "%d時間",
        "time.days_short": "%d日",

        // Needs You kind & buckets
        "kind.approval": "承認待ち",
        "kind.reply": "返信待ち",
        "kind.error": "異常",
        "kind.done": "完了",
        "bucket.needs_you": "要対応",
        "bucket.working": "進行中",
        "bucket.settled": "対応済み",

        // Scope
        "scope.read": "閲覧",
        "scope.reply": "返信",
        "scope.approve": "承認",

        // Transport & connection
        "transport.direct": "LAN 直接接続",
        "transport.relay": "暗号化リレー",
        "transport.offline": "オフライン",
        "connection.connected": "接続済み",
        "connection.syncing": "同期中",
        "connection.offline": "オフライン",
        "connection.revoked": "失効済み",

        // Inbox
        "inbox.title": "要対応",
        "inbox.empty_no_hosts": "ホストが未接続です",
        "inbox.empty_pair_action": "ホストを追加",
        "inbox.empty_all_clear": "対応待ちはありません",
        "inbox.select_item": "項目を選択してください",
        "inbox.empty_no_matches": "一致する項目がありません",
        "inbox.host_unreachable_single": "%@ に接続できません",
        "inbox.hosts_unreachable_count": "%d 台のホストに接続できません",
        "inbox.queued_offline_count": "オフライン保留 %d 件",
        "inbox.queued_offline_a11y": "オフライン保留中",
        "inbox.draft_a11y": "未送信の下書き",
        "inbox.working_active_count": "%d 件稼働中",
        "inbox.other_groups": "その他のグループ",
        "inbox.more": "その他",
        "hosts.device_id": "デバイス ID",

        // Actions & detail sheet
        "action.approve": "許可",
        "action.deny": "拒否",
        "action.reply": "返信",
        "action.send": "送信",
        "action.mark_read": "既読にする",
        "action.recommended": "推奨",
        "action.dismiss_request": "取り下げる",
        "action.dismiss_alert": "アラートを消す",
        "inbox.quota_reset": "5 時間の上限に達しました。%@ にリセットされます。",
        "action.dismissing_request": "取り下げ中…",
        "detail.dismiss_confirm_title": "この依頼を取り下げますか？",
        "detail.dismiss_confirm_message": "この質問を取り下げ済みにして要対応から外します。元に戻せません。",
        "detail.stale_requester_hint": "元の依頼者が変更されたため直接返信できません。取り下げるかチャットで新しく送信してください。",
        "detail.recent_context": "最近のグループ履歴",
        "detail.no_recent_messages": "最近のメッセージはありません。",
        "detail.optional_note": "メモ（任意）…",
        "detail.reply_placeholder": "%@ に返信…",
        "detail.reply_a11y_send": "返信を送信",
        "detail.dictate_start_a11y": "音声入力",
        "detail.dictate_stop_a11y": "音声入力を停止",
        "detail.open_chat_a11y": "グループチャットを開く",
        "detail.open_web_a11y": "Web ワークスペースで開く",
        "detail.loading_full_message": "全文を読み込み中…",

        // Web workspace
        "web.title": "ワークスペース",
        "web.open_inbox": "要対応",
        "web.workspace_tab": "ワークスペース",
        "web.workspace_menu_a11y": "ワークスペースメニュー",
        "web.switch_host_a11y": "ホストを切り替え",
        "web.back_a11y": "戻る",
        "web.reload_a11y": "再読み込み",
        "web.more_a11y": "その他の操作",
        "web.open_in_safari": "Safari で開く",
        "web.paste_login_link": "ログインリンクを開く…",
        "web.login_link_title": "Web ログインリンクを開く",
        "web.login_link_placeholder": "https://…/api/v1/web_access/exchange?code=… を貼り付け",
        "web.login_link_message": "ホストのワンタイム Web ログインリンクを貼り付けてアプリ内でサインインします。",
        "web.login_link_open": "開く",
        "web.login_link_invalid": "ペアリング済みホストの有効なリンクを入力してください。",
        "web.manage_hosts": "ホスト管理",
        "web.pair_host": "ホストをペアリング",
        "web.empty_no_hosts": "Web 接続可能なホストがありません",
        "web.empty_relay_only": "このホストは暗号化リレー専用です",
        "web.empty_relay_action": "ネイティブチャットを開く",
        "web.load_failed_title": "ワークスペースを読み込めません",
        "web.load_failed_retry": "再試行",
        "web.connecting_to_host": "%@ に接続中…",
        "web.connecting_open_inbox": "要対応を見る",
        "web.connecting_retry": "再試行",
        "web.process_failed": "ページが繰り返し終了しました。もう一度お試しください。",
        "web.switch_workspace_section": "ワークスペース切替",
        "web.switched_to_host": "%@ に切り替えました",
        "web.workspace_pending_count": "要対応 %d 件",

        // Group chat
        "chat.groups_section": "グループ",
        "chat.empty_messages": "メッセージはまだありません。送信して開始できます。",
        "chat.message_placeholder": "%@ に送信…",
        "chat.send_a11y": "メッセージを送信",
        "chat.refresh_a11y": "メッセージを更新",
        "chat.you": "自分",
        "chat.copy_message": "メッセージをコピー",
        "chat.copy_unsent": "送信できませんでした。本文をコピー",
        "chat.copied": "コピーしました",
        "chat.reply_to_sender": "%@ に送信",

        // Feedback banners
        "banner.approved": "許可しました",
        "banner.denied": "拒否しました",
        "banner.sent_option": "送信しました：%@",
        "banner.reply_sent": "返信を送信しました",
        "banner.request_dismissed": "依頼を取り下げました",
        "banner.message_sent": "メッセージを送信しました",
        "banner.action_synced": "操作を同期しました",
        "banner.action_rejected": "ホストにより拒否されました",
        "banner.queued_offline": "オフライン保存済み・再接続後に自動送信します",
        "banner.synced_queued": "保留中の操作を %d 件同期しました",
        "banner.queued_attention": "確認が必要な保留操作があります",
        "banner.paired_with": "%@ とペアリングしました",
        "banner.disconnected": "%@ を切断しました",
        "banner.relay_saved": "リモートリレーを保存しました",
        "banner.relay_cleared": "リモートリレーを解除しました",
        "banner.host_renamed": "%@ に名前を変更しました",

        // Hosts management
        "hosts.title": "ホスト",
        "hosts.section_paired": "ペアリング済みホスト",
        "hosts.pair_first": "最初のホストを追加",
        "hosts.pair_another_a11y": "別のホストを追加",
        "hosts.section_offline_queue": "オフラインキュー",
        "hosts.waiting_connection": "ホストへの再接続待ち",
        "hosts.retry_queued": "保留中の操作を再試行",
        "hosts.section_security": "デバイスとセキュリティ",
        "hosts.biometric_lock": "%@ ロック",
        "hosts.wake_notifications": "ウェイク通知",
        "hosts.apns_ready": "APNs 準備完了",
        "hosts.denied_in_settings": "設定で無効",
        "hosts.open_settings": "設定を開く",
        "hosts.device_key": "デバイス鍵",
        "hosts.relay_configured_suffix": "%@ · リレー設定済み",
        "hosts.remote_relay": "リモートリレー",
        "hosts.rename": "名前を変更",
        "hosts.rename_title": "ホスト名を変更",
        "hosts.rename_placeholder": "ホスト表示名",
        "hosts.retry_connect": "再試行",
        "hosts.re_pair": "再ペアリング",
        "hosts.disconnect": "切断",

        // App updates
        "update.section_title": "アプリとアップデート",
        "update.current_version": "現在のバージョン",
        "update.check_now": "アップデートを確認",
        "update.checking": "確認中…",
        "update.up_to_date": "最新バージョンです",
        "update.banner_available": "新しいバージョン %@ があります",
        "update.available_title": "%@ へアップデート可能",
        "update.action_update": "更新",
        "update.open_testflight": "TestFlight を開く",
        "update.dismiss_a11y": "アップデート通知を閉じる",
        "update.check_failed": "アップデートの確認に失敗しました",
        "hosts.last_synced": "最終同期 · %@",
        "hosts.last_synced_now": "たった今同期",
        "hosts.disconnect_confirm_title": "%@ を切断しますか？",
        "hosts.disconnect_confirm_action": "失効して切断",
        "hosts.disconnect_confirm_message": "このホスト上のデバイス認証を失効させ、ローカルキューを削除します。他のホストには影響しません。",

        // Remote relay sheet
        "relay.title": "リモートリレー",
        "relay.host_label": "ホスト",
        "relay.status_label": "状態",
        "relay.e2ee_fingerprint": "E2EE フィンガープリント",
        "relay.url_placeholder": "https://relay.example.com",
        "relay.token_placeholder": "リレーアクセストークン（任意）",
        "relay.footer": "リレー経由の通信はエンドツーエンドで暗号化されます。空欄にすると LAN 直接接続のみを使用します。",
        "relay.clear_action": "リモートリレーを解除",
        "relay.invalid_scheme": "有効な https:// または wss:// アドレスを入力してください。",
        "relay.invalid_url": "有効なリレーアドレスを入力してください。",

        // Pairing
        "pairing.title": "ホストを追加",
        "pairing.rescan": "再スキャン",
        "pairing.camera_unavailable": "カメラを利用できません",
        "pairing.camera_denied": "カメラへのアクセスがオフです",
        "pairing.enable_camera": "カメラを許可",
        "pairing.open_settings": "設定を開く",
        "pairing.paste_heading": "またはペアリング情報を貼り付け",
        "pairing.paste_placeholder": "QR の JSON または cccc://pair リンクを貼り付け",
        "pairing.clipboard_empty": "クリップボードが空です。",
        "pairing.host_id": "ホスト ID",
        "pairing.host_key": "ホスト鍵",
        "pairing.device_key": "デバイス鍵",
        "pairing.per_host_generated": "ホストごとに自動生成 (Ed25519)",
        "pairing.scopes": "権限",
        "pairing.host_address": "ホストアドレス",
        "pairing.lan_address_optional": "LAN アドレス（任意）",
        "pairing.lan_address_placeholder": "http://192.168.1.24:8848",
        "pairing.relay_only_placeholder": "空欄で暗号化リレー経由のペアリング",
        "pairing.relay_token_label": "リレーアクセストークン（任意）",
        "pairing.relay_token_placeholder": "リレーパスフレーズ（任意）",
        "pairing.host_name": "ホスト名",
        "pairing.host_name_placeholder": "Mac Studio",
        "pairing.this_device": "このデバイス",
        "pairing.this_device_placeholder": "iPhone",
        "pairing.submit": "Ed25519 鍵でペアリング",
        "pairing.submitting": "ペアリング中…",
        "pairing.invalid_address": "有効な http:// または https:// アドレスを入力してください。",

        // Biometrics & speech
        "biometric.locked_title": "CCCC はロック中です",
        "biometric.unlock_with": "%@ でロック解除",
        "biometric.passcode": "パスコード",
        "biometric.reason": "ホストからの依頼を確認・承認するにはロックを解除してください。",
        "speech.permission_required": "音声認識の権限が必要です。",
        "speech.mic_required": "マイクの権限が必要です。",
        "speech.unavailable": "音声認識は現在利用できません。",
        "speech.ios_only": "音声入力は iOS デバイスでのみ利用できます。",

        // Notifications & Widgets
        "notify.fallback_approval": "エージェントが承認を待っています。",
        "notify.fallback_reply": "エージェントが返信を待っています。",
        "notify.fallback_error": "メンバーから異常が報告されました。",
        "notify.fallback_done": "完了した作業を確認できます。",
        "notify.inbox_updated": "受信トレイが更新されました。",
        "notify.item_unavailable": "この項目はもうありません。",
        "notify.reply_placeholder": "エージェントへ返信…",
        "widget.description": "複数ホストの要対応件数と最新項目を表示します。",
        "widget.waiting_compact": "CCCC · 要対応 %d 件",
        "widget.waiting_count": "要対応 %d 件",
        "widget.waiting_label": "要対応",
        "widget.approval_count": "承認 %d",
        "widget.reply_count": "返信 %d",
        "widget.error_count": "異常 %d",
        "widget.all_clear_hosts": "全ホスト対応待ちなし",
        "widget.no_pending_hosts": "対応待ちの項目はありません",

        // Errors
        "error.host_unreachable": "ホストに接続できません：%@",
        "error.unauthorized_revoked": "このホストでのデバイス認証は失効しています。",
        "error.insufficient_scope": "このホストで「%@」権限がありません。",
        "error.invalid_pairing": "無効なペアリングコード：%@",
        "error.pairing_expired": "ペアリングコードの有効期限が切れています。ホスト側で再生成してください。",
        "error.invalid_response": "ホストからの応答が不正です：%@",
        "error.missing_credential": "キーチェーンに認証情報がありません。再度ペアリングしてください。",
        "error.conflict": "操作が競合しました：%@",
        "error.host_mismatch": "このアドレスで別のホストが応答しました。",
        "error.secure_storage": "セキュアストレージを利用できません：%@",
        "error.offline_cached": "オフライン · キャッシュを表示中",
        "error.host_not_in_core": "このホストは未ペアリングです。",
        "error.requester_unknown": "元の依頼者を確認できません。この依頼を取り下げるか新しいメッセージを送ってください。",
        "error.requester_unavailable": "元の依頼者は退出または変更されました。この依頼を取り下げてください。",
        "error.reply_request_closed": "この依頼はすでに回答または終了されています。",
        "error.unsupported_request_source": "別のグループからの依頼です。グループチャットで返信してください。",
        "error.question_unavailable": "選択肢を読み込めませんでした。テキストで返信してください。",
        "error.attachments_unsupported": "このメンバーはテキスト返信のみ対応しています。",
        "error.scope_denied": "この操作は現在のホストまたはデバイス権限で許可されていません。",
        "error.dismiss_requires_update": "iPhone から取り下げるにはアプリとホストを更新するか、PC 側で取り下げてください。",
        "error.dismiss_host_outdated": "このホストは iPhone からの取り下げに未対応です。ホストを更新するか PC 側で取り下げてください。",
    ]
}
