import CCCCCompanionCore
import Foundation

// MARK: - Runtime Launch Command Model / Effort Codec

/// 与桌面端 `runtimeModelCommand.ts` 保持一致的命令模型与思考强度读写器。
/// - Codex: `-m <model>` 与 `-c model_reasoning_effort=<effort>`
/// - Claude: `--model <model>` 与 `--effort <effort>`
/// - Antigravity: `--model <model>`（思考强度内嵌于模型 ID，如 `gemini-4-neon-high`）
public enum WorkspaceRuntimeCommandCodec {
    public static let claudePresetModels: [NativeRuntimeModelOption] = [
        NativeRuntimeModelOption(id: "opus", label: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"]),
        NativeRuntimeModelOption(id: "sonnet", label: "Sonnet", efforts: ["low", "medium", "high", "xhigh", "max"]),
        NativeRuntimeModelOption(id: "haiku", label: "Haiku", efforts: []),
    ]

    public static let codexPresetEfforts: [String] = ["low", "medium", "high", "xhigh"]

    public static func readModel(runtime: String, command: String) -> String? {
        let tokens = tokenize(command)
        for index in tokens.indices {
            let token = tokens[index]
            if token == "--model" || (runtime == "codex" && token == "-m") {
                if index + 1 < tokens.count {
                    return stripQuotes(tokens[index + 1]).nonEmpty
                }
            } else if token.hasPrefix("--model=") {
                return stripQuotes(String(token.dropFirst("--model=".count))).nonEmpty
            } else if runtime == "codex", token.hasPrefix("-m=") {
                return stripQuotes(String(token.dropFirst("-m=".count))).nonEmpty
            }
        }
        return nil
    }

    public static func readEffort(runtime: String, command: String) -> String? {
        if runtime == "antigravity" {
            guard let model = readModel(runtime: runtime, command: command) else { return nil }
            return splitAntigravityModel(model).effort
        }
        let tokens = tokenize(command)
        for index in tokens.indices {
            let token = tokens[index]
            if runtime == "claude" {
                if token == "--effort", index + 1 < tokens.count {
                    return stripQuotes(tokens[index + 1]).lowercased().nonEmpty
                }
                if token.hasPrefix("--effort=") {
                    return stripQuotes(String(token.dropFirst("--effort=".count))).lowercased().nonEmpty
                }
            } else if runtime == "codex" {
                if (token == "-c" || token == "--config"), index + 1 < tokens.count {
                    let arg = stripQuotes(tokens[index + 1])
                    if arg.hasPrefix("model_reasoning_effort=") {
                        return stripQuotes(String(arg.dropFirst("model_reasoning_effort=".count))).lowercased().nonEmpty
                    }
                }
            }
        }
        return nil
    }

    public static func applying(
        runtime: String,
        baseCommand: String,
        recommendedCommand: String,
        model: String?,
        effort: String?
    ) -> String {
        let cleanBase = baseCommand.trimmingCharacters(in: .whitespacesAndNewlines)
        let seed = cleanBase.isEmpty ? recommendedCommand.trimmingCharacters(in: .whitespacesAndNewlines) : cleanBase
        var tokens = tokenize(seed)
        if tokens.isEmpty {
            tokens = [defaultExecutable(for: runtime)]
        }

        // 移除已有的 model / effort 参数，保持命令幂等干净。
        var cleaned: [String] = []
        var index = 0
        while index < tokens.count {
            let token = tokens[index]
            if token == "--model" || (runtime == "codex" && token == "-m") {
                index += 2
                continue
            }
            if token.hasPrefix("--model=") || (runtime == "codex" && token.hasPrefix("-m=")) {
                index += 1
                continue
            }
            if runtime == "claude" {
                if token == "--effort" {
                    index += 2
                    continue
                }
                if token.hasPrefix("--effort=") {
                    index += 1
                    continue
                }
            }
            if runtime == "codex", (token == "-c" || token == "--config"), index + 1 < tokens.count {
                let next = stripQuotes(tokens[index + 1])
                if next.hasPrefix("model_reasoning_effort=") {
                    index += 2
                    continue
                }
            }
            cleaned.append(token)
            index += 1
        }

        let trimmedModel = model?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let trimmedEffort = effort?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().nonEmpty

        if let trimmedModel {
            if runtime == "codex" {
                cleaned.append(contentsOf: ["-m", trimmedModel])
            } else {
                cleaned.append(contentsOf: ["--model", trimmedModel])
            }
        }
        if let trimmedEffort, runtime != "antigravity" {
            if runtime == "codex" {
                cleaned.append(contentsOf: ["-c", "model_reasoning_effort=\(trimmedEffort)"])
            } else if runtime == "claude" {
                cleaned.append(contentsOf: ["--effort", trimmedEffort])
            }
        }

        return cleaned.joined(separator: " ")
    }

    public static func splitAntigravityModel(_ labelOrID: String) -> (family: String, effort: String?) {
        let trimmed = labelOrID.trimmingCharacters(in: .whitespacesAndNewlines)
        let knownEfforts: Set<String> = ["none", "low", "medium", "high", "xhigh", "max"]
        if trimmed.hasSuffix(")"), let openParen = trimmed.lastIndex(of: "(") {
            let inside = String(trimmed[trimmed.index(after: openParen)..<trimmed.index(before: trimmed.endIndex)])
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            if knownEfforts.contains(inside) {
                let family = String(trimmed[..<openParen]).trimmingCharacters(in: .whitespacesAndNewlines)
                return (family, inside)
            }
        }
        for effort in ["xhigh", "medium", "high", "low", "max"] {
            let suffix = "-\(effort)"
            if trimmed.lowercased().hasSuffix(suffix), trimmed.count > suffix.count {
                let family = String(trimmed.dropLast(suffix.count))
                return (family, effort)
            }
        }
        return (trimmed, nil)
    }

    private static func defaultExecutable(for runtime: String) -> String {
        switch runtime {
        case "antigravity": return "agy"
        default: return runtime
        }
    }

    private static func stripQuotes(_ value: String) -> String {
        var result = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if result.count >= 2,
           (result.hasPrefix("\"") && result.hasSuffix("\"")) ||
           (result.hasPrefix("'") && result.hasSuffix("'"))
        {
            result = String(result.dropFirst().dropLast())
        }
        return result
    }

    private static func tokenize(_ command: String) -> [String] {
        var tokens: [String] = []
        var current = ""
        var quote: Character?

        for ch in command {
            if let activeQuote = quote {
                if ch == activeQuote {
                    quote = nil
                }
                current.append(ch)
            } else if ch == "\"" || ch == "'" {
                quote = ch
                current.append(ch)
            } else if ch.isWhitespace {
                if !current.isEmpty {
                    tokens.append(current)
                    current = ""
                }
            } else {
                current.append(ch)
            }
        }
        if !current.isEmpty {
            tokens.append(current)
        }
        return tokens
    }
}

// MARK: - JSONValue Parsing Helpers

extension String {
    var nonEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

extension JSONValue {
    var intValue: Int? {
        switch self {
        case .integer(let v): return Int(v)
        case .number(let v): return Int(v)
        case .string(let s): return Int(s.trimmingCharacters(in: .whitespacesAndNewlines))
        default: return nil
        }
    }

    var nonEmptyString: String? {
        stringValue?.nonEmpty
    }

    var stringArrayValue: [String] {
        (arrayValue ?? []).compactMap(\.nonEmptyString)
    }
}

public enum WorkspaceToolsJSONParser {
    public static func parseTask(_ value: JSONValue) -> NativeTaskItem? {
        guard let id = value["id"]?.nonEmptyString else { return nil }
        let title = value["title"]?.nonEmptyString ?? id
        let status = NativeTaskStatus(rawValue: (value["status"]?.nonEmptyString ?? "planned").lowercased()) ?? .planned
        let priority = NativeTaskPriority.parse(value["priority"]?.stringValue)
        let assignee = value["assignee"]?.nonEmptyString
        let outcome = value["outcome"]?.stringValue ?? ""
        let notes = value["notes"]?.stringValue ?? ""
        let waitingOn = NativeTaskWaitingOn.parse(value["waiting_on"]?.stringValue)
        let blockedBy = value["blocked_by"]?.stringArrayValue ?? []
        let handoffTo = value["handoff_to"]?.nonEmptyString
        let parentID = value["parent_id"]?.nonEmptyString
        let rev = value["rev"]?.intValue ?? 0
        let updatedAt = value["updated_at"]?.nonEmptyString ?? value["created_at"]?.nonEmptyString

        let checklist: [NativeTaskChecklistItem] = (value["checklist"]?.arrayValue ?? []).compactMap { item in
            guard let text = item["text"]?.nonEmptyString else { return nil }
            let itemID = item["id"]?.nonEmptyString ?? UUID().uuidString
            let itemStatus = item["status"]?.nonEmptyString ?? "pending"
            return NativeTaskChecklistItem(id: itemID, text: text, status: itemStatus)
        }

        // 支持多种后端/消息关联字段（source.event_id / source_event_id / message_id / event_id）。
        let linkedMessageID = firstNonEmpty(
            value["source"]?["event_id"],
            value["source"]?["message_id"],
            value["source_event_id"],
            value["message_id"],
            value["event_id"]
        )

        return NativeTaskItem(
            id: id,
            title: title,
            status: status,
            priority: priority,
            assignee: assignee,
            outcome: outcome,
            notes: notes,
            checklist: checklist,
            waitingOn: waitingOn,
            blockedBy: blockedBy,
            handoffTo: handoffTo,
            parentID: parentID,
            linkedMessageID: linkedMessageID,
            rev: rev,
            updatedAt: updatedAt
        )
    }

    public static func parseActor(_ value: JSONValue, isRemote: Bool = false) -> NativeGroupActor? {
        guard let id = value["id"]?.nonEmptyString ?? value["actor_id"]?.nonEmptyString else { return nil }
        let title = value["title"]?.stringValue ?? ""
        let roleRaw = (value["role"]?.nonEmptyString ?? "peer").lowercased()
        let role: NativeActorRole = roleRaw == "foreman" ? .foreman : .peer
        let runtime = value["runtime"]?.nonEmptyString ?? "claude"
        let runtimeMode = value["runtime_mode"]?.nonEmptyString ?? "default"

        let command: String
        if let str = value["command"]?.stringValue {
            command = str
        } else if let arr = value["command"]?.arrayValue {
            command = arr.compactMap(\.stringValue).joined(separator: " ")
        } else {
            command = ""
        }

        let enabled = value["enabled"]?.boolValue ?? true
        let running = value["running"]?.boolValue ?? false
        let unreadCount = value["unread_count"]?.intValue ?? 0
        let currentTaskID =
            value["current_task_id"]?.nonEmptyString ??
            value["agent_state"]?["active_task_id"]?.nonEmptyString

        let attentionReason = firstNonEmpty(
            value["attention_reason"],
            value["manual_start_hint"],
            value["start_error"]?["message"],
            value["terminal_ready_hint"]
        )

        let isChet =
            value["is_chet"]?.boolValue == true ||
            value["kind"]?.nonEmptyString == "chet" ||
            value["chet_id"]?.nonEmptyString != nil ||
            value["chet"]?.nonEmptyString != nil

        let remoteOwner = firstNonEmpty(
            value["owner_handle"],
            value["member_handle"],
            value["owner"]
        )

        let presenceState = parsePresenceState(value, running: running, attentionReason: attentionReason)
        let modelLabel = firstNonEmpty(
            value["model_label"],
            value["effective_model"],
            value["model"]
        )
        let effortLabel = firstNonEmpty(value["effort"], value["reasoning_effort"])

        return NativeGroupActor(
            id: id,
            title: title,
            role: role,
            runtime: runtime,
            runtimeMode: runtimeMode,
            command: command,
            enabled: enabled,
            running: running,
            presenceState: presenceState,
            attentionReason: attentionReason,
            currentTaskID: currentTaskID,
            unreadCount: unreadCount,
            isRemote: isRemote || value["remote"]?.boolValue == true || remoteOwner != nil,
            remoteOwner: remoteOwner,
            isChet: isChet,
            modelLabel: modelLabel,
            effortLabel: effortLabel
        )
    }

    private static func parsePresenceState(
        _ value: JSONValue,
        running: Bool,
        attentionReason: String?
    ) -> NativeActorPresenceState {
        let rawState = (firstNonEmpty(value["presence_state"], value["state"], value["status"]) ?? "").lowercased()

        switch rawState {
        case "working", "busy", "running", "thinking": return .working
        case "free", "idle", "ready", "online": return .free
        case "blocked", "waiting", "waiting_user", "error", "failed": return .blocked
        case "stopped", "offline", "disabled": return .stopped
        default:
            if attentionReason != nil { return .blocked }
            return running ? .free : .stopped
        }
    }

    public static func parseRuntimeOption(_ value: JSONValue) -> NativeRuntimeOption? {
        guard let name = value["name"]?.nonEmptyString else { return nil }
        let displayName = value["display_name"]?.nonEmptyString ?? name.capitalized
        let available = value["available"]?.boolValue ?? false
        let recommendedCommand = value["recommended_command"]?.nonEmptyString ?? value["command"]?.nonEmptyString ?? ""
        let supportedModes = value["supported_modes"]?.stringArrayValue ?? ["default"]
        let defaultMode = value["default_mode"]?.nonEmptyString ?? "default"
        return NativeRuntimeOption(
            id: name,
            displayName: displayName,
            available: available,
            recommendedCommand: recommendedCommand,
            supportedModes: supportedModes.isEmpty ? ["default"] : supportedModes,
            defaultMode: defaultMode
        )
    }

    public static func parseRuntimeModel(_ value: JSONValue) -> NativeRuntimeModelOption? {
        guard let id = value["id"]?.nonEmptyString else { return nil }
        let label = value["label"]?.nonEmptyString ?? id
        let description = value["description"]?.nonEmptyString
        let isDefault = value["is_default"]?.boolValue ?? false
        let defaultEffort = value["default_effort"]?.nonEmptyString
        let efforts = (value["efforts"]?.arrayValue ?? []).compactMap { item -> String? in
            item["value"]?.nonEmptyString ?? item.nonEmptyString
        }
        return NativeRuntimeModelOption(
            id: id,
            label: label,
            description: description,
            isDefault: isDefault,
            defaultEffort: defaultEffort,
            efforts: efforts
        )
    }

    public static func parseChetOption(_ value: JSONValue) -> NativeChetOption? {
        guard let id = firstNonEmpty(value["id"], value["chet"], value["name"]) else {
            return nil
        }
        let name = firstNonEmpty(value["title"], value["name"]) ?? id
        let runtime = firstNonEmpty(value["effective_runtime"], value["runtime"])
        let model = value["model"]?.nonEmptyString
        return NativeChetOption(id: id, name: name, runtime: runtime, model: model)
    }

    private static func firstNonEmpty(_ candidates: JSONValue?...) -> String? {
        for item in candidates {
            if let value = item?.nonEmptyString {
                return value
            }
        }
        return nil
    }

    public static func parseSettings(_ value: JSONValue) -> NativeGroupSettings {
        let root = value["settings"] ?? value
        return NativeGroupSettings(
            defaultSendTo: root["default_send_to"]?.nonEmptyString ?? "foreman",
            mailNoticeAfterSeconds: root["mail_notice_after_seconds"]?.intValue ?? 1800,
            mailNoticeIdleAfterSeconds: root["mail_notice_idle_after_seconds"]?.intValue ?? 60,
            replyNoticeAfterSeconds: root["reply_notice_after_seconds"]?.intValue ?? 900,
            terminalTranscriptVisibility: root["terminal_transcript_visibility"]?.nonEmptyString ?? "foreman"
        )
    }
}
