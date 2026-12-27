import CCCCCompanionCore
import SwiftUI

/// 轻量 Apple HIG 远端加密中转配置 Sheet（修改/清空 `relay_url` 与可选口令）。
struct RemoteRelayConfigSheet: View {
    let host: HostRecord
    @Bindable var store: CompanionStore
    @Environment(\.dismiss) private var dismiss

    @State private var relayURLText: String
    @State private var relayTokenText: String = ""
    @State private var isSaving: Bool = false
    @State private var errorMessage: String?

    init(host: HostRecord, store: CompanionStore) {
        self.host = host
        self.store = store
        self._relayURLText = State(initialValue: host.relayUrl ?? "")
    }

    var body: some View {
        let _ = store.language
        NavigationStack {
            Form {
                Section {
                    HStack {
                        Text(L10n.t("relay.host_label"))
                            .foregroundStyle(CompanionTheme.inkSecondary)
                        Spacer()
                        Text(host.displayName)
                            .foregroundStyle(CompanionTheme.inkPrimary)
                    }
                    HStack {
                        Text(L10n.t("relay.status_label"))
                            .foregroundStyle(CompanionTheme.inkSecondary)
                        Spacer()
                        Text(host.transportMode.displayLabel)
                            .foregroundStyle(
                                host.transportMode == .offline
                                    ? CompanionTheme.inkSecondary
                                    : CompanionTheme.settledEmerald
                            )
                    }
                    if let fingerprint = host.e2eeFingerprint, !fingerprint.isEmpty {
                        HStack {
                            Text(L10n.t("relay.e2ee_fingerprint"))
                                .foregroundStyle(CompanionTheme.inkSecondary)
                            Spacer()
                            Text(fingerprint)
                                .font(.caption.monospaced())
                                .foregroundStyle(CompanionTheme.inkPrimary)
                        }
                    }
                }

                Section {
                    TextField(L10n.t("relay.url_placeholder"), text: $relayURLText)
                        .font(.subheadline.monospaced())
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()

                    SecureField(L10n.t("relay.token_placeholder"), text: $relayTokenText)
                        .font(.subheadline.monospaced())
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                } header: {
                    Text(L10n.t("relay.title"))
                } footer: {
                    Text(L10n.t("relay.footer"))
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(CompanionTheme.errorCrimson)
                    }
                }

                if host.relayUrl != nil {
                    Section {
                        Button(L10n.t("relay.clear_action"), role: .destructive) {
                            saveRelay(url: nil, token: nil)
                        }
                        .disabled(isSaving)
                    }
                }
            }
            .navigationTitle(L10n.t("relay.title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? L10n.t("common.saving") : L10n.t("common.save")) {
                        let trimmedURL = relayURLText.trimmingCharacters(in: .whitespacesAndNewlines)
                        let trimmedToken = relayTokenText.trimmingCharacters(in: .whitespacesAndNewlines)
                        saveRelay(
                            url: trimmedURL.isEmpty ? nil : trimmedURL,
                            token: trimmedToken.isEmpty ? nil : trimmedToken
                        )
                    }
                    .disabled(isSaving)
                }
            }
        }
    }

    private func saveRelay(url: String?, token: String?) {
        if let url,
           let parsed = URL(string: url),
           let scheme = parsed.scheme?.lowercased(),
           !(scheme == "https" || scheme == "http" || scheme == "wss" || scheme == "ws")
        {
            errorMessage = L10n.t("relay.invalid_scheme")
            return
        } else if let url, URL(string: url) == nil {
            errorMessage = L10n.t("relay.invalid_url")
            return
        }

        isSaving = true
        errorMessage = nil
        Task {
            defer { isSaving = false }
            do {
                try await store.updateHostRelay(
                    host: host,
                    relayUrl: url,
                    relayAuthToken: token
                )
                CompanionHaptics.success()
                dismiss()
            } catch {
                errorMessage = error.localizedDescription
                CompanionHaptics.warning()
            }
        }
    }
}
