import CCCCCompanionCore
import SwiftUI

/// 原生任务新建与编辑 Sheet。
public struct NativeTaskEditorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    private let existingTask: NativeTaskItem?
    private let assigneeOptions: [String]
    private let language: CompanionLanguage
    private let onSave: @Sendable (NativeTaskDraft) async -> Bool
    private let onDelete: (@Sendable () async -> Bool)?
    private let onJumpToMessage: (() -> Void)?
    private let errorProvider: (@MainActor () -> String?)?

    @State private var draft: NativeTaskDraft
    @State private var newStepText: String = ""
    @State private var isSaving: Bool = false
    @State private var validationError: String?
    @State private var showDeleteConfirm: Bool = false

    public init(
        task: NativeTaskItem?,
        assigneeOptions: [String] = [],
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        onSave: @escaping @Sendable (NativeTaskDraft) async -> Bool,
        onDelete: (@Sendable () async -> Bool)? = nil,
        onJumpToMessage: (() -> Void)? = nil,
        errorProvider: (@MainActor () -> String?)? = nil
    ) {
        self.existingTask = task
        self.assigneeOptions = assigneeOptions
        self.language = language
        self.onSave = onSave
        self.onDelete = onDelete
        self.onJumpToMessage = onJumpToMessage
        self.errorProvider = errorProvider
        self._draft = State(initialValue: task.map(NativeTaskDraft.init(from:)) ?? NativeTaskDraft())
    }

    private var isEditing: Bool {
        existingTask != nil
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

                Section {
                    TextField(
                        WorkspaceToolsStrings.t("tasks.fieldTitlePlaceholder", language: language),
                        text: $draft.title,
                        axis: .vertical
                    )
                    .lineLimit(1...3)

                    Picker(WorkspaceToolsStrings.t("tasks.fieldStatus", language: language), selection: $draft.status) {
                        ForEach([NativeTaskStatus.active, .planned, .done], id: \.self) { status in
                            Text(status.label(language: language)).tag(status)
                        }
                    }

                    Picker(WorkspaceToolsStrings.t("tasks.fieldPriority", language: language), selection: $draft.priority) {
                        ForEach(NativeTaskPriority.allCases) { priority in
                            Text(priority.label(language: language)).tag(priority)
                        }
                    }

                    Picker(WorkspaceToolsStrings.t("tasks.fieldAssignee", language: language), selection: assigneeBinding) {
                        Text(WorkspaceToolsStrings.t("tasks.unassigned", language: language)).tag("")
                        ForEach(normalizedAssignees, id: \.self) { candidate in
                            Text(candidate == "user" ? WorkspaceToolsStrings.t("tasks.assigneeUser", language: language) : candidate)
                                .tag(candidate)
                        }
                    }

                    Picker(WorkspaceToolsStrings.t("tasks.fieldWaitingOn", language: language), selection: $draft.waitingOn) {
                        ForEach(NativeTaskWaitingOn.allCases) { option in
                            Text(option.label(language: language)).tag(option)
                        }
                    }
                }

                Section(WorkspaceToolsStrings.t("tasks.fieldChecklist", language: language)) {
                    ForEach($draft.checklist) { $item in
                        HStack(spacing: 10) {
                            Button {
                                item.toggleDone()
                                CompanionHaptics.selection()
                            } label: {
                                Image(systemName: item.isDone ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(item.isDone ? CompanionTheme.settledEmerald : CompanionTheme.inkTertiary)
                            }
                            .buttonStyle(.plain)

                            TextField(
                                WorkspaceToolsStrings.t("tasks.checklistPlaceholder", language: language),
                                text: $item.text
                            )
                            .strikethrough(item.isDone, color: CompanionTheme.inkTertiary)
                            .foregroundStyle(item.isDone ? CompanionTheme.inkSecondary : CompanionTheme.inkPrimary)

                            Button(role: .destructive) {
                                draft.checklist.removeAll { $0.id == item.id }
                            } label: {
                                Image(systemName: "minus.circle")
                                    .foregroundStyle(CompanionTheme.inkTertiary)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    HStack(spacing: 8) {
                        TextField(
                            WorkspaceToolsStrings.t("tasks.addChecklistItem", language: language),
                            text: $newStepText
                        )
                        .onSubmit(appendChecklistStep)

                        Button(action: appendChecklistStep) {
                            Image(systemName: "plus.circle.fill")
                                .foregroundStyle(newStepText.nonEmpty == nil ? CompanionTheme.inkTertiary : CompanionTheme.accentCharcoal)
                        }
                        .buttonStyle(.plain)
                        .disabled(newStepText.nonEmpty == nil)
                    }
                }

                Section(WorkspaceToolsStrings.t("tasks.fieldOutcome", language: language)) {
                    TextField(
                        WorkspaceToolsStrings.t("tasks.fieldOutcomePlaceholder", language: language),
                        text: $draft.outcome,
                        axis: .vertical
                    )
                    .lineLimit(2...5)
                }

                Section(WorkspaceToolsStrings.t("tasks.fieldNotes", language: language)) {
                    TextField(
                        WorkspaceToolsStrings.t("tasks.fieldNotesPlaceholder", language: language),
                        text: $draft.notes,
                        axis: .vertical
                    )
                    .lineLimit(3...8)
                }

                if let onJumpToMessage {
                    Section {
                        Button {
                            onJumpToMessage()
                        } label: {
                            Label(
                                WorkspaceToolsStrings.t("tasks.jumpToMessage", language: language),
                                systemImage: "arrow.up.right.square"
                            )
                        }
                    }
                }

                if isEditing, onDelete != nil {
                    Section {
                        Button(role: .destructive) {
                            showDeleteConfirm = true
                        } label: {
                            HStack {
                                Spacer()
                                Text(WorkspaceToolsStrings.t("common.delete", language: language))
                                Spacer()
                            }
                        }
                        .disabled(isSaving)
                    }
                }
            }
            .navigationTitle(
                existingTask.map { "\($0.id) · \(WorkspaceToolsStrings.t("tasks.editTask", language: language))" }
                ?? WorkspaceToolsStrings.t("tasks.newTask", language: language)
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
                                    isEditing ? "common.save" : "common.create",
                                    language: language
                                )
                            )
                            .fontWeight(.semibold)
                        }
                    }
                    .disabled(isSaving)
                }
            }
            .alert(
                WorkspaceToolsStrings.t("tasks.deleteConfirmTitle", language: language),
                isPresented: $showDeleteConfirm
            ) {
                Button(WorkspaceToolsStrings.t("common.delete", language: language), role: .destructive) {
                    guard let onDelete else { return }
                    isSaving = true
                    Task {
                        let deleted = await onDelete()
                        isSaving = false
                        if deleted {
                            dismiss()
                        } else {
                            validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
                        }
                    }
                }
                Button(WorkspaceToolsStrings.t("common.cancel", language: language), role: .cancel) {}
            } message: {
                Text(WorkspaceToolsStrings.t("tasks.deleteConfirmMessage", language: language))
            }
        }
    }

    private var normalizedAssignees: [String] {
        var result: [String] = []
        var seen: Set<String> = []
        for candidate in (["user"] + assigneeOptions + [draft.assignee ?? ""]) {
            guard let clean = candidate.nonEmpty, !seen.contains(clean) else { continue }
            seen.insert(clean)
            result.append(clean)
        }
        return result
    }

    private var assigneeBinding: Binding<String> {
        Binding(
            get: { draft.assignee ?? "" },
            set: { draft.assignee = $0.nonEmpty }
        )
    }

    private func appendChecklistStep() {
        guard let text = newStepText.nonEmpty else { return }
        draft.checklist.append(NativeTaskChecklistItem(text: text))
        newStepText = ""
        CompanionHaptics.selection()
    }

    private func submit() {
        guard draft.title.nonEmpty != nil else {
            validationError = WorkspaceToolsStrings.t("tasks.titleRequired", language: language)
            return
        }
        if let trailingStep = newStepText.nonEmpty {
            draft.checklist.append(NativeTaskChecklistItem(text: trailingStep))
            newStepText = ""
        }
        validationError = nil
        isSaving = true
        let snapshot = draft
        Task {
            let success = await onSave(snapshot)
            isSaving = false
            if success {
                dismiss()
            } else {
                validationError = errorProvider?() ?? WorkspaceToolsStrings.t("common.errorGeneric", language: language)
            }
        }
    }
}
