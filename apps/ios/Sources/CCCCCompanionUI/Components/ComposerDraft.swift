import CCCCCompanionCore
import SwiftUI

/// Message lists need the button state, not every revision of a composing IME string.
@MainActor @Observable
final class ComposerDraft {
    var value: String {
        didSet {
            let enabled = value.contains { !$0.isWhitespace }
            if enabled != canSend { canSend = enabled }
        }
    }
    private(set) var canSend: Bool
    var trimmed: String { value.trimmingCharacters(in: .whitespacesAndNewlines) }

    init(_ value: String = "") {
        self.value = value
        canSend = value.contains { !$0.isWhitespace }
    }
}

struct SavedDraftField: View {
    let title: String
    @Bindable var draft: ComposerDraft
    let store: CompanionStore
    let key: String

    var body: some View {
        TextField(title, text: $draft.value, axis: .vertical)
            .onChange(of: draft.value) { _, text in store.editDraft(text, for: key) }
            .onDisappear { store.flushDrafts() }
    }
}
