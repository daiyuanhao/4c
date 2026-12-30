import CCCCCompanionCore
import Observation
import SwiftUI

// MARK: - ViewModel

@MainActor
@Observable
public final class NativeGroupSettingsViewModel {
    public let groupID: String
    private let service: any WorkspaceToolsService

    public private(set) var detail: NativeGroupDetail?
    public var title: String = ""
    public var topic: String = ""
    public var state: NativeGroupLifecycleState = .active
    public var settings: NativeGroupSettings = NativeGroupSettings()
    public private(set) var isArchived: Bool = false

    public private(set) var isLoading: Bool = false
    public private(set) var isSaving: Bool = false
    public private(set) var isTogglingArchive: Bool = false
    public var errorMessage: String?
    public var savedNotice: String?

    public init(groupID: String, service: any WorkspaceToolsService) {
        self.groupID = groupID
        self.service = service
    }

    public func load(force: Bool = false) async {
        if isLoading && !force { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let loaded = try await service.fetchGroupDetail(groupID: groupID)
            detail = loaded
            title = loaded.title
            topic = loaded.topic
            state = loaded.state
            settings = loaded.settings
            isArchived = loaded.isArchived
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
        }
    }

    public func save(language: CompanionLanguage = CompanionLanguagePreference.current()) async -> Bool {
        guard title.nonEmpty != nil else {
            errorMessage = WorkspaceToolsStrings.t("groups.nameRequired", language: language)
            return false
        }
        isSaving = true
        errorMessage = nil
        savedNotice = nil
        defer { isSaving = false }

        do {
            if let existing = detail {
                if existing.title != title || existing.topic != topic {
                    try await service.updateGroupMeta(groupID: groupID, title: title, topic: topic)
                }
                if existing.settings != settings {
                    try await service.updateGroupSettings(groupID: groupID, settings: settings)
                }
                if existing.state != state {
                    try await service.setGroupState(groupID: groupID, state: state)
                }
            } else {
                try await service.updateGroupMeta(groupID: groupID, title: title, topic: topic)
                try await service.updateGroupSettings(groupID: groupID, settings: settings)
                try await service.setGroupState(groupID: groupID, state: state)
            }
            CompanionHaptics.success()
            savedNotice = WorkspaceToolsStrings.t("settings.savedBanner", language: language)
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    public func setArchived(_ archived: Bool) async -> Bool {
        isTogglingArchive = true
        errorMessage = nil
        defer { isTogglingArchive = false }
        do {
            try await service.setGroupArchived(groupID: groupID, archived: archived)
            isArchived = archived
            CompanionHaptics.lightImpact()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }
}

// MARK: - View

/// 原生工作组设置 Sheet：名称与主题、基础协作与提醒设置、状态与归档恢复、共享群成员与跨群连接信息。
public struct NativeGroupSettingsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    @State private var viewModel: NativeGroupSettingsViewModel
    @State private var showArchiveConfirm: Bool = false

    private let language: CompanionLanguage
    private let onGroupUpdated: (() -> Void)?
    private let onArchiveChanged: ((Bool) -> Void)?

    public init(
        groupID: String,
        service: any WorkspaceToolsService,
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        onGroupUpdated: (() -> Void)? = nil,
        onArchiveChanged: ((Bool) -> Void)? = nil
    ) {
        self.language = language
        self.onGroupUpdated = onGroupUpdated
        self.onArchiveChanged = onArchiveChanged
        self._viewModel = State(initialValue: NativeGroupSettingsViewModel(groupID: groupID, service: service))
    }

    public var body: some View {
        let _ = locale
        NavigationStack {
            Group {
                if viewModel.isLoading && viewModel.detail == nil {
                    VStack(spacing: CompanionTheme.Spacing.sm) {
                        ProgressView()
                        Text(WorkspaceToolsStrings.t("common.loading", language: language))
                            .font(.footnote)
                            .foregroundStyle(CompanionTheme.inkSecondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    settingsForm
                }
            }
            .navigationTitle(WorkspaceToolsStrings.t("settings.title", language: language))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WorkspaceToolsStrings.t("common.close", language: language)) {
                        dismiss()
                    }
                    .disabled(viewModel.isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task {
                            let ok = await viewModel.save(language: language)
                            if ok {
                                onGroupUpdated?()
                            }
                        }
                    } label: {
                        if viewModel.isSaving {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(WorkspaceToolsStrings.t("common.save", language: language))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(viewModel.isSaving || viewModel.isLoading)
                }
            }
            .task {
                await viewModel.load()
            }
            .confirmationDialog(
                WorkspaceToolsStrings.t("settings.archiveConfirmTitle", language: language),
                isPresented: $showArchiveConfirm,
                titleVisibility: .visible
            ) {
                Button(WorkspaceToolsStrings.t("settings.archiveGroup", language: language), role: .destructive) {
                    Task {
                        let ok = await viewModel.setArchived(true)
                        if ok {
                            onArchiveChanged?(true)
                            onGroupUpdated?()
                        }
                    }
                }
                Button(WorkspaceToolsStrings.t("common.cancel", language: language), role: .cancel) {}
            } message: {
                Text(WorkspaceToolsStrings.t("settings.archiveConfirmMessage", language: language))
            }
        }
    }

    private var settingsForm: some View {
        Form {
            if let error = viewModel.errorMessage {
                Section {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(CompanionTheme.errorCrimson)
                }
            } else if let notice = viewModel.savedNotice {
                Section {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(CompanionTheme.settledEmerald)
                        Text(notice)
                            .font(.footnote)
                            .foregroundStyle(CompanionTheme.inkSecondary)
                    }
                }
            }

            generalSection
            messagingSection
            lifecycleSection
            sharedGroupSection
            connectionsSection
        }
    }

    private var generalSection: some View {
        Section(WorkspaceToolsStrings.t("settings.sectionGeneral", language: language)) {
            TextField(
                WorkspaceToolsStrings.t("groups.fieldNamePlaceholder", language: language),
                text: $viewModel.title
            )

            TextField(
                WorkspaceToolsStrings.t("groups.fieldTopicPlaceholder", language: language),
                text: $viewModel.topic,
                axis: .vertical
            )
            .lineLimit(1...3)

            if let path = viewModel.detail?.workspacePath?.nonEmpty {
                LabeledContent(WorkspaceToolsStrings.t("groups.fieldPath", language: language)) {
                    Text(path)
                        .font(.caption.monospaced())
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .multilineTextAlignment(.trailing)
                        .textSelection(.enabled)
                }
            }
        }
    }

    private var messagingSection: some View {
        Section(WorkspaceToolsStrings.t("settings.sectionMessaging", language: language)) {
            Picker(
                WorkspaceToolsStrings.t("settings.defaultRecipient", language: language),
                selection: $viewModel.settings.defaultSendTo
            ) {
                Text(WorkspaceToolsStrings.t("settings.recipientForeman", language: language)).tag("foreman")
                Text(WorkspaceToolsStrings.t("settings.recipientAll", language: language)).tag("all")
            }

            Stepper(
                value: mailNoticeMinutesBinding,
                in: 1...240,
                step: 5
            ) {
                HStack {
                    Text(WorkspaceToolsStrings.t("settings.mailNoticeMinutes", language: language))
                    Spacer()
                    Text("\(mailNoticeMinutesBinding.wrappedValue)")
                        .monospacedDigit()
                        .foregroundStyle(CompanionTheme.inkSecondary)
                }
            }

            Stepper(
                value: $viewModel.settings.mailNoticeIdleAfterSeconds,
                in: 15...600,
                step: 15
            ) {
                HStack {
                    Text(WorkspaceToolsStrings.t("settings.idleNoticeSeconds", language: language))
                    Spacer()
                    Text("\(viewModel.settings.mailNoticeIdleAfterSeconds)")
                        .monospacedDigit()
                        .foregroundStyle(CompanionTheme.inkSecondary)
                }
            }

            Stepper(
                value: replyNoticeMinutesBinding,
                in: 1...240,
                step: 5
            ) {
                HStack {
                    Text(WorkspaceToolsStrings.t("settings.replyNoticeMinutes", language: language))
                    Spacer()
                    Text("\(replyNoticeMinutesBinding.wrappedValue)")
                        .monospacedDigit()
                        .foregroundStyle(CompanionTheme.inkSecondary)
                }
            }

            Picker(
                WorkspaceToolsStrings.t("settings.terminalVisibility", language: language),
                selection: $viewModel.settings.terminalTranscriptVisibility
            ) {
                Text(WorkspaceToolsStrings.t("settings.visibilityForeman", language: language)).tag("foreman")
                Text(WorkspaceToolsStrings.t("settings.visibilityAll", language: language)).tag("all")
                Text(WorkspaceToolsStrings.t("settings.visibilityNone", language: language)).tag("none")
            }
        }
    }

    private var lifecycleSection: some View {
        Section(WorkspaceToolsStrings.t("settings.sectionLifecycle", language: language)) {
            Picker(WorkspaceToolsStrings.t("settings.groupState", language: language), selection: $viewModel.state) {
                ForEach(NativeGroupLifecycleState.allCases) { option in
                    Text(option.label(language: language)).tag(option)
                }
            }

            if viewModel.isArchived {
                Button {
                    Task {
                        let ok = await viewModel.setArchived(false)
                        if ok {
                            onArchiveChanged?(false)
                            onGroupUpdated?()
                        }
                    }
                } label: {
                    HStack {
                        Label(
                            WorkspaceToolsStrings.t("settings.restoreGroup", language: language),
                            systemImage: "arrow.uturn.backward.circle"
                        )
                        Spacer()
                        if viewModel.isTogglingArchive {
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(viewModel.isTogglingArchive)
            } else {
                Button(role: .destructive) {
                    showArchiveConfirm = true
                } label: {
                    HStack {
                        Label(
                            WorkspaceToolsStrings.t("settings.archiveGroup", language: language),
                            systemImage: "archivebox"
                        )
                        Spacer()
                        if viewModel.isTogglingArchive {
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(viewModel.isTogglingArchive)
            }
        }
    }

    private var sharedGroupSection: some View {
        let shared = viewModel.detail?.sharedStatus ?? NativeSharedGroupStatus()
        return Section(WorkspaceToolsStrings.t("settings.sectionShared", language: language)) {
            if !shared.isShared {
                Text(WorkspaceToolsStrings.t("settings.notShared", language: language))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            } else {
                if let role = shared.role?.nonEmpty {
                    LabeledContent(WorkspaceToolsStrings.t("members.fieldRole", language: language)) {
                        Text(
                            role.lowercased() == "host"
                                ? WorkspaceToolsStrings.t("settings.sharedRoleHost", language: language)
                                : WorkspaceToolsStrings.t("settings.sharedRoleMember", language: language)
                        )
                        .foregroundStyle(CompanionTheme.inkSecondary)
                    }
                }

                ForEach(shared.members) { member in
                    HStack(spacing: 10) {
                        Circle()
                            .fill(member.online ? CompanionTheme.settledEmerald : CompanionTheme.inkTertiary)
                            .frame(width: 7, height: 7)

                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(member.handle)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(CompanionTheme.inkPrimary)
                                if member.role.lowercased() == "host" {
                                    Text(WorkspaceToolsStrings.t("settings.sharedRoleHost", language: language))
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(CompanionTheme.inkSecondary)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 1.5)
                                        .background(Capsule().fill(CompanionTheme.subtleFill))
                                }
                            }
                            if member.agentCount > 0 {
                                Text(
                                    WorkspaceToolsStrings.t(
                                        "settings.sharedAgentsCount",
                                        language: language,
                                        args: ["count": "\(member.agentCount)"]
                                    )
                                )
                                .font(.caption)
                                .foregroundStyle(CompanionTheme.inkTertiary)
                            }
                        }
                        Spacer()
                    }
                }
            }
        }
    }

    private var connectionsSection: some View {
        let connections = viewModel.detail?.connections ?? []
        return Section(WorkspaceToolsStrings.t("settings.sectionConnect", language: language)) {
            if connections.isEmpty {
                Text(WorkspaceToolsStrings.t("settings.connectNone", language: language))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            } else {
                ForEach(connections) { conn in
                    HStack(spacing: 10) {
                        Image(systemName: conn.kind == "direct" ? "link" : "desktopcomputer")
                            .font(.footnote)
                            .foregroundStyle(CompanionTheme.inkSecondary)
                            .frame(width: 18)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(conn.targetGroupName ?? conn.displayName)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(CompanionTheme.inkPrimary)
                            Text(
                                conn.targetGroupName != nil
                                    ? "\(conn.displayName) · \(WorkspaceToolsStrings.t("settings.connectDirect", language: language))"
                                    : WorkspaceToolsStrings.t("settings.connectInstance", language: language)
                            )
                            .font(.caption)
                            .foregroundStyle(CompanionTheme.inkTertiary)
                        }

                        Spacer()

                        Text(conn.status)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(CompanionTheme.inkSecondary)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(CompanionTheme.subtleFill))
                    }
                }
            }
        }
    }

    private var mailNoticeMinutesBinding: Binding<Int> {
        Binding(
            get: { max(1, viewModel.settings.mailNoticeAfterSeconds / 60) },
            set: { viewModel.settings.mailNoticeAfterSeconds = max(60, $0 * 60) }
        )
    }

    private var replyNoticeMinutesBinding: Binding<Int> {
        Binding(
            get: { max(1, viewModel.settings.replyNoticeAfterSeconds / 60) },
            set: { viewModel.settings.replyNoticeAfterSeconds = max(60, $0 * 60) }
        )
    }
}
