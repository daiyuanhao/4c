import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// Host 管理与安全设置页（纯正 Apple HIG 分组质感）：
/// - 每个 Host 只显示名称与状态，断线时给出原因与重试；地址、权限、密钥与操作在 `HostDetailView`；
/// - Face ID 锁开关、APNs wake-only 通知状态（被拒直达系统设置）、离线待同步队列与版本更新检查。
public struct HostsManagementView: View {
    @Bindable var store: CompanionStore
    @Bindable var biometric: BiometricAuthService
    @Bindable var pushManager: WakePushManager
    @Bindable var appearance: AppearanceCoordinator
    let updateChecker: AppUpdateChecker?
    let onOpenPairing: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    public init(
        store: CompanionStore,
        biometric: BiometricAuthService,
        pushManager: WakePushManager,
        appearance: AppearanceCoordinator = AppearanceCoordinator(),
        updateChecker: AppUpdateChecker? = nil,
        onOpenPairing: @escaping () -> Void
    ) {
        self.store = store
        self.biometric = biometric
        self.pushManager = pushManager
        self.appearance = appearance
        self.updateChecker = updateChecker
        self.onOpenPairing = onOpenPairing
    }

    public var body: some View {
        let _ = store.language
        NavigationStack {
            List {
                // 已配对 Hosts
                Section {
                    if store.hosts.isEmpty {
                        Button(L10n.t("hosts.pair_first"), action: onOpenPairing)
                    } else {
                        ForEach(store.hosts) { host in
                            NavigationLink(value: host.hostId) {
                                hostRow(host)
                            }
                        }
                    }
                } header: {
                    Text(L10n.t("hosts.section_paired"))
                }

                // 离线待同步操作队列
                if !store.pendingOfflineActions.isEmpty {
                    Section {
                        ForEach(store.pendingOfflineActions) { action in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(localizedActionName(action.payload.actionName))
                                        .font(.subheadline.weight(.medium))
                                    Text(action.lastError ?? L10n.t("hosts.waiting_connection"))
                                        .font(.caption)
                                        .foregroundStyle(
                                            action.status == .failed
                                                ? CompanionTheme.errorCrimson
                                                : CompanionTheme.inkSecondary
                                        )
                                }
                                Spacer()
                                Button(L10n.t("common.drop")) {
                                    Task {
                                        await store.discardOfflineAction(idempotencyKey: action.idempotencyKey)
                                    }
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(CompanionTheme.errorCrimson)
                            }
                        }

                        Button(L10n.t("hosts.retry_queued")) {
                            Task { await store.flushOfflineQueue() }
                        }
                    } header: {
                        Text(L10n.t("hosts.section_offline_queue"))
                    }
                }

                // 设备安全与原生能力
                Section {
                    Picker(selection: $store.language) {
                        ForEach(CompanionLanguage.allCases) { option in
                            Text(option.nativeDisplayName).tag(option)
                        }
                    } label: {
                        Label(L10n.t("language.title"), systemImage: "globe")
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Picker(selection: $appearance.mode) {
                            ForEach(CompanionAppearanceMode.allCases) { option in
                                Text(option.displayName).tag(option)
                            }
                        } label: {
                            Label(L10n.t("appearance.title"), systemImage: appearance.mode.systemImage)
                        }

                        if appearance.mode == .solarAuto {
                            Text(appearance.solarSummaryLine(language: store.language))
                                .font(.caption)
                                .foregroundStyle(CompanionTheme.inkSecondary)
                                .padding(.leading, 32)
                        }
                    }

                    Toggle(isOn: $biometric.isLockEnabled) {
                        Label(
                            L10n.f("hosts.biometric_lock", biometric.biometryDisplayName),
                            systemImage: biometric.biometrySystemImage
                        )
                    }

                    HStack {
                        Label(L10n.t("hosts.wake_notifications"), systemImage: "bell.badge")
                        Spacer()
                        switch pushManager.authorizationStatus {
                        case .authorized, .provisional, .ephemeral:
                            Text(pushManager.apnsHexToken == nil ? L10n.t("common.enabled") : L10n.t("hosts.apns_ready"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(CompanionTheme.settledEmerald)
                        case .denied:
                            #if os(iOS)
                            Button {
                                if let settingsURL = URL(string: UIApplication.openSettingsURLString) {
                                    openURL(settingsURL)
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(L10n.t("hosts.open_settings"))
                                    Image(systemName: "arrow.up.right")
                                        .font(.system(size: 10, weight: .semibold))
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(CompanionTheme.errorCrimson)
                            }
                            .buttonStyle(.borderless)
                            #else
                            Text(L10n.t("hosts.denied_in_settings"))
                                .font(.caption)
                                .foregroundStyle(CompanionTheme.errorCrimson)
                            #endif
                        default:
                            Button(L10n.t("common.enable")) {
                                Task { await pushManager.requestPermissionAndRegister() }
                            }
                            .font(.caption.weight(.semibold))
                        }
                    }

                    if !store.usesPerHostDeviceKeys {
                        HStack {
                            Label(L10n.t("hosts.device_key"), systemImage: "key")
                            Spacer()
                            Text(store.loadDevicePublicKeyFingerprint())
                                .font(.caption.monospaced())
                                .foregroundStyle(CompanionTheme.inkSecondary)
                        }
                    }
                } header: {
                    Text(L10n.t("hosts.section_security"))
                }

                // 应用版本与更新检查
                if let checker = updateChecker {
                    appUpdateSection(checker)
                }
            }
            .navigationTitle(L10n.t("hosts.title"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.done")) { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        dismiss()
                        onOpenPairing()
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel(L10n.t("hosts.pair_another_a11y"))
                }
            }
            .navigationDestination(for: String.self) { hostId in
                HostDetailView(hostId: hostId, store: store, onRePair: rePair)
            }
        }
    }

    private func rePair() {
        dismiss()
        onOpenPairing()
    }

    private func hostRow(_ host: HostRecord) -> some View {
        let state = store.connectionState(of: host)
        let status = HostStatusPresentation(host: host, state: state)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle()
                    .fill(status.dotColor)
                    .frame(width: 7, height: 7)
                Text(host.displayName)
                    .font(.body.weight(.medium))
                    .foregroundStyle(CompanionTheme.inkPrimary)
                    .lineLimit(1)
                if host.isDemo {
                    Text(L10n.t("common.preview"))
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(CompanionTheme.inkTertiary)
                }
                Spacer()
                Text(status.label)
                    .font(.subheadline)
                    .foregroundStyle(status.textColor)
            }

            if host.isRevoked || state == .revoked {
                Button(L10n.t("hosts.re_pair"), action: rePair)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(CompanionTheme.inkPrimary)
                    .buttonStyle(.borderless)
                    .padding(.leading, 15)
            } else if case .offline(let reason) = state {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(CompanionTheme.inkSecondary)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                    if !host.isDemo {
                        HostRetryButton(host: host, store: store)
                    }
                }
                .padding(.leading, 15)
            }
        }
        .padding(.vertical, 4)
    }

    private func localizedActionName(_ raw: String) -> String {
        switch raw {
        case "approve": return L10n.t("action.approve")
        case "deny": return L10n.t("action.deny")
        case "reply", "select_option": return L10n.t("action.reply")
        case "mark_read": return L10n.t("action.mark_read")
        default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func appUpdateSection(_ checker: AppUpdateChecker) -> some View {
        Section {
            HStack {
                Label(L10n.t("update.current_version"), systemImage: "info.circle")
                Spacer()
                Text("v\(checker.currentVersion.displayString)")
                    .font(.caption.monospaced())
                    .foregroundStyle(CompanionTheme.inkSecondary)
            }

            if let update = checker.availableUpdate {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(L10n.f("update.available_title", update.displayVersion))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(CompanionTheme.inkPrimary)
                        Spacer()
                        if let actionURL = checker.resolvedActionURL(for: update) {
                            Button(
                                actionURL.scheme == "itms-beta"
                                    ? L10n.t("update.open_testflight")
                                    : L10n.t("update.action_update")
                            ) {
                                CompanionHaptics.selection()
                                openURL(actionURL)
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(CompanionTheme.inkInverse)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Capsule().fill(CompanionTheme.accentCharcoal))
                            .buttonStyle(.borderless)
                        }
                    }

                    if let notes = update.releaseNotes, !notes.isEmpty {
                        Text(notes)
                            .font(.caption)
                            .foregroundStyle(CompanionTheme.inkSecondary)
                            .lineLimit(3)
                    }
                }
                .padding(.vertical, 2)
            }

            Button {
                CompanionHaptics.selection()
                Task { await checker.checkNow() }
            } label: {
                HStack {
                    Text(
                        checker.isChecking
                            ? L10n.t("update.checking")
                            : L10n.t("update.check_now")
                    )
                    .foregroundStyle(CompanionTheme.inkPrimary)
                    Spacer()
                    if checker.isChecking {
                        ProgressView().controlSize(.small)
                    } else {
                        updateStatusTrailingLabel(checker)
                    }
                }
            }
            .disabled(checker.isChecking)
        } header: {
            Text(L10n.t("update.section_title"))
        }
    }

    @ViewBuilder
    private func updateStatusTrailingLabel(_ checker: AppUpdateChecker) -> some View {
        switch checker.status {
        case .upToDate:
            Text(L10n.t("update.up_to_date"))
                .font(.caption)
                .foregroundStyle(CompanionTheme.settledEmerald)
        case .failed:
            Text(L10n.t("update.check_failed"))
                .font(.caption)
                .foregroundStyle(CompanionTheme.errorCrimson)
        default:
            EmptyView()
        }
    }
}
