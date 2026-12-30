import CCCCCompanionCore
import Observation
import SwiftUI

// MARK: - ViewModel

@MainActor
@Observable
public final class NativeCreateGroupViewModel {
    private let service: any WorkspaceToolsService

    public var title: String = ""
    public var topic: String = ""
    public var workspacePath: String = ""
    public var selectedTemplate: NativeGroupTemplate = .blank
    public private(set) var isSubmitting: Bool = false
    public var errorMessage: String?

    public init(service: any WorkspaceToolsService) {
        self.service = service
    }

    public func applyTemplate(_ template: NativeGroupTemplate, language: CompanionLanguage) {
        selectedTemplate = template
        let suggested = template.defaultTopic(language: language)
        if !suggested.isEmpty {
            topic = suggested
        } else if template == .blank {
            topic = ""
        }
    }

    public func submit(language: CompanionLanguage = CompanionLanguagePreference.current()) async -> String? {
        guard let cleanTitle = title.nonEmpty else {
            errorMessage = WorkspaceToolsStrings.t("groups.nameRequired", language: language)
            return nil
        }
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        do {
            let input = NativeGroupCreateInput(
                title: cleanTitle,
                topic: topic,
                workspacePath: workspacePath.nonEmpty
            )
            let createdID = try await service.createGroup(input: input)
            CompanionHaptics.success()
            return createdID
        } catch {
            errorMessage = WorkspaceToolsError.from(error).localizedDescription
            return nil
        }
    }
}

// MARK: - View

/// 原生新建工作组 Sheet：支持名称、工作目录、主题与轻量模板预设。
public struct NativeCreateGroupSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    @State private var viewModel: NativeCreateGroupViewModel

    private let language: CompanionLanguage
    private let onCreated: ((String) -> Void)?

    public init(
        service: any WorkspaceToolsService,
        language: CompanionLanguage = CompanionLanguagePreference.current(),
        onCreated: ((String) -> Void)? = nil
    ) {
        self.language = language
        self.onCreated = onCreated
        self._viewModel = State(initialValue: NativeCreateGroupViewModel(service: service))
    }

    public var body: some View {
        let _ = locale
        NavigationStack {
            Form {
                if let error = viewModel.errorMessage {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(CompanionTheme.errorCrimson)
                    }
                }

                Section(WorkspaceToolsStrings.t("groups.fieldTemplate", language: language)) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: CompanionTheme.Spacing.xs) {
                            ForEach(NativeGroupTemplate.allCases) { template in
                                let selected = viewModel.selectedTemplate == template
                                Button {
                                    withAnimation(CompanionMotion.snappy) {
                                        viewModel.applyTemplate(template, language: language)
                                    }
                                    CompanionHaptics.selection()
                                } label: {
                                    Text(template.label(language: language))
                                        .font(.footnote.weight(selected ? .semibold : .medium))
                                        .foregroundStyle(selected ? CompanionTheme.inkInverse : CompanionTheme.inkSecondary)
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 6)
                                        .background(
                                            Capsule().fill(selected ? CompanionTheme.accentCharcoal : CompanionTheme.subtleFill)
                                        )
                                }
                                .buttonStyle(TactileButtonStyle())
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                }

                Section {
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
                }

                Section(
                    header: Text(WorkspaceToolsStrings.t("groups.fieldPath", language: language)),
                    footer: Text(WorkspaceToolsStrings.t("common.optional", language: language))
                ) {
                    TextField(
                        WorkspaceToolsStrings.t("groups.fieldPathPlaceholder", language: language),
                        text: $viewModel.workspacePath
                    )
                    .font(.footnote.monospaced())
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    #endif
                }
            }
            .navigationTitle(WorkspaceToolsStrings.t("groups.createTitle", language: language))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WorkspaceToolsStrings.t("common.cancel", language: language)) {
                        dismiss()
                    }
                    .disabled(viewModel.isSubmitting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task {
                            if let createdID = await viewModel.submit(language: language) {
                                onCreated?(createdID)
                                dismiss()
                            }
                        }
                    } label: {
                        if viewModel.isSubmitting {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(WorkspaceToolsStrings.t("common.create", language: language))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(viewModel.isSubmitting || viewModel.title.nonEmpty == nil)
                }
            }
        }
    }
}
