import CCCCCompanionCore
import SwiftUI

/// 原生群成员新建（普通 Agent / 拉 Chet 进群）与编辑 Sheet。
public struct NativeActorEditorSheet: View {
    public enum CreateTab: String, CaseIterable, Sendable, Identifiable {
        case agent
        case chet

        public var id: String { rawValue }
    }

    public enum Mode: Sendable {
        case create(initialTab: CreateTab)
        case edit(NativeGroupActor)
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    private let mode: Mode
    private let runtimes: [NativeRuntimeOption]
    private let chets: [NativeChetOption]
    private let language: CompanionLanguage
    private let loadModels: @Sendable (String, Bool) async -> [NativeRuntimeModelOption]
    private let onCreateAgent: (@Sendable (NativeActorCreateInput) async -> Bool)?
    private let onInviteChet: (@Sendable (NativeChetMemberInput) async -> Bool)?
    private let onUpdateAgent: (@Sendable (NativeActorUpdateInput) async -> Bool)?
    private let onRemoveAgent: (@Sendable () async -> Bool)?
    private let errorProvider: (@MainActor () -> String?)?

    @State private var createTab: CreateTab
    @State private var actorID: String
    @State private var title: String
    @State private var role: NativeActorRole
    @State private var runtime: String
    @State private var runtimeMode: String
    @State private var selectedModel: String
    @State private var selectedEffort: String
    @State private var customCommand: String
    @State private var applyLive: Bool = true

    @State private var selectedChetID: String
    @State private var chetTitle: String = ""
    @State private var memoryWhenShared: Bool = false

    @State private var availableModels: [NativeRuntimeModelOption] = []
    @State private var isLoadingModels: Bool = false
    @State private var isSaving: Bool = false
    @State private var validationError: String?
    @State private var showRemoveConfirm: Bool = false

    public init(
        mode: Mode,
        runtimes: [NativeRuntimeOption] = [],
        chets: [NativeChetOption] = [],
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        loadModels: @escaping @Sendable (String, Bool) async -> [NativeRuntimeModelOption],
        onCreateAgent: (@Sendable (NativeActorCreateInput) async -> Bool)? = nil,
        onInviteChet: (@Sendable (NativeChetMemberInput) async -> Bool)? = nil,
        onUpdateAgent: (@Sendable (NativeActorUpdateInput) async -> Bool)? = nil,
        onRemoveAgent: (@Sendable () async -> Bool)? = nil,
        errorProvider: (@MainActor () -> String?)? = nil
    ) {
        self.mode = mode
        self.runtimes = runtimes.isEmpty ? InMemoryWorkspaceToolsService.sampleRuntimes : runtimes
        self.chets = chets
        self.language = language
        self.loadModels = loadModels
        self.onCreateAgent = onCreateAgent
        self.onInviteChet = onInviteChet
        self.onUpdateAgent = onUpdateAgent
        self.onRemoveAgent = onRemoveAgent
        self.errorProvider = errorProvider

        switch mode {
        case .create(let initialTab):
            let defaultRuntime = runtimes.first(where: \.available)?.id ?? "claude"
            let defaultMode = runtimes.first(where: { $0.id == defaultRuntime })?.defaultMode ?? "default"
            self._createTab = State(initialValue: initialTab)
            self._actorID = State(initialValue: "")
            self._title = State(initialValue: "")
            self._role = State(initialValue: .peer)
            self._runtime = State(initialValue: defaultRuntime)
            self._runtimeMode = State(initialValue: defaultMode)
            self._selectedModel = State(initialValue: "")
            self._selectedEffort = State(initialValue: "")
            self._customCommand = State(initialValue: "")
            self._selectedChetID = State(initialValue: chets.first?.id ?? "")
        case .edit(let actor):
            self._createTab = State(initialValue: .agent)
            self._actorID = State(initialValue: actor.id)
            self._title = State(initialValue: actor.title)
            self._role = State(initialValue: actor.role)
            self._runtime = State(initialValue: actor.runtime)
            self._runtimeMode = State(initialValue: actor.runtimeMode)
            self._selectedModel = State(
                initialValue: WorkspaceRuntimeCommandCodec.readModel(runtime: actor.runtime, command: actor.command) ?? ""
            )
            self._selectedEffort = State(
                initialValue: WorkspaceRuntimeCommandCodec.readEffort(runtime: actor.runtime, command: actor.command) ?? ""
            )
            self._customCommand = State(initialValue: actor.command)
            self._selectedChetID = State(initialValue: "")
        }
    }

    private var editingActor: NativeGroupActor? {
        if case .edit(let actor) = mode { return actor }
        return nil
    }

    private var currentRuntimeOption: NativeRuntimeOption? {
        runtimes.first { $0.id == runtime }
    }

    private var effortOptions: [String] {
        if runtime == "antigravity" {
            return []
        }
        if let matched = availableModels.first(where: { $0.id == selectedModel }), !matched.efforts.isEmpty {
            return matched.efforts
        }
        if runtime == "claude" {
            return ["low", "medium", "high", "xhigh", "max"]
        }
        if runtime == "codex" {
            return WorkspaceRuntimeCommandCodec.codexPresetEfforts
        }
        return []
    }

    public var body: some View {
        let _ = locale
        NavigationStack {
            Form {
                if let validationError {
                    Section {
                        Text(validationError)
                            .font(.footnote)
                            .foregroundStyle(CompanionTheme.errorCrimson)
                    }
                }

                if editingActor == nil {
                    Section {
                        Picker("", selection: $createTab) {
                            Text(WorkspaceToolsStrings.t("members.modeAgent", language: language)).tag(CreateTab.agent)
                            Text(WorkspaceToolsStrings.t("members.modeChet", language: language)).tag(CreateTab.chet)
                        }
                        .pickerStyle(.segmented)
                    }
                }

                if editingActor == nil && createTab == .chet {
                    chetInviteForm
                } else {
                    agentForm
                }
            }
            .navigationTitle(
                editingActor != nil
                    ? WorkspaceToolsStrings.t("members.editMember", language: language)
                    : WorkspaceToolsStrings.t("members.addMember", language: language)
            )
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WorkspaceToolsStrings.t("common.cancel", language: language)) {
                        dismiss()
                    }
                    .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        submit()
                    } label: {
                        if isSaving {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(
                                WorkspaceToolsStrings.t(
                                    editingActor != nil ? "common.save" : "common.create",
                                    language: language
                                )
                            )
                            .fontWeight(.semibold)
                        }
                    }
                    .disabled(isSaving || (editingActor == nil && createTab == .chet && chets.isEmpty))
                }
            }
            .task(id: runtime) {
                await fetchModelsForSelectedRuntime(refresh: false)
            }
            .alert(
                WorkspaceToolsStrings.t(
                    "members.removeConfirmTitle",
                    language: language,
                    args: ["name": editingActor?.displayName ?? actorID]
                ),
                isPresented: $showRemoveConfirm
            ) {
                Button(WorkspaceToolsStrings.t("members.actionRemove", language: language), role: .destructive) {
                    guard let onRemoveAgent else { return }
                    isSaving = true
                    Task {
                        let ok = await onRemoveAgent()
                        isSaving = false
                        if ok {
                            dismiss()
                        } else {
                            validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
                        }
                    }
                }
                Button(WorkspaceToolsStrings.t("common.cancel", language: language), role: .cancel) {}
            } message: {
                Text(WorkspaceToolsStrings.t("members.removeConfirmMessage", language: language))
            }
        }
    }

    // MARK: Agent Form

    @ViewBuilder
    private var agentForm: some View {
        Section {
            if editingActor == nil {
                TextField(
                    WorkspaceToolsStrings.t("members.fieldIDPlaceholder", language: language),
                    text: $actorID
                )
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                #endif
            } else {
                LabeledContent(WorkspaceToolsStrings.t("members.fieldID", language: language)) {
                    Text(actorID)
                        .monospaced()
                        .foregroundStyle(CompanionTheme.inkSecondary)
                }
            }

            TextField(
                WorkspaceToolsStrings.t("members.fieldTitlePlaceholder", language: language),
                text: $title
            )

            if editingActor == nil {
                Picker(WorkspaceToolsStrings.t("members.fieldRole", language: language), selection: $role) {
                    ForEach(NativeActorRole.allCases) { option in
                        Text(option.label(language: language)).tag(option)
                    }
                }
            }
        }

        Section(WorkspaceToolsStrings.t("runtime.label", language: language)) {
            Picker(WorkspaceToolsStrings.t("runtime.label", language: language), selection: $runtime) {
                ForEach(runtimes) { option in
                    let suffix = option.available
                        ? ""
                        : " (\(WorkspaceToolsStrings.t("runtime.unavailable", language: language)))"
                    Text("\(option.displayName)\(suffix)").tag(option.id)
                }
            }
            .onChange(of: runtime) { _, newValue in
                if let info = runtimes.first(where: { $0.id == newValue }) {
                    runtimeMode = info.defaultMode
                } else {
                    runtimeMode = "default"
                }
                selectedModel = ""
                selectedEffort = ""
                rebuildCommandFromSelections()
            }

            if currentRuntimeOption?.supportsACP == true {
                Picker(WorkspaceToolsStrings.t("runtime.mode", language: language), selection: $runtimeMode) {
                    Text(WorkspaceToolsStrings.t("runtime.modeDefault", language: language)).tag("default")
                    Text(WorkspaceToolsStrings.t("runtime.modeACP", language: language)).tag("acp")
                }
            }

            if currentRuntimeOption?.supportsDynamicModels == true || !availableModels.isEmpty {
                HStack {
                    Picker(WorkspaceToolsStrings.t("runtime.model", language: language), selection: $selectedModel) {
                        Text(WorkspaceToolsStrings.t("common.default", language: language)).tag("")
                        ForEach(availableModels) { model in
                            Text(model.label).tag(model.id)
                        }
                        if !selectedModel.isEmpty, !availableModels.contains(where: { $0.id == selectedModel }) {
                            Text(selectedModel).tag(selectedModel)
                        }
                    }
                    .onChange(of: selectedModel) { _, _ in
                        if !effortOptions.contains(selectedEffort) {
                            selectedEffort = ""
                        }
                        rebuildCommandFromSelections()
                    }

                    if isLoadingModels {
                        ProgressView().controlSize(.small)
                    } else {
                        Button {
                            Task { await fetchModelsForSelectedRuntime(refresh: true) }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                                .font(.footnote)
                                .foregroundStyle(CompanionTheme.inkSecondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(WorkspaceToolsStrings.t("runtime.refreshModels", language: language))
                    }
                }
            }

            if !effortOptions.isEmpty {
                Picker(WorkspaceToolsStrings.t("runtime.effort", language: language), selection: $selectedEffort) {
                    Text(WorkspaceToolsStrings.t("common.default", language: language)).tag("")
                    ForEach(effortOptions, id: \.self) { effort in
                        Text(effortLabel(effort)).tag(effort)
                    }
                }
                .onChange(of: selectedEffort) { _, _ in
                    rebuildCommandFromSelections()
                }
            }

            if editingActor?.running == true {
                Toggle(WorkspaceToolsStrings.t("members.applyLive", language: language), isOn: $applyLive)
            }
        }

        Section(WorkspaceToolsStrings.t("runtime.command", language: language)) {
            TextField(
                WorkspaceToolsStrings.t("runtime.commandPlaceholder", language: language),
                text: $customCommand,
                axis: .vertical
            )
            .font(.footnote.monospaced())
            #if os(iOS)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            #endif
            .lineLimit(1...4)
        }

        if editingActor != nil, onRemoveAgent != nil {
            Section {
                Button(role: .destructive) {
                    showRemoveConfirm = true
                } label: {
                    HStack {
                        Spacer()
                        Text(WorkspaceToolsStrings.t("members.actionRemove", language: language))
                        Spacer()
                    }
                }
                .disabled(isSaving)
            }
        }
    }

    // MARK: Invite Chet Form

    @ViewBuilder
    private var chetInviteForm: some View {
        if chets.isEmpty {
            Section {
                Text(WorkspaceToolsStrings.t("members.noChetAvailable", language: language))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }
        } else {
            Section {
                Picker(WorkspaceToolsStrings.t("members.fieldChet", language: language), selection: $selectedChetID) {
                    ForEach(chets) { chet in
                        Text(chet.name).tag(chet.id)
                    }
                }

                TextField(
                    WorkspaceToolsStrings.t("members.fieldTitlePlaceholder", language: language),
                    text: $chetTitle
                )

                Toggle(
                    WorkspaceToolsStrings.t("members.fieldMemoryShared", language: language),
                    isOn: $memoryWhenShared
                )
            }
        }
    }

    // MARK: Helpers

    private func fetchModelsForSelectedRuntime(refresh: Bool) async {
        guard currentRuntimeOption?.supportsDynamicModels == true || runtime == "claude" || runtime == "codex" || runtime == "antigravity" else {
            availableModels = []
            return
        }
        isLoadingModels = true
        defer { isLoadingModels = false }
        let fetched = await loadModels(runtime, refresh)
        if !fetched.isEmpty {
            availableModels = fetched
        } else if runtime == "claude" {
            availableModels = WorkspaceRuntimeCommandCodec.claudePresetModels
        } else {
            availableModels = []
        }
    }

    private func rebuildCommandFromSelections() {
        let recommended = currentRuntimeOption?.recommendedCommand ?? ""
        if selectedModel.isEmpty && selectedEffort.isEmpty {
            // 未显式指定模型或强度时，保持已有基础命令或清空回归默认。
            if !customCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                customCommand = WorkspaceRuntimeCommandCodec.applying(
                    runtime: runtime,
                    baseCommand: customCommand,
                    recommendedCommand: recommended,
                    model: nil,
                    effort: nil
                )
            }
            return
        }
        customCommand = WorkspaceRuntimeCommandCodec.applying(
            runtime: runtime,
            baseCommand: customCommand,
            recommendedCommand: recommended,
            model: selectedModel.nonEmpty,
            effort: selectedEffort.nonEmpty
        )
    }

    private func effortLabel(_ value: String) -> String {
        switch value.lowercased() {
        case "low": return WorkspaceToolsStrings.t("runtime.effortLow", language: language)
        case "medium": return WorkspaceToolsStrings.t("runtime.effortMedium", language: language)
        case "high": return WorkspaceToolsStrings.t("runtime.effortHigh", language: language)
        case "xhigh": return WorkspaceToolsStrings.t("runtime.effortXHigh", language: language)
        case "max": return WorkspaceToolsStrings.t("runtime.effortMax", language: language)
        default: return value.capitalized
        }
    }

    private func submit() {
        validationError = nil
        if editingActor == nil && createTab == .chet {
            guard let onInviteChet else { return }
            let targetID = selectedChetID.isEmpty ? (chets.first?.id ?? "") : selectedChetID
            let resolvedTitle = chetTitle.nonEmpty ?? chets.first(where: { $0.id == targetID })?.name ?? "Chet"
            isSaving = true
            let input = NativeChetMemberInput(
                chetID: targetID,
                title: resolvedTitle,
                memoryWhenShared: memoryWhenShared
            )
            Task {
                let ok = await onInviteChet(input)
                isSaving = false
                if ok {
                    dismiss()
                } else {
                    validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
                }
            }
            return
        }

        if let editingActor {
            guard let onUpdateAgent else { return }
            let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
            let originalTitle = editingActor.title.trimmingCharacters(in: .whitespacesAndNewlines)
            let trimmedCommand = customCommand.trimmingCharacters(in: .whitespacesAndNewlines)
            let originalCommand = editingActor.command.trimmingCharacters(in: .whitespacesAndNewlines)
            let titleChanged = trimmedTitle != originalTitle
            let runtimeChanged = runtime != editingActor.runtime
            let modeChanged = runtimeMode != editingActor.runtimeMode
            let commandChanged = trimmedCommand != originalCommand
            guard titleChanged || runtimeChanged || modeChanged || commandChanged else {
                dismiss()
                return
            }
            // 后端热切模型契约要求 patch 仅包含 command；同时修改显示名或运行时走常规更新。
            let canApplyLive = applyLive && editingActor.running && commandChanged && !titleChanged && !runtimeChanged && !modeChanged
            isSaving = true
            let input = NativeActorUpdateInput(
                title: titleChanged ? trimmedTitle : nil,
                runtime: runtimeChanged ? runtime : nil,
                runtimeMode: modeChanged ? runtimeMode : nil,
                command: commandChanged ? trimmedCommand : nil,
                applyLive: canApplyLive
            )
            Task {
                let ok = await onUpdateAgent(input)
                isSaving = false
                if ok {
                    dismiss()
                } else {
                    validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
                }
            }
        } else {
            guard let cleanID = actorID.nonEmpty else {
                validationError = WorkspaceToolsStrings.t("members.idRequired", language: language)
                return
            }
            guard let onCreateAgent else { return }
            isSaving = true
            let input = NativeActorCreateInput(
                actorID: cleanID,
                title: title,
                role: role,
                runtime: runtime,
                runtimeMode: runtimeMode,
                command: customCommand
            )
            Task {
                let ok = await onCreateAgent(input)
                isSaving = false
                if ok {
                    dismiss()
                } else {
                    validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
                }
            }
        }
    }
}
