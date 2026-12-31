import CCCCCompanionCore
import Observation
import SwiftUI

// MARK: - ViewModel

@MainActor
@Observable
public final class NativeMembersViewModel {
    public let groupID: String
    private let service: any WorkspaceToolsService

    public private(set) var actors: [NativeGroupActor] = []
    private var stableOrder: [String: Int] = [:]
    public private(set) var runtimes: [NativeRuntimeOption] = []
    public private(set) var chets: [NativeChetOption] = []
    public private(set) var isLoading: Bool = false
    public private(set) var busyActorIDs: Set<String> = []
    public var errorMessage: String?

    public init(groupID: String, service: any WorkspaceToolsService) {
        self.groupID = groupID
        self.service = service
    }

    public var localActors: [NativeGroupActor] {
        actors.filter { !$0.isRemote }.sorted(by: actorSort)
    }

    public var remoteActors: [NativeGroupActor] {
        actors.filter(\.isRemote).sorted(by: actorSort)
    }

    public var hasStoppedLocalActors: Bool {
        localActors.contains { !$0.running }
    }

    public var hasRunningLocalActors: Bool {
        localActors.contains(where: \.running)
    }

    public func load(force: Bool = false) async {
        if isLoading && !force { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            async let actorsCall = service.fetchActors(groupID: groupID)
            async let runtimesCall: [NativeRuntimeOption] = (try? await service.fetchRuntimes()) ?? []
            async let chetsCall: [NativeChetOption] = (try? await service.fetchChets()) ?? []
            let (loadedActors, loadedRuntimes, loadedChets) = try await (actorsCall, runtimesCall, chetsCall)
            if stableOrder.isEmpty {
                for (index, actor) in loadedActors.sorted(by: initialActorSort).enumerated() {
                    stableOrder[actor.id] = index
                }
            }
            actors = loadedActors
            if !loadedRuntimes.isEmpty { runtimes = loadedRuntimes }
            chets = loadedChets
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
        }
    }

    public func loadModels(for runtime: String, refresh: Bool = false) async -> [NativeRuntimeModelOption] {
        do {
            return try await service.fetchRuntimeModels(runtime: runtime, refresh: refresh)
        } catch {
            if runtime == "claude" {
                return WorkspaceRuntimeCommandCodec.claudePresetModels
            }
            return []
        }
    }

    public func startActor(_ actor: NativeGroupActor) async {
        await performLifecycleAction(for: actor.id) {
            try await service.startActor(groupID: groupID, actorID: actor.id)
        }
    }

    public func stopActor(_ actor: NativeGroupActor) async {
        await performLifecycleAction(for: actor.id) {
            try await service.stopActor(groupID: groupID, actorID: actor.id)
        }
    }

    public func restartActor(_ actor: NativeGroupActor) async {
        await performLifecycleAction(for: actor.id) {
            try await service.restartActor(groupID: groupID, actorID: actor.id)
        }
    }

    public func startAllLocal() async {
        errorMessage = nil
        for actor in localActors where !actor.running {
            await startActor(actor)
        }
    }

    public func stopAllLocal() async {
        errorMessage = nil
        for actor in localActors where actor.running {
            await stopActor(actor)
        }
    }

    public func addActor(_ input: NativeActorCreateInput) async -> Bool {
        errorMessage = nil
        do {
            _ = try await service.addActor(groupID: groupID, input: input)
            CompanionHaptics.success()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    public func addChetMember(_ input: NativeChetMemberInput) async -> Bool {
        errorMessage = nil
        do {
            _ = try await service.addChetMember(groupID: groupID, input: input)
            CompanionHaptics.success()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    public func updateActor(_ actorID: String, input: NativeActorUpdateInput) async -> Bool {
        busyActorIDs.insert(actorID)
        errorMessage = nil
        defer { busyActorIDs.remove(actorID) }
        do {
            try await service.updateActor(groupID: groupID, actorID: actorID, input: input)
            CompanionHaptics.success()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    public func removeActor(_ actorID: String) async -> Bool {
        busyActorIDs.insert(actorID)
        errorMessage = nil
        defer { busyActorIDs.remove(actorID) }
        do {
            try await service.removeActor(groupID: groupID, actorID: actorID)
            CompanionHaptics.lightImpact()
            await load(force: true)
            return true
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return false
        }
    }

    private func performLifecycleAction(for actorID: String, operation: () async throws -> Void) async {
        busyActorIDs.insert(actorID)
        errorMessage = nil
        defer { busyActorIDs.remove(actorID) }
        do {
            try await operation()
            CompanionHaptics.lightImpact()
            await load(force: true)
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
        }
    }

    private func actorSort(_ lhs: NativeGroupActor, _ rhs: NativeGroupActor) -> Bool {
        if let leftRank = stableOrder[lhs.id], let rightRank = stableOrder[rhs.id], leftRank != rightRank {
            return leftRank < rightRank
        }
        if (stableOrder[lhs.id] != nil) != (stableOrder[rhs.id] != nil) {
            return stableOrder[lhs.id] != nil
        }
        return initialActorSort(lhs, rhs)
    }

    private func initialActorSort(_ lhs: NativeGroupActor, _ rhs: NativeGroupActor) -> Bool {
        if lhs.role != rhs.role {
            return lhs.role == .foreman
        }
        if lhs.running != rhs.running {
            return lhs.running
        }
        return lhs.id < rhs.id
    }
}

// MARK: - View

/// 全原生群成员抽屉：展示本机与共享群远端成员状态、注意原因、启停重启、添加普通 Agent 或拉 Chet 进群。
public struct NativeMembersDrawerView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    @State private var viewModel: NativeMembersViewModel
    @State private var editorMode: EditorMode?

    private let groupTitle: String?
    private let language: CompanionLanguage
    private let onSelectActor: ((NativeGroupActor) -> Void)?
    private let onClose: (() -> Void)?

    private enum EditorMode: Identifiable {
        case addAgent
        case addChet
        case edit(NativeGroupActor)

        var id: String {
            switch self {
            case .addAgent: return "__add_agent__"
            case .addChet: return "__add_chet__"
            case .edit(let actor): return actor.id
            }
        }
    }

    public init(
        groupID: String,
        groupTitle: String? = nil,
        service: any WorkspaceToolsService,
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        onSelectActor: ((NativeGroupActor) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.groupTitle = groupTitle
        self.language = language
        self.onSelectActor = onSelectActor
        self.onClose = onClose
        self._viewModel = State(initialValue: NativeMembersViewModel(groupID: groupID, service: service))
    }

    public var body: some View {
        let _ = locale
        NavigationStack {
            contentBody
                .background(CompanionTheme.canvas.ignoresSafeArea())
                .navigationTitle(
                    groupTitle.map { "\($0) · \(WorkspaceToolsStrings.t("members.title", language: language))" }
                    ?? WorkspaceToolsStrings.t("members.title", language: language)
                )
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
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
                        Menu {
                            Button {
                                CompanionHaptics.lightImpact()
                                editorMode = .addAgent
                            } label: {
                                Label(WorkspaceToolsStrings.t("members.modeAgent", language: language), systemImage: "cpu")
                            }

                            Button {
                                CompanionHaptics.lightImpact()
                                editorMode = .addChet
                            } label: {
                                Label(WorkspaceToolsStrings.t("members.modeChet", language: language), systemImage: "sparkles")
                            }

                            if !viewModel.localActors.isEmpty {
                                Divider()
                                if viewModel.hasStoppedLocalActors {
                                    Button {
                                        Task { await viewModel.startAllLocal() }
                                    } label: {
                                        Label(WorkspaceToolsStrings.t("members.actionStartAll", language: language), systemImage: "play.fill")
                                    }
                                }
                                if viewModel.hasRunningLocalActors {
                                    Button {
                                        Task { await viewModel.stopAllLocal() }
                                    } label: {
                                        Label(WorkspaceToolsStrings.t("members.actionStopAll", language: language), systemImage: "stop.fill")
                                    }
                                }
                            }
                        } label: {
                            Image(systemName: "plus")
                                .fontWeight(.semibold)
                        }
                    }
                }
                .task {
                    await viewModel.load()
                }
                .sheet(item: $editorMode) { mode in
                    switch mode {
                    case .addAgent:
                        NativeActorEditorSheet(
                            mode: .create(initialTab: .agent),
                            runtimes: viewModel.runtimes,
                            chets: viewModel.chets,
                            language: language,
                            loadModels: { runtime, refresh in
                                await viewModel.loadModels(for: runtime, refresh: refresh)
                            },
                            onCreateAgent: { input in
                                await viewModel.addActor(input)
                            },
                            onInviteChet: { input in
                                await viewModel.addChetMember(input)
                            },
                            onUpdateAgent: nil,
                            onRemoveAgent: nil,
                            errorProvider: { viewModel.errorMessage }
                        )
                    case .addChet:
                        NativeActorEditorSheet(
                            mode: .create(initialTab: .chet),
                            runtimes: viewModel.runtimes,
                            chets: viewModel.chets,
                            language: language,
                            loadModels: { runtime, refresh in
                                await viewModel.loadModels(for: runtime, refresh: refresh)
                            },
                            onCreateAgent: { input in
                                await viewModel.addActor(input)
                            },
                            onInviteChet: { input in
                                await viewModel.addChetMember(input)
                            },
                            onUpdateAgent: nil,
                            onRemoveAgent: nil,
                            errorProvider: { viewModel.errorMessage }
                        )
                    case .edit(let actor):
                        NativeActorEditorSheet(
                            mode: .edit(actor),
                            runtimes: viewModel.runtimes,
                            chets: viewModel.chets,
                            language: language,
                            loadModels: { runtime, refresh in
                                await viewModel.loadModels(for: runtime, refresh: refresh)
                            },
                            onCreateAgent: nil,
                            onInviteChet: nil,
                            onUpdateAgent: { input in
                                await viewModel.updateActor(actor.id, input: input)
                            },
                            onRemoveAgent: {
                                await viewModel.removeActor(actor.id)
                            },
                            errorProvider: { viewModel.errorMessage }
                        )
                    }
                }
        }
    }

    // MARK: Subviews

    @ViewBuilder
    private var contentBody: some View {
        if viewModel.isLoading && viewModel.actors.isEmpty {
            VStack(spacing: CompanionTheme.Spacing.sm) {
                ProgressView()
                Text(WorkspaceToolsStrings.t("common.loading", language: language))
                    .font(.footnote)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if viewModel.actors.isEmpty {
            ScrollView {
                VStack(spacing: CompanionTheme.Spacing.md) {
                    if let error = viewModel.errorMessage {
                        errorBanner(error)
                    }
                    CompanionEmptyStateView(
                        icon: "person.2",
                        title: WorkspaceToolsStrings.t("members.emptyTitle", language: language),
                        actionTitle: WorkspaceToolsStrings.t("members.addMember", language: language),
                        action: { editorMode = .addAgent }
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

                    if !viewModel.localActors.isEmpty {
                        actorSection(
                            title: WorkspaceToolsStrings.t("members.sectionLocal", language: language),
                            actors: viewModel.localActors
                        )
                    }

                    if !viewModel.remoteActors.isEmpty {
                        actorSection(
                            title: WorkspaceToolsStrings.t("members.sectionRemote", language: language),
                            actors: viewModel.remoteActors
                        )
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

    private func actorSection(title: String, actors: [NativeGroupActor]) -> some View {
        VStack(alignment: .leading, spacing: CompanionTheme.Spacing.xs) {
            HStack(spacing: 6) {
                Text(title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(CompanionTheme.inkSecondary)
                Text("\(actors.count)")
                    .font(.caption.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(CompanionTheme.inkTertiary)
                Spacer()
            }
            .padding(.horizontal, 4)

            VStack(spacing: 0) {
                ForEach(Array(actors.enumerated()), id: \.element.id) { index, actor in
                    actorRow(actor)
                    if index < actors.count - 1 {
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

    private func actorRow(_ actor: NativeGroupActor) -> some View {
        let isBusy = viewModel.busyActorIDs.contains(actor.id)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 12) {
                Button {
                    if let onSelectActor {
                        onSelectActor(actor)
                    } else if !actor.isRemote {
                        editorMode = .edit(actor)
                    }
                } label: {
                    HStack(alignment: .center, spacing: 12) {
                        statusIndicator(for: actor.presenceState)

                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(actor.displayName)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(CompanionTheme.inkPrimary)
                                    .lineLimit(1)

                                if actor.role == .foreman {
                                    pill(actor.role.label(language: language), tint: CompanionTheme.accentCharcoal)
                                }
                                if actor.isChet {
                                    pill(WorkspaceToolsStrings.t("members.badgeChet", language: language), tint: CompanionTheme.settledEmerald)
                                }
                                if actor.isRemote {
                                    pill(WorkspaceToolsStrings.t("members.badgeRemote", language: language), tint: CompanionTheme.inkSecondary)
                                }
                            }

                            HStack(spacing: 6) {
                                Text(actor.id)
                                    .font(.caption)
                                    .monospaced()
                                    .foregroundStyle(CompanionTheme.inkTertiary)

                                Text("·")
                                    .foregroundStyle(CompanionTheme.inkTertiary)

                                Text(actor.runtime)
                                    .font(.caption)
                                    .foregroundStyle(CompanionTheme.inkSecondary)

                                if let model = actor.effectiveModelSummary {
                                    Text("·")
                                        .foregroundStyle(CompanionTheme.inkTertiary)
                                    Text(model)
                                        .font(.caption)
                                        .foregroundStyle(CompanionTheme.inkTertiary)
                                        .lineLimit(1)
                                }
                            }

                            HStack(spacing: 8) {
                                Text(actor.presenceState.label(language: language))
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(presenceColor(for: actor.presenceState))

                                if let taskID = actor.currentTaskID {
                                    Text(WorkspaceToolsStrings.t("members.workingOnTask", language: language, args: ["taskID": taskID]))
                                        .font(.caption2)
                                        .foregroundStyle(CompanionTheme.inkTertiary)
                                }

                                if actor.unreadCount > 0 {
                                    Text(WorkspaceToolsStrings.t("members.unreadCount", language: language, args: ["count": "\(actor.unreadCount)"]))
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(CompanionTheme.approvalAmber)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if isBusy {
                    ProgressView()
                        .controlSize(.small)
                } else if !actor.isRemote {
                    localActorControls(for: actor)
                }
            }

            if let reason = actor.attentionReason?.nonEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(CompanionTheme.approvalAmber)
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .lineLimit(2)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: CompanionTheme.Radius.control, style: .continuous)
                        .fill(CompanionTheme.approvalAmber.opacity(0.08))
                )
            } else if actor.isRemote, let owner = actor.remoteOwner?.nonEmpty {
                Text(WorkspaceToolsStrings.t("members.remoteReadOnly", language: language, args: ["owner": owner]))
                    .font(.caption2)
                    .foregroundStyle(CompanionTheme.inkTertiary)
                    .padding(.leading, 22)
            }
        }
        .padding(.horizontal, CompanionTheme.Spacing.md)
        .padding(.vertical, 12)
    }

    private func localActorControls(for actor: NativeGroupActor) -> some View {
        HStack(spacing: 6) {
            Button {
                Task {
                    if actor.running {
                        await viewModel.stopActor(actor)
                    } else {
                        await viewModel.startActor(actor)
                    }
                }
            } label: {
                Image(systemName: actor.running ? "stop.fill" : "play.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(actor.running ? CompanionTheme.inkSecondary : CompanionTheme.settledEmerald)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(CompanionTheme.subtleFill))
            }
            .buttonStyle(TactileButtonStyle())
            .accessibilityLabel(
                WorkspaceToolsStrings.t(actor.running ? "members.actionStop" : "members.actionStart", language: language)
            )

            Menu {
                Button {
                    editorMode = .edit(actor)
                } label: {
                    Label(WorkspaceToolsStrings.t("common.edit", language: language), systemImage: "slider.horizontal.3")
                }

                if actor.running {
                    Button {
                        Task { await viewModel.restartActor(actor) }
                    } label: {
                        Label(WorkspaceToolsStrings.t("members.actionRestart", language: language), systemImage: "arrow.clockwise")
                    }
                    Button {
                        Task { await viewModel.stopActor(actor) }
                    } label: {
                        Label(WorkspaceToolsStrings.t("members.actionStop", language: language), systemImage: "stop.fill")
                    }
                } else {
                    Button {
                        Task { await viewModel.startActor(actor) }
                    } label: {
                        Label(WorkspaceToolsStrings.t("members.actionStart", language: language), systemImage: "play.fill")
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
    }

    private func statusIndicator(for state: NativeActorPresenceState) -> some View {
        let color = presenceColor(for: state)
        return ZStack {
            Circle()
                .fill(color.opacity(state == .working ? 0.22 : 0.12))
                .frame(width: 18, height: 18)
            Circle()
                .fill(color)
                .frame(width: 8, height: 8)
        }
    }

    private func presenceColor(for state: NativeActorPresenceState) -> Color {
        switch state {
        case .free: return CompanionTheme.settledEmerald
        case .working: return CompanionTheme.approvalAmber
        case .blocked: return CompanionTheme.errorCrimson
        case .stopped, .unknown: return CompanionTheme.inkTertiary
        }
    }

    private func pill(_ text: String, tint: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Capsule().fill(tint.opacity(0.10)))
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
}
