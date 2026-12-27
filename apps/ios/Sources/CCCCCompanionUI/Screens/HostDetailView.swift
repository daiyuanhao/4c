import CCCCCompanionCore
import SwiftUI

extension CompanionStore {
    func connectionState(of host: HostRecord) -> HostConnectionState {
        hostStates[host.hostId] ?? (host.isRevoked ? .revoked : .online)
    }
}

/// 主机状态在列表、详情与菜单里的统一文案和颜色。
struct HostStatusPresentation {
    let label: String
    let dotColor: Color
    let textColor: Color

    init(host: HostRecord, state: HostConnectionState) {
        switch state {
        case .revoked:
            label = L10n.t("connection.revoked")
            dotColor = CompanionTheme.errorCrimson
            textColor = CompanionTheme.errorCrimson
        case .offline:
            label = HostTransportMode.offline.displayLabel
            dotColor = CompanionTheme.approvalAmber
            textColor = CompanionTheme.inkSecondary
        case .syncing:
            label = L10n.t("connection.syncing")
            dotColor = CompanionTheme.approvalAmber
            textColor = CompanionTheme.inkSecondary
        case .online:
            label = host.transportMode.displayLabel
            dotColor = host.transportMode == .offline
                ? CompanionTheme.inkTertiary
                : CompanionTheme.settledEmerald
            textColor = CompanionTheme.inkSecondary
        }
    }
}

struct HostRetryButton: View {
    let host: HostRecord
    let store: CompanionStore

    var body: some View {
        let isRetrying = store.retryingHostIds.contains(host.hostId)
        Button {
            CompanionHaptics.selection()
            Task { await store.retryHost(host) }
        } label: {
            if isRetrying {
                ProgressView().controlSize(.mini)
            } else {
                Text(L10n.t("hosts.retry_connect"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(CompanionTheme.inkPrimary)
            }
        }
        .disabled(isRetrying)
        .buttonStyle(.borderless)
    }
}

/// 单台主机的详情：连接信息、权限、密钥，以及重命名、远端中转与断开。
struct HostDetailView: View {
    let hostId: String
    @Bindable var store: CompanionStore
    let onRePair: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var isEditingRelay = false
    @State private var isRenaming = false
    @State private var isConfirmingDisconnect = false
    @State private var renameDraft = ""

    private var host: HostRecord? {
        store.hosts.first { $0.hostId == hostId }
    }

    var body: some View {
        let _ = store.language
        Group {
            if let host {
                details(host)
            } else {
                Color.clear
            }
        }
        .onChange(of: host == nil) { _, isGone in
            if isGone { dismiss() }
        }
    }

    private func details(_ host: HostRecord) -> some View {
        let state = store.connectionState(of: host)
        let isRevoked = host.isRevoked || state == .revoked
        let address = addressDisplay(for: host)

        return List {
            Section {
                statusRow(host, state: state)

                if isRevoked {
                    Button(L10n.t("hosts.re_pair"), action: onRePair)
                }
            }

            Section {
                if !address.isEmpty {
                    infoRow(L10n.t("pairing.host_address"), address, monospaced: true)
                }
                if !host.scopes.isEmpty {
                    infoRow(
                        L10n.t("pairing.scopes"),
                        host.scopes.map(\.displayName).joined(separator: " · ")
                    )
                }
                if let fingerprint = host.e2eeFingerprint, !fingerprint.isEmpty {
                    infoRow(L10n.t("relay.e2ee_fingerprint"), fingerprint, monospaced: true)
                }
                if !host.isDemo && !host.deviceId.isEmpty {
                    infoRow(L10n.t("hosts.device_id"), host.deviceId, monospaced: true)
                }
            }

            if !host.isDemo && !isRevoked {
                Section {
                    Button(L10n.t("hosts.rename")) {
                        renameDraft = host.displayName
                        isRenaming = true
                    }
                    Button(L10n.t("hosts.remote_relay")) {
                        isEditingRelay = true
                    }
                }
                .foregroundStyle(CompanionTheme.inkPrimary)
            }

            Section {
                Button(L10n.t("hosts.disconnect"), role: .destructive) {
                    isConfirmingDisconnect = true
                }
                .foregroundStyle(CompanionTheme.errorCrimson)
                .confirmationDialog(
                    L10n.f("hosts.disconnect_confirm_title", host.displayName),
                    isPresented: $isConfirmingDisconnect,
                    titleVisibility: .visible
                ) {
                    Button(L10n.t("hosts.disconnect_confirm_action"), role: .destructive) {
                        dismiss()
                        Task { await store.revokeAndRemoveHost(host) }
                    }
                    Button(L10n.t("common.cancel"), role: .cancel) {}
                } message: {
                    Text(L10n.t("hosts.disconnect_confirm_message"))
                }
            }
        }
        .navigationTitle(host.displayName)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .sheet(isPresented: $isEditingRelay) {
            RemoteRelayConfigSheet(host: host, store: store)
                .environment(\.locale, store.resolvedLocale)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .alert(L10n.t("hosts.rename_title"), isPresented: $isRenaming) {
            TextField(L10n.t("hosts.rename_placeholder"), text: $renameDraft)
            Button(L10n.t("common.cancel"), role: .cancel) {}
            Button(L10n.t("common.save")) {
                let nextName = renameDraft
                Task { await store.renameHost(host, displayName: nextName) }
            }
        }
    }

    private func statusRow(_ host: HostRecord, state: HostConnectionState) -> some View {
        let status = HostStatusPresentation(host: host, state: state)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle()
                    .fill(status.dotColor)
                    .frame(width: 7, height: 7)
                Text(status.label)
                    .foregroundStyle(CompanionTheme.inkPrimary)
                Spacer()
                if case .offline = state, !host.isDemo {
                    HostRetryButton(host: host, store: store)
                }
            }
            if case .offline(let reason) = state, !reason.isEmpty {
                Text(reason)
                    .font(.caption)
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }
            if !host.isDemo, !state.isHealthy, let lastSynced = host.lastSyncedAt {
                Text(lastSyncedDisplay(lastSynced))
                    .font(.caption)
                    .foregroundStyle(CompanionTheme.inkTertiary)
            }
        }
        .padding(.vertical, 2)
    }

    private func infoRow(_ title: String, _ value: String, monospaced: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(CompanionTheme.inkSecondary)
            Text(value)
                .font(monospaced ? .subheadline.monospaced() : .subheadline)
                .foregroundStyle(CompanionTheme.inkPrimary)
                .textSelection(.enabled)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func addressDisplay(for host: HostRecord) -> String {
        let base = host.baseURL.absoluteString
        let isPlaceholderBase = base == "https://relay.invalid"
        if let relay = host.relayUrl, !relay.isEmpty {
            if isPlaceholderBase || relay == base {
                return relay
            }
            return L10n.f("hosts.relay_configured_suffix", base)
        }
        return isPlaceholderBase ? "" : base
    }

    private func lastSyncedDisplay(_ date: Date) -> String {
        if Date().timeIntervalSince(date) < 45 {
            return L10n.t("hosts.last_synced_now")
        }
        return L10n.f("hosts.last_synced", CompactRelativeTime.string(from: date))
    }
}
