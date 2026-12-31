#if os(iOS)
import CCCCCompanionCore
import SwiftUI

private struct LaunchChoice: Identifiable, Hashable {
    let id: JSONValue
    let title: String
    let profile: Bool
}

private struct ModelChoice: Identifiable, Hashable {
    let id: String
    let title: String
    let efforts: [String]

    init?(_ value: JSONValue) {
        id = value.threadString("id")
        guard !id.isEmpty else { return nil }
        let label = value.threadString("label")
        title = label.isEmpty ? id : label
        efforts = value.threadArray("efforts").map { $0.threadString("value") }.filter { !$0.isEmpty }
    }
}

private extension ChetClient {
    func launches() async throws -> [LaunchChoice] {
        async let runtimes = perform("/api/v1/runtimes")
        async let profiles = perform("/api/v1/profiles", query: [URLQueryItem(name: "view", value: "accessible")])
        let catalog = try await runtimes.threadArray("runtimes")
        let supported: Set<String> = [
            "codex", "claude", "grok", "opencode", "kilo", "pi", "antigravity", "copilot",
            "devin", "kimi", "auggie", "kiro", "hermes", "droid", "qoder", "vibe"
        ]
        var options: [LaunchChoice] = []
        var modes: [String: String] = [:]
        var seen = Set<JSONValue>()
        for entry in catalog {
            let name = entry.threadString("name")
            guard supported.contains(name) else { continue }
            modes[name] = entry.threadString("voice_mode")
            let value = JSONValue.object(["runtime": .string(name)])
            guard entry["available"]?.boolValue == true, seen.insert(value).inserted else { continue }
            let label = entry.threadString("display_name")
            options.append(LaunchChoice(id: value, title: label.isEmpty ? name : label, profile: false))
        }
        let available = try await profiles
        for item in available.threadArray("profiles") {
            let runtime = item.threadString("runtime")
            let id = item.threadString("id")
            let mode = item.threadString("runtime_mode")
            guard supported.contains(runtime), !id.isEmpty else { continue }
            let acp = modes[runtime] == "acp" ||
                (modes[runtime, default: ""].isEmpty && !["codex", "claude"].contains(runtime))
            if acp && !["hermes", "grok"].contains(runtime) && mode != "acp" { continue }
            if !acp && !["default", "structured", ""].contains(mode) { continue }
            let scope = item.threadString("scope")
            let owner = item.threadString("owner_id")
            let value = JSONValue.object(["profile_id": .string(id),
                                          "profile_scope": .string(scope.isEmpty ? "global" : scope),
                                          "profile_owner": .string(owner)])
            guard seen.insert(value).inserted else { continue }
            let name = item.threadString("name")
            let title = [name.isEmpty ? id : name, runtime, owner].filter { !$0.isEmpty }.joined(separator: " · ")
            options.append(LaunchChoice(id: value, title: title, profile: true))
        }
        return options
    }

    func models(_ runtime: String) async throws -> [ModelChoice] {
        guard NativeThread.safeSegment(runtime) else { throw ChetProblem.invalid }
        let response = try await perform("/api/v1/runtimes/\(runtime)/models")
        return response.threadArray("models").compactMap(ModelChoice.init)
    }
}

struct ChetRuntimePickerSheet: View {
    let client: ChetClient
    @State private var row: NativeThreadSummary
    let onChange: (NativeThreadSummary) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.threadHostVisible) private var hostVisible
    @State private var choices: [LaunchChoice] = []
    @State private var launch: JSONValue
    @State private var models: [ModelChoice] = []
    @State private var model: String
    @State private var effort: String
    @State private var changing = false
    @State private var loading = false
    @State private var confirmation: [String: JSONValue]?
    @State private var problem: String?
    @State private var reload = UUID()

    init(client: ChetClient, summary: NativeThreadSummary, onChange: @escaping (NativeThreadSummary) -> Void) {
        self.client = client
        _row = State(initialValue: summary)
        _launch = State(initialValue: summary.thread.isGroup ? .null : summary.raw["runtime"] ?? .null)
        _model = State(initialValue: Self.saved(summary, "model"))
        _effort = State(initialValue: Self.saved(summary, "effort"))
        self.onChange = onChange
    }

    private static func saved(_ row: NativeThreadSummary, _ field: String) -> String {
        guard let choice = row.raw["model"], choice.threadString("runtime") == row.runtime else { return "" }
        return choice.threadString(field)
    }

    private var canSwitch: Bool { !row.thread.isGroup && !row.thread.isMain }
    private var newLaunch: Bool { canSwitch && launch != (row.raw["runtime"] ?? .null) }
    private var changed: Bool {
        newLaunch || model != Self.saved(row, "model") || effort != Self.saved(row, "effort")
    }

    var body: some View {
        NavigationStack {
            Form {
                if canSwitch { launchSection }
                if !newLaunch && !row.runtime.isEmpty && !row.thread.isMain { modelSection }
                if let problem {
                    Section {
                        Text(problem).foregroundStyle(.red)
                        Button(L10n.t("chet.retry")) { reload = UUID() }
                    }
                }
            }
            .disabled(changing)
            .navigationTitle(chetString(canSwitch ? "runtime" : "model"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("chet.close")) { dismiss() }.disabled(changing)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if changing { ProgressView() }
                    else {
                        Button(chetString("apply")) { apply() }
                            .disabled(!changed || loading)
                            .accessibilityIdentifier("thread.settings.apply")
                    }
                }
            }
        }
        .interactiveDismissDisabled(changing)
        .task(id: hostVisible && phase == .active ? reload : nil) {
            guard hostVisible, phase == .active, client.hostID == row.thread.hostID else { return }
            problem = nil
            loading = true
            defer { if !Task.isCancelled { loading = false } }
            // The override can follow a Profile. Only the server's effective
            // runtime selects the model list, never a previous local guess.
            let runtime = row.runtime
            models = []
            if canSwitch {
                do {
                    let latest = try await client.launches()
                    try Task.checkCancellation()
                    choices = latest
                } catch { if !Task.isCancelled { problem = ChetProblem.describe(error) } }
            }
            guard !Task.isCancelled, !runtime.isEmpty, !row.thread.isMain else { return }
            do {
                let latest = try await client.models(runtime)
                guard !Task.isCancelled, row.runtime == runtime else { return }
                models = latest
            } catch { if !Task.isCancelled { problem = ChetProblem.describe(error) } }
        }
        .alert(chetString("changeConfirm"), isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        ), presenting: confirmation) { fields in
            Button(chetString("discardAndSwitch"), role: .destructive) {
                var confirmed = fields
                confirmed["discard_current_work"] = .bool(true)
                submit(confirmed)
            }
            Button(L10n.t("common.cancel"), role: .cancel) {
                launch = row.raw["runtime"] ?? .null
                model = Self.saved(row, "model")
                effort = Self.saved(row, "effort")
            }
        }
    }

    private var launchSection: some View {
        Section {
            Picker(chetString(newLaunch ? "pendingRuntime" : "runtime"), selection: $launch) {
                Text(chetString("follow")).tag(JSONValue.null)
                if launch != .null && !choices.contains(where: { $0.id == launch }) {
                    Text(row.runtime.isEmpty ? chetString("contentUnavailable") : row.runtime).tag(launch)
                }
                Section(chetString("runtime")) {
                    ForEach(choices.filter { !$0.profile }) { item in Text(item.title).tag(item.id) }
                }
                Section(chetString("profile")) {
                    ForEach(choices.filter(\.profile)) { item in Text(item.title).tag(item.id) }
                }
            }
            .accessibilityIdentifier("thread.runtime")
        } footer: {
            if loading { ProgressView().controlSize(.small) }
            else if !row.runtime.isEmpty {
                let current = choices.first { $0.id.threadString("runtime") == row.runtime }?.title ?? row.runtime
                Text(NativeWorkspaceStrings.t("runtime.current") + " · " + current)
            }
        }
    }

    private var modelSection: some View {
        Section {
            Picker(chetString("model"), selection: $model) {
                Text(chetString("follow")).tag("")
                if !model.isEmpty && !models.contains(where: { $0.id == model }) { Text(model).tag(model) }
                ForEach(models) { choice in Text(choice.title).tag(choice.id) }
            }
            .accessibilityIdentifier("thread.model")
            .onChange(of: model) { _, next in
                effort = next == Self.saved(row, "model") ? Self.saved(row, "effort") : ""
            }
            let efforts = models.first(where: { $0.id == model })?.efforts ?? []
            if !efforts.isEmpty || !effort.isEmpty {
                Picker(chetString("effort"), selection: $effort) {
                    Text(chetString("follow")).tag("")
                    if !effort.isEmpty && !efforts.contains(effort) { Text(effort).tag(effort) }
                    ForEach(efforts, id: \.self) { value in Text(value).tag(value) }
                }
            }
        } footer: {
            if !row.status.model.isEmpty {
                Text(chetString("currentModel") + " · " + row.status.model)
            }
            if loading && !canSwitch { ProgressView().controlSize(.small) }
        }
    }

    private func apply() {
        if newLaunch { submit(["runtime": launch]) }
        else {
            let value: JSONValue = model.isEmpty && effort.isEmpty
                ? .null : .object(["model": .string(model), "effort": .string(effort)])
            submit(["model": value])
        }
    }

    private func submit(_ fields: [String: JSONValue]) {
        guard !changing else { return }
        changing = true
        Task {
            defer { changing = false }
            do {
                let updated = try await client.update(row.thread, fields: fields)
                row = updated
                onChange(updated)
                if fields["runtime"] == nil { dismiss(); return }
                launch = updated.raw["runtime"] ?? .null
                model = Self.saved(updated, "model")
                effort = Self.saved(updated, "effort")
                reload = UUID()
            } catch is ThreadChangeRequiresConfirmation {
                if fields["discard_current_work"] == nil { confirmation = fields }
                else { problem = ChetProblem.busy.localizedDescription }
            } catch { problem = ChetProblem.describe(error) }
        }
    }
}
#endif
