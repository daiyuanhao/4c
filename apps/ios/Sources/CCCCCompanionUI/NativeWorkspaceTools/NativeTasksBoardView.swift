import CCCCCompanionCore
import Observation
import SwiftUI

// MARK: - Filter

public enum NativeTasksFilter: String, CaseIterable, Sendable, Identifiable {
    case all
    case active
    case planned
    case attention
    case done

    public var id: String { rawValue }

    public func label(language: CompanionLanguage = CompanionLanguagePreference.current()) -> String {
        switch self {
        case .all: return WorkspaceToolsStrings.t("tasks.filterAll", language: language)
        case .active: return WorkspaceToolsStrings.t("tasks.filterActive", language: language)
        case .planned: return WorkspaceToolsStrings.t("tasks.filterPlanned", language: language)
        case .attention: return WorkspaceToolsStrings.t("tasks.filterAttention", language: language)
        case .done: return WorkspaceToolsStrings.t("tasks.filterDone", language: language)
        }
    }
}

// MARK: - ViewModel

@MainActor
@Observable
public final class NativeTasksBoardViewModel {
    public let groupID: String
    private let service: any WorkspaceToolsService
    private let language: CompanionLanguage

    public private(set) var snapshot: NativeTasksSnapshot = NativeTasksSnapshot()
    public private(set) var assigneeOptions: [String] = []
    public private(set) var isLoading: Bool = false
    public private(set) var mutatingTaskIDs: Set<String> = []
    public var errorMessage: String?
    public var searchQuery: String = ""
    public var selectedFilter: NativeTasksFilter = .all
    public var isCompletedExpanded: Bool = false

    public init(
        groupID: String,
        service: any WorkspaceToolsService,
        knownAssignees: [String] = [],
        language: CompanionLanguage = .en
    ) {
        self.groupID = groupID
        self.service = service
        self.assigneeOptions = knownAssignees
        self.language = language
    }

    public var filteredActive: [NativeTaskItem] {
        applyLocalFilters(snapshot.active, allowed: selectedFilter == .all || selectedFilter == .active || selectedFilter == .attention)
    }

    public var filteredPlanned: [NativeTaskItem] {
        applyLocalFilters(snapshot.planned, allowed: selectedFilter == .all || selectedFilter == .planned || selectedFilter == .attention)
    }

    public var filteredDone: [NativeTaskItem] {
        applyLocalFilters(snapshot.done, allowed: selectedFilter == .all || selectedFilter == .done)
    }

    public var isEmptyAfterFiltering: Bool {
        filteredActive.isEmpty && filteredPlanned.isEmpty && filteredDone.isEmpty
    }

    public var totalCount: Int {
        snapshot.active.count + snapshot.planned.count + snapshot.done.count
    }

    public var attentionCount: Int {
        (snapshot.active + snapshot.planned).filter(\.needsAttention).count
    }

    public func load(force: Bool = false) async {
        if isLoading && !force { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            async let tasksCall = service.fetchTasks(groupID: groupID, query: nil, assignee: nil, attention: nil)
            async let actorsCall: [NativeGroupActor] = (try? await service.fetchActors(groupID: groupID)) ?? []
            let (loadedSnapshot, actors) = try await (tasksCall, actorsCall)
            snapshot = loadedSnapshot
            mergeAssignees(actors: actors, tasks: loadedSnapshot.allTasks)
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
        }
    }

    public func createTask(_ draft: NativeTaskDraft) async -> Bool {
        errorMessage = nil
        do {
            _ = try await service.createTask(groupID: groupID, draft: draft)
            CompanionHaptics.success()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    public func updateTask(_ task: NativeTaskItem, with draft: NativeTaskDraft) async -> Bool {
        mutatingTaskIDs.insert(task.id)
        errorMessage = nil
        defer { mutatingTaskIDs.remove(task.id) }
        do {
            try await service.updateTask(
                groupID: groupID,
                taskID: task.id,
                draft: draft,
                expectedRev: task.rev,
                originalStatus: task.status
            )
            CompanionHaptics.success()
            await load(force: true)
            return true
        } catch {
            let toolsError = WorkspaceToolsError.from(error, language: language)
            if toolsError.isConflict {
                errorMessage = WorkspaceToolsStrings.t("tasks.conflictError", language: language)
            } else if toolsError.status == 400 && toolsError.code == "invalid_args" {
                errorMessage = WorkspaceToolsStrings.t("tasks.archiveInsteadHint", language: language)
            } else {
                errorMessage = toolsError.localizedDescription
            }
            return false
        }
    }

    public func moveTask(_ task: NativeTaskItem, to status: NativeTaskStatus) async {
        guard task.status != status else { return }
        mutatingTaskIDs.insert(task.id)
        errorMessage = nil
        defer { mutatingTaskIDs.remove(task.id) }
        do {
            try await service.moveTask(groupID: groupID, taskID: task.id, status: status, expectedRev: task.rev)
            CompanionHaptics.lightImpact()
            await load(force: true)
        } catch {
            let toolsError = WorkspaceToolsError.from(error)
            errorMessage = toolsError.isConflict
                ? WorkspaceToolsStrings.t("tasks.conflictError", language: language)
                : toolsError.localizedDescription
        }
    }

    public func assignTask(_ task: NativeTaskItem, to assignee: String?) async {
        var draft = NativeTaskDraft(from: task)
        draft.assignee = assignee
        _ = await updateTask(task, with: draft)
    }

    public func deleteTask(_ task: NativeTaskItem) async -> Bool {
        mutatingTaskIDs.insert(task.id)
        errorMessage = nil
        defer { mutatingTaskIDs.remove(task.id) }
        do {
            try await service.deleteTask(groupID: groupID, taskID: task.id, expectedRev: task.rev)
            CompanionHaptics.lightImpact()
            await load(force: true)
            return true
        } catch {
            let toolsError = WorkspaceToolsError.from(error)
            errorMessage = toolsError.isConflict
                ? WorkspaceToolsStrings.t("tasks.conflictError", language: language)
                : toolsError.localizedDescription
            return false
        }
    }

    private func applyLocalFilters(_ items: [NativeTaskItem], allowed: Bool) -> [NativeTaskItem] {
        guard allowed else { return [] }
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return items
            .filter { item in
                if selectedFilter == .attention && !item.needsAttention {
                    return false
                }
                guard !query.isEmpty else { return true }
                return item.id.lowercased().contains(query)
                    || item.title.lowercased().contains(query)
                    || item.notes.lowercased().contains(query)
                    || item.outcome.lowercased().contains(query)
                    || (item.assignee?.lowercased().contains(query) ?? false)
            }
            .sorted { lhs, rhs in
                if lhs.priority.sortRank != rhs.priority.sortRank {
                    return lhs.priority.sortRank < rhs.priority.sortRank
                }
                return lhs.id < rhs.id
            }
    }

    private func mergeAssignees(actors: [NativeGroupActor], tasks: [NativeTaskItem]) {
        var ordered: [String] = []
        var seen: Set<String> = []
        func appendIfNew(_ candidate: String?) {
            guard let clean = candidate?.nonEmpty, !seen.contains(clean) else { return }
            seen.insert(clean)
            ordered.append(clean)
        }
        appendIfNew("user")
        for actor in actors {
            appendIfNew(actor.id)
        }
        for task in tasks {
            appendIfNew(task.assignee)
        }
        for existing in assigneeOptions {
            appendIfNew(existing)
        }
        assigneeOptions = ordered
    }
}

// MARK: - View

/// 全原生任务板视图：按状态分组（进行中 / 待办 / 已完成可折叠）、优先级与负责人管理、快捷流转与关联消息跳转。
public struct NativeTasksBoardView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    @State private var viewModel: NativeTasksBoardViewModel
    @State private var editorMode: EditorMode?

    private let groupTitle: String?
    private let language: CompanionLanguage
    private let onJumpToMessage: ((String) -> Void)?
    private let onClose: (() -> Void)?

    private enum EditorMode: Identifiable {
        case create
        case edit(NativeTaskItem)

        var id: String {
            switch self {
            case .create: return "__create__"
            case .edit(let task): return task.id
            }
        }
    }

    public init(
        groupID: String,
        groupTitle: String? = nil,
        service: any WorkspaceToolsService,
        knownAssignees: [String] = [],
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        onJumpToMessage: ((String) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.groupTitle = groupTitle
        self.language = language
        self.onJumpToMessage = onJumpToMessage
        self.onClose = onClose
        self._viewModel = State(
            initialValue: NativeTasksBoardViewModel(
                groupID: groupID,
                service: service,
                knownAssignees: knownAssignees,
                language: language
            )
        )
    }

    private var searchPlacement: SearchFieldPlacement {
        #if os(iOS)
        .navigationBarDrawer(displayMode: .always)
        #else
        .automatic
        #endif
    }

    public var body: some View {
        let _ = locale
        NavigationStack {
            VStack(spacing: 0) {
                filterStrip
                    .padding(.top, CompanionTheme.Spacing.xs)
                    .padding(.bottom, CompanionTheme.Spacing.sm)

                Divider().overlay(CompanionTheme.hairline)

                contentBody
            }
            .background(CompanionTheme.canvas.ignoresSafeArea())
            .navigationTitle(groupTitle.map { "\($0) · \(WorkspaceToolsStrings.t("tasks.title", language: language))" } ?? WorkspaceToolsStrings.t("tasks.title", language: language))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .searchable(
                text: $viewModel.searchQuery,
                placement: searchPlacement,
                prompt: WorkspaceToolsStrings.t("tasks.searchPlaceholder", language: language)
            )
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WorkspaceToolsStrings.t("common.close", language: language)) {
                        if let onClose {
                            onClose()
                        } else {
                            dismiss()
                        }
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        CompanionHaptics.lightImpact()
                        editorMode = .create
                    } label: {
                        Label(WorkspaceToolsStrings.t("tasks.newTask", language: language), systemImage: "plus")
                            .fontWeight(.semibold)
                    }
                }
            }
            .task {
                await viewModel.load()
            }
            .sheet(item: $editorMode) { mode in
                switch mode {
                case .create:
                    NativeTaskEditorSheet(
                        task: nil,
                        assigneeOptions: viewModel.assigneeOptions,
                        language: language,
                        onSave: { draft in
                            await viewModel.createTask(draft)
                        },
                        onDelete: nil,
                        onJumpToMessage: nil,
                        errorProvider: { viewModel.errorMessage }
                    )
                case .edit(let task):
                    NativeTaskEditorSheet(
                        task: task,
                        assigneeOptions: viewModel.assigneeOptions,
                        language: language,
                        onSave: { draft in
                            await viewModel.updateTask(task, with: draft)
                        },
                        onDelete: {
                            await viewModel.deleteTask(task)
                        },
                        onJumpToMessage: task.linkedMessageID.flatMap { eventID in
                            onJumpToMessage.map { callback in
                                {
                                    editorMode = nil
                                    callback(eventID)
                                }
                            }
                        },
                        errorProvider: { viewModel.errorMessage }
                    )
                }
            }
        }
    }

    // MARK: Subviews

    private var filterStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: CompanionTheme.Spacing.xs) {
                ForEach(NativeTasksFilter.allCases) { filter in
                    let selected = viewModel.selectedFilter == filter
                    let count = badgeCount(for: filter)
                    Button {
                        withAnimation(CompanionMotion.snappy) {
                            viewModel.selectedFilter = filter
                            if filter == .done {
                                viewModel.isCompletedExpanded = true
                            }
                        }
                        CompanionHaptics.selection()
                    } label: {
                        HStack(spacing: 5) {
                            Text(filter.label(language: language))
                                .font(.footnote.weight(selected ? .semibold : .medium))
                            if count > 0 {
                                Text("\(count)")
                                    .font(.caption2.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(selected ? CompanionTheme.inkInverse.opacity(0.85) : CompanionTheme.inkTertiary)
                            }
                        }
                        .foregroundStyle(selected ? CompanionTheme.inkInverse : CompanionTheme.inkSecondary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(
                            Capsule().fill(selected ? CompanionTheme.accentCharcoal : CompanionTheme.groupedSurface)
                        )
                        .overlay(
                            Capsule().strokeBorder(selected ? Color.clear : CompanionTheme.hairline, lineWidth: 0.75)
                        )
                    }
                    .buttonStyle(TactileButtonStyle())
                }
            }
            .padding(.horizontal, CompanionTheme.Spacing.md)
        }
    }

    @ViewBuilder
    private var contentBody: some View {
        if viewModel.isLoading && viewModel.totalCount == 0 {
            VStack(spacing: CompanionTheme.Spacing.sm) {
                ProgressView()
                Text(WorkspaceToolsStrings.t("common.loading", language: language))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if viewModel.isEmptyAfterFiltering {
            ScrollView {
                VStack(spacing: CompanionTheme.Spacing.md) {
                    if let error = viewModel.errorMessage {
                        errorBanner(error)
                    }
                    CompanionEmptyStateView(
                        icon: "checklist",
                        title: viewModel.totalCount == 0
                            ? WorkspaceToolsStrings.t("tasks.emptyTitle", language: language)
                            : WorkspaceToolsStrings.t("tasks.emptyFiltered", language: language),
                        actionTitle: viewModel.totalCount == 0
                            ? WorkspaceToolsStrings.t("tasks.newTask", language: language)
                            : nil,
                        action: viewModel.totalCount == 0 ? { editorMode = .create } : nil
                    )
                }
                .padding(CompanionTheme.Spacing.md)
                .companionReadableWidth()
            }
            .refreshable {
                await viewModel.load(force: true)
            }
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CompanionTheme.Spacing.lg) {
                    if let error = viewModel.errorMessage {
                        errorBanner(error)
                    }

                    if !viewModel.filteredActive.isEmpty {
                        taskSection(
                            title: WorkspaceToolsStrings.t("tasks.sectionActive", language: language),
                            accent: CompanionTheme.settledEmerald,
                            tasks: viewModel.filteredActive
                        )
                    }

                    if !viewModel.filteredPlanned.isEmpty {
                        taskSection(
                            title: WorkspaceToolsStrings.t("tasks.sectionPlanned", language: language),
                            accent: CompanionTheme.inkSecondary,
                            tasks: viewModel.filteredPlanned
                        )
                    }

                    if !viewModel.filteredDone.isEmpty {
                        completedSection(tasks: viewModel.filteredDone)
                    }
                }
                .padding(.horizontal, CompanionTheme.Spacing.md)
                .padding(.vertical, CompanionTheme.Spacing.md)
                .companionReadableWidth()
            }
            .refreshable {
                await viewModel.load(force: true)
            }
        }
    }

    private func taskSection(title: String, accent: Color, tasks: [NativeTaskItem]) -> some View {
        VStack(alignment: .leading, spacing: CompanionTheme.Spacing.xs) {
            HStack(spacing: 6) {
                Circle()
                    .fill(accent)
                    .frame(width: 6, height: 6)
                Text(title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(CompanionTheme.inkSecondary)
                Text("\(tasks.count)")
                    .font(.caption.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(CompanionTheme.inkTertiary)
                Spacer()
            }
            .padding(.horizontal, 4)

            VStack(spacing: 0) {
                ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                    taskRow(task)
                    if index < tasks.count - 1 {
                        Divider()
                            .overlay(CompanionTheme.hairline)
                            .padding(.leading, CompanionTheme.Spacing.md)
                    }
                }
            }
            .background(
                RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                    .fill(CompanionTheme.groupedSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                    .strokeBorder(CompanionTheme.hairline, lineWidth: 0.75)
            )
        }
    }

    private func completedSection(tasks: [NativeTaskItem]) -> some View {
        let expanded = viewModel.isCompletedExpanded || viewModel.selectedFilter == .done
        return VStack(alignment: .leading, spacing: CompanionTheme.Spacing.xs) {
            Button {
                withAnimation(CompanionMotion.smooth) {
                    viewModel.isCompletedExpanded.toggle()
                }
                CompanionHaptics.selection()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(CompanionTheme.inkTertiary)
                        .frame(width: 12)
                    Text(WorkspaceToolsStrings.t("tasks.sectionDone", language: language))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(CompanionTheme.inkSecondary)
                    Text("\(tasks.count)")
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(CompanionTheme.inkTertiary)
                    Spacer()
                    Text(
                        WorkspaceToolsStrings.t(
                            expanded ? "tasks.hideCompleted" : "tasks.showCompleted",
                            language: language
                        )
                    )
                    .font(.caption)
                    .foregroundStyle(CompanionTheme.inkTertiary)
                }
                .padding(.horizontal, 4)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if expanded {
                VStack(spacing: 0) {
                    ForEach(Array(tasks.enumerated()), id: \.element.id) { index, task in
                        taskRow(task)
                        if index < tasks.count - 1 {
                            Divider()
                                .overlay(CompanionTheme.hairline)
                                .padding(.leading, CompanionTheme.Spacing.md)
                        }
                    }
                }
                .background(
                    RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                        .fill(CompanionTheme.groupedSurface)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: CompanionTheme.Radius.card, style: .continuous)
                        .strokeBorder(CompanionTheme.hairline, lineWidth: 0.75)
                )
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    private func taskRow(_ task: NativeTaskItem) -> some View {
        let isBusy = viewModel.mutatingTaskIDs.contains(task.id)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                Button {
                    let target: NativeTaskStatus = task.status == .done ? .active : .done
                    Task { await viewModel.moveTask(task, to: target) }
                } label: {
                    Image(systemName: statusIcon(for: task.status))
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(statusColor(for: task.status))
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)

                Button {
                    editorMode = .edit(task)
                } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(task.id)
                                .font(.caption2.weight(.semibold))
                                .monospaced()
                                .foregroundStyle(CompanionTheme.inkTertiary)
                            if let badge = task.priority.shortBadge {
                                priorityBadge(badge, priority: task.priority)
                            }
                            Spacer(minLength: 4)
                            if isBusy {
                                ProgressView()
                                    .controlSize(.mini)
                            }
                        }

                        Text(task.title)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(task.status == .done ? CompanionTheme.inkSecondary : CompanionTheme.inkPrimary)
                            .strikethrough(task.status == .done, color: CompanionTheme.inkTertiary)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        metaRow(for: task)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                rowActionMenu(for: task)
            }
        }
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private func metaRow(for task: NativeTaskItem) -> some View {
        let hasMeta = task.assignee != nil
            || !task.checklist.isEmpty
            || task.waitingOn != .none
            || task.isBlocked
            || task.linkedMessageID != nil

        if hasMeta {
            HStack(spacing: 8) {
                if let assignee = task.assignee?.nonEmpty {
                    HStack(spacing: 4) {
                        Image(systemName: assignee == "user" ? "person.fill" : "cpu")
                            .font(.caption2)
                        Text(assignee)
                            .font(.caption.weight(.medium))
                    }
                    .foregroundStyle(CompanionTheme.inkSecondary)
                }

                if !task.checklist.isEmpty {
                    HStack(spacing: 3) {
                        Image(systemName: "checklist")
                            .font(.caption2)
                        Text("\(task.completedChecklistCount)/\(task.checklist.count)")
                            .font(.caption)
                            .monospacedDigit()
                    }
                    .foregroundStyle(CompanionTheme.inkTertiary)
                }

                if task.waitingOn == .user {
                    semanticTag(
                        WorkspaceToolsStrings.t("tasks.waitingUser", language: language),
                        tint: CompanionTheme.approvalAmber
                    )
                } else if task.isBlocked {
                    semanticTag(
                        WorkspaceToolsStrings.t("tasks.blockedBadge", language: language),
                        tint: CompanionTheme.errorCrimson
                    )
                }

                Spacer(minLength: 0)

                if let eventID = task.linkedMessageID, let onJumpToMessage {
                    Button {
                        CompanionHaptics.lightImpact()
                        onJumpToMessage(eventID)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "arrow.up.right.square")
                                .font(.caption2)
                            Text(WorkspaceToolsStrings.t("tasks.jumpToMessage", language: language))
                                .font(.caption2.weight(.medium))
                        }
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(CompanionTheme.subtleFill))
                    }
                    .buttonStyle(TactileButtonStyle())
                }
            }
        }
    }

    private func rowActionMenu(for task: NativeTaskItem) -> some View {
        Menu {
            Button {
                editorMode = .edit(task)
            } label: {
                Label(WorkspaceToolsStrings.t("common.edit", language: language), systemImage: "pencil")
            }

            Menu {
                ForEach([NativeTaskStatus.active, .planned, .done], id: \.self) { target in
                    Button {
                        Task { await viewModel.moveTask(task, to: target) }
                    } label: {
                        if task.status == target {
                            Label(target.label(language: language), systemImage: "checkmark")
                        } else {
                            Text(target.label(language: language))
                        }
                    }
                }
            } label: {
                Label(WorkspaceToolsStrings.t("tasks.moveTo", language: language), systemImage: "arrow.right.circle")
            }

            Menu {
                Button {
                    Task { await viewModel.assignTask(task, to: nil) }
                } label: {
                    if task.assignee == nil {
                        Label(WorkspaceToolsStrings.t("tasks.unassigned", language: language), systemImage: "checkmark")
                    } else {
                        Text(WorkspaceToolsStrings.t("tasks.unassigned", language: language))
                    }
                }
                ForEach(viewModel.assigneeOptions, id: \.self) { candidate in
                    Button {
                        Task { await viewModel.assignTask(task, to: candidate) }
                    } label: {
                        if task.assignee == candidate {
                            Label(candidate, systemImage: "checkmark")
                        } else {
                            Text(candidate)
                        }
                    }
                }
            } label: {
                Label(WorkspaceToolsStrings.t("tasks.assignTo", language: language), systemImage: "person.badge.plus")
            }

            if let eventID = task.linkedMessageID, let onJumpToMessage {
                Divider()
                Button {
                    onJumpToMessage(eventID)
                } label: {
                    Label(WorkspaceToolsStrings.t("tasks.jumpToMessage", language: language), systemImage: "bubble.left.and.bubble.right")
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(CompanionTheme.inkTertiary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func priorityBadge(_ text: String, priority: NativeTaskPriority) -> some View {
        let tint: Color = switch priority {
        case .p0: CompanionTheme.errorCrimson
        case .p1: CompanionTheme.approvalAmber
        case .p2: CompanionTheme.inkSecondary
        case .p3, .none: CompanionTheme.inkTertiary
        }
        return Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Capsule().fill(tint.opacity(0.12)))
    }

    private func semanticTag(_ text: String, tint: Color) -> some View {
        HStack(spacing: 4) {
            Circle().fill(tint).frame(width: 5, height: 5)
            Text(text)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(tint)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(Capsule().fill(tint.opacity(0.12)))
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(CompanionTheme.errorCrimson)
            Text(message)
                .font(.footnote)
                .foregroundStyle(CompanionTheme.inkPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(WorkspaceToolsStrings.t("common.retry", language: language)) {
                Task { await viewModel.load(force: true) }
            }
            .font(.footnote.weight(.semibold))
        }
        .padding(CompanionTheme.Spacing.sm)
        .background(
            RoundedRectangle(cornerRadius: CompanionTheme.Radius.control, style: .continuous)
                .fill(CompanionTheme.errorCrimson.opacity(0.08))
        )
    }

    private func statusIcon(for status: NativeTaskStatus) -> String {
        switch status {
        case .active: return "circle.inset.filled"
        case .planned: return "circle"
        case .done: return "checkmark.circle.fill"
        case .archived: return "archivebox.fill"
        }
    }

    private func statusColor(for status: NativeTaskStatus) -> Color {
        switch status {
        case .active: return CompanionTheme.settledEmerald
        case .planned: return CompanionTheme.inkTertiary
        case .done: return CompanionTheme.settledEmerald
        case .archived: return CompanionTheme.inkTertiary
        }
    }

    private func badgeCount(for filter: NativeTasksFilter) -> Int {
        switch filter {
        case .all: return viewModel.totalCount
        case .active: return viewModel.snapshot.active.count
        case .planned: return viewModel.snapshot.planned.count
        case .attention: return viewModel.attentionCount
        case .done: return viewModel.snapshot.done.count
        }
    }
}
