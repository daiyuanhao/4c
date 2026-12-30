import CCCCCompanionCore
import SwiftUI

#if os(iOS)
import AVFoundation
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// 全原生主机权限与登录弹窗（无网页视图依赖）：
/// - 顶部展示当前主机身份、权限状态与脱敏凭证，支持一键刷新与安全退出；
/// - 下方提供「扫码登录（`/api/v1/web_access/exchange`）」与「粘贴令牌」两段切换。
public struct NativeHostLoginSheet: View {
    public let handlers: NativeHostAuthHandlers
    public let onSessionChanged: ((NativeHostAuthSession) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var cameraStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    #endif

    @State private var session: NativeHostAuthSession
    @State private var mode: AuthEntryMode
    @State private var tokenInput: String = ""
    @State private var revealToken: Bool = false
    @State private var isScannerRunning: Bool = true
    @State private var isSubmitting: Bool = false
    @State private var submission: Task<Void, Never>?
    @State private var stateRevision = UUID()
    @State private var isRefreshing: Bool = false
    @State private var isSigningOut: Bool = false
    @State private var confirmSignOut: Bool = false
    @State private var feedbackBanner: FeedbackBanner?
    @FocusState private var isInputFocused: Bool

    private enum AuthEntryMode: String, CaseIterable, Identifiable {
        case scan
        case paste

        var id: String { rawValue }
    }

    private struct FeedbackBanner: Equatable {
        let tone: NativeNoticeBanner.Tone
        let message: String
    }

    private var hasCameraHardware: Bool {
        #if os(iOS)
        AVCaptureDevice.default(for: .video) != nil
        #else
        false
        #endif
    }

    public init(
        session: NativeHostAuthSession,
        handlers: NativeHostAuthHandlers,
        onSessionChanged: ((NativeHostAuthSession) -> Void)? = nil
    ) {
        self._session = State(initialValue: session)
        self.handlers = handlers
        self.onSessionChanged = onSessionChanged
        #if os(iOS)
        let canScan = !session.role.isSignedIn && AVCaptureDevice.default(for: .video) != nil
        self._mode = State(initialValue: canScan ? .scan : .paste)
        #else
        self._mode = State(initialValue: .paste)
        #endif
    }

    public var body: some View {
        let _ = CompanionLanguagePreference.current()
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: NativeDesign.Spacing.lg) {
                    statusSection

                    if let feedbackBanner {
                        NativeNoticeBanner(
                            tone: feedbackBanner.tone,
                            message: feedbackBanner.message,
                            onDismiss: {
                                withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                                    self.feedbackBanner = nil
                                }
                            }
                        )
                        .transition(.opacity.combined(with: .move(edge: .top)))
                    }

                    authEntrySection
                }
                .nativeReadableColumn(maxWidth: NativeDesign.Layout.formColumnMaxWidth)
                .padding(.horizontal, NativeDesign.Spacing.md)
                .padding(.vertical, NativeDesign.Spacing.md)
            }
            .scrollDismissesKeyboard(.interactively)
            .task {
                let revision = stateRevision
                guard let refresh = handlers.onRefresh,
                    let updated = try? await refresh(),
                    !Task.isCancelled, revision == stateRevision else { return }
                session = updated
            }
            .onDisappear { submission?.cancel() }
            .nativeCanvasBackground()
            .navigationTitle(NativeAuthCopy.t(.sheetTitle))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(NativeAuthCopy.t(.done)) { dismiss() }
                        .font(.body.weight(.medium))
                }
                #if os(iOS)
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(NativeAuthCopy.t(.done)) { isInputFocused = false }
                }
                #endif
            }
            .confirmationDialog(
                NativeAuthCopy.t(.signOutConfirmTitle),
                isPresented: $confirmSignOut,
                titleVisibility: .visible
            ) {
                Button(NativeAuthCopy.t(.signOutAction), role: .destructive) {
                    Task { await performSignOut() }
                }
                Button(NativeAuthCopy.t(.cancel), role: .cancel) {}
            } message: {
                Text(NativeAuthCopy.t(.signOutConfirmMessage))
            }
            #if os(iOS)
            .onChange(of: scenePhase) { _, newPhase in
                if newPhase == .active {
                    cameraStatus = AVCaptureDevice.authorizationStatus(for: .video)
                    isScannerRunning = (mode == .scan && !isSubmitting)
                } else {
                    isScannerRunning = false
                }
            }
            #endif
            .onChange(of: mode) { _, newMode in
                isScannerRunning = (newMode == .scan && !isSubmitting)
                if newMode == .scan {
                    isInputFocused = false
                }
            }
        }
    }

    // MARK: - Current Host Status Card

    private var statusSection: some View {
        VStack(alignment: .leading, spacing: NativeDesign.Spacing.sm) {
            HStack(alignment: .top, spacing: NativeDesign.Spacing.sm) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(session.host.displayName)
                        .font(NativeDesign.Typography.sectionTitle)
                        .foregroundStyle(NativeDesign.Palette.inkPrimary)
                        .lineLimit(1)

                    Text(compactHostEndpoint)
                        .font(NativeDesign.Typography.meta)
                        .foregroundStyle(NativeDesign.Palette.inkTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: NativeDesign.Spacing.xs)

                NativeStatusPill(roleLabel(for: session.role), tone: roleTone(for: session.role))
            }

            if session.role.isSignedIn {
                Divider().overlay(NativeDesign.Palette.hairline)

                VStack(alignment: .leading, spacing: 6) {
                    if let userId = session.userId, !userId.isEmpty {
                        metadataRow(label: NativeAuthCopy.t(.accountLabel), value: userId)
                    }
                    if let masked = session.tokenIdMasked, !masked.isEmpty {
                        metadataRow(label: NativeAuthCopy.t(.credentialLabel), value: masked, monospaced: true)
                    }
                    Text(roleSummary(for: session.role))
                        .font(NativeDesign.Typography.meta)
                        .foregroundStyle(NativeDesign.Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text(
                    session.bootstrapRequired
                        ? NativeAuthCopy.t(.bootstrapHint)
                        : NativeAuthCopy.t(.signedOutSummary)
                )
                .font(NativeDesign.Typography.meta)
                .foregroundStyle(NativeDesign.Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if handlers.onRefresh != nil || (session.role.isSignedIn && handlers.onSignOut != nil) {
                HStack(spacing: NativeDesign.Spacing.xs) {
                    if handlers.onRefresh != nil {
                        Button {
                            Task { await performRefresh() }
                        } label: {
                            HStack(spacing: 5) {
                                if isRefreshing {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: "arrow.clockwise")
                                        .font(.caption.weight(.semibold))
                                }
                                Text(NativeAuthCopy.t(.refreshStatus))
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(NativeDesign.Palette.inkPrimary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(NativeDesign.Palette.elevatedSurface))
                            .overlay(Capsule().strokeBorder(NativeDesign.Palette.strongHairline, lineWidth: 1))
                        }
                        .buttonStyle(TactileButtonStyle())
                        .disabled(isRefreshing || isSubmitting || isSigningOut)
                    }

                    Spacer(minLength: 0)

                    if session.role.isSignedIn, handlers.onSignOut != nil {
                        Button {
                            confirmSignOut = true
                        } label: {
                            HStack(spacing: 5) {
                                if isSigningOut {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: "rectangle.portrait.and.arrow.right")
                                        .font(.caption.weight(.semibold))
                                }
                                Text(NativeAuthCopy.t(.signOutAction))
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(NativeDesign.Palette.danger)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(NativeDesign.Palette.dangerTint))
                        }
                        .buttonStyle(TactileButtonStyle())
                        .disabled(isRefreshing || isSubmitting || isSigningOut)
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(NativeDesign.Spacing.md)
        .nativeArchitecturalCard(cornerRadius: NativeDesign.Radius.card)
    }

    private func metadataRow(label: String, value: String, monospaced: Bool = false) -> some View {
        HStack(spacing: NativeDesign.Spacing.xs) {
            Text(label)
                .font(NativeDesign.Typography.meta)
                .foregroundStyle(NativeDesign.Palette.inkTertiary)
            Spacer(minLength: NativeDesign.Spacing.xs)
            Text(value)
                .font(monospaced ? .caption.monospaced() : NativeDesign.Typography.meta.weight(.medium))
                .foregroundStyle(NativeDesign.Palette.inkPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    // MARK: - Auth Entry Section (Scan QR / Paste Token)

    private var authEntrySection: some View {
        VStack(alignment: .leading, spacing: NativeDesign.Spacing.md) {
            VStack(alignment: .leading, spacing: 4) {
                Text(
                    session.role.isSignedIn
                        ? NativeAuthCopy.t(.switchAccessTitle)
                        : NativeAuthCopy.t(.signInTitle)
                )
                .font(NativeDesign.Typography.sectionTitle)
                .foregroundStyle(NativeDesign.Palette.inkPrimary)

                Text(NativeAuthCopy.t(.entrySubtitle))
                    .font(NativeDesign.Typography.meta)
                    .foregroundStyle(NativeDesign.Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if hasCameraHardware {
                modeSegmentedControl
            }

            if mode == .scan && hasCameraHardware {
                scannerCard
            } else {
                pasteCard
            }
        }
    }

    private var modeSegmentedControl: some View {
        HStack(spacing: 4) {
            ForEach(AuthEntryMode.allCases) { item in
                let selected = mode == item
                Button {
                    guard !selected else { return }
                    CompanionHaptics.selection()
                    withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                        mode = item
                        feedbackBanner = nil
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: item == .scan ? "qrcode.viewfinder" : "key.horizontal")
                            .font(.caption.weight(.semibold))
                        Text(item == .scan ? NativeAuthCopy.t(.modeScan) : NativeAuthCopy.t(.modePaste))
                            .font(.subheadline.weight(selected ? .semibold : .medium))
                    }
                    .foregroundStyle(selected ? NativeDesign.Palette.inkPrimary : NativeDesign.Palette.inkSecondary)
                    .frame(maxWidth: .infinity, minHeight: 36)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(selected ? NativeDesign.Palette.selectedSurface : Color.clear)
                            .shadow(
                                color: selected ? NativeDesign.Palette.shadowContact : .clear,
                                radius: 2,
                                x: 0,
                                y: 1
                            )
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(NativeDesign.Palette.tertiarySurface)
        )
    }

    // MARK: - QR Scanner Card

    @ViewBuilder
    private var scannerCard: some View {
        #if os(iOS)
        VStack(alignment: .leading, spacing: NativeDesign.Spacing.sm) {
            switch cameraStatus {
            case .authorized:
                ZStack {
                    NativeLoginQRScannerView(isRunning: $isScannerRunning) { scanned in
                        handleScannedQR(scanned)
                    }
                    .frame(height: 248)
                    .clipShape(RoundedRectangle(cornerRadius: NativeDesign.Radius.card, style: .continuous))
                    .overlay(scannerReticle)
                    .overlay(
                        RoundedRectangle(cornerRadius: NativeDesign.Radius.card, style: .continuous)
                            .strokeBorder(NativeDesign.Palette.strongHairline, lineWidth: 1)
                    )

                    if isSubmitting {
                        RoundedRectangle(cornerRadius: NativeDesign.Radius.card, style: .continuous)
                            .fill(Color.black.opacity(0.45))
                        VStack(spacing: 8) {
                            ProgressView().tint(.white)
                            Text(NativeAuthCopy.t(.verifying))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.white)
                        }
                    }
                }
                .frame(height: 248)

                Text(NativeAuthCopy.t(.scanHint))
                    .font(NativeDesign.Typography.meta)
                    .foregroundStyle(NativeDesign.Palette.inkSecondary)

            case .notDetermined:
                cameraPermissionCard(
                    icon: "camera.viewfinder",
                    title: NativeAuthCopy.t(.cameraPromptTitle),
                    message: NativeAuthCopy.t(.cameraPromptMessage),
                    buttonTitle: NativeAuthCopy.t(.cameraAllowButton)
                ) {
                    Task {
                        let granted = await AVCaptureDevice.requestAccess(for: .video)
                        cameraStatus = granted ? .authorized : .denied
                        isScannerRunning = granted
                    }
                }

            case .denied, .restricted:
                cameraPermissionCard(
                    icon: "camera.slash",
                    title: NativeAuthCopy.t(.cameraDeniedTitle),
                    message: NativeAuthCopy.t(.cameraDeniedMessage),
                    buttonTitle: NativeAuthCopy.t(.openSettingsButton)
                ) {
                    if let settingsURL = URL(string: UIApplication.openSettingsURLString) {
                        openURL(settingsURL)
                    }
                }

            @unknown default:
                pasteCard
            }
        }
        #else
        pasteCard
        #endif
    }

    private var scannerReticle: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(Color.white.opacity(0.82), style: StrokeStyle(lineWidth: 2, dash: [18, 12]))
            .frame(width: 172, height: 172)
            .shadow(color: .black.opacity(0.35), radius: 4)
            .allowsHitTesting(false)
    }

    private func cameraPermissionCard(
        icon: String,
        title: String,
        message: String,
        buttonTitle: String,
        action: @escaping () -> Void
    ) -> some View {
        VStack(spacing: NativeDesign.Spacing.sm) {
            Image(systemName: icon)
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(NativeDesign.Palette.inkSecondary)
                .frame(width: 48, height: 48)
                .background(Circle().fill(NativeDesign.Palette.elevatedSurface))
                .overlay(Circle().strokeBorder(NativeDesign.Palette.hairline, lineWidth: 1))

            Text(title)
                .font(NativeDesign.Typography.rowTitle)
                .foregroundStyle(NativeDesign.Palette.inkPrimary)

            Text(message)
                .font(NativeDesign.Typography.meta)
                .foregroundStyle(NativeDesign.Palette.inkSecondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 280)

            Button(action: action) {
                Text(buttonTitle)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NativeDesign.Palette.inkInverse)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 10)
                    .background(Capsule().fill(NativeDesign.Palette.accentPrimary))
            }
            .buttonStyle(TactileButtonStyle())
            .padding(.top, 2)
        }
        .padding(.vertical, NativeDesign.Spacing.lg)
        .padding(.horizontal, NativeDesign.Spacing.md)
        .frame(maxWidth: .infinity)
        .nativeArchitecturalCard(cornerRadius: NativeDesign.Radius.card)
    }

    // MARK: - Paste Token / Login Link Card

    private var pasteCard: some View {
        VStack(alignment: .leading, spacing: NativeDesign.Spacing.sm) {
            HStack(spacing: NativeDesign.Spacing.xs) {
                Group {
                    if revealToken {
                        TextField(NativeAuthCopy.t(.inputPlaceholder), text: $tokenInput)
                    } else {
                        SecureField(NativeAuthCopy.t(.inputPlaceholder), text: $tokenInput)
                    }
                }
                .font(NativeDesign.Typography.bodyCompact)
                .foregroundStyle(NativeDesign.Palette.inkPrimary)
                .textInputAutocapitalizationIfSupported()
                .autocorrectionDisabled()
                .focused($isInputFocused)
                .submitLabel(.go)
                .onSubmit { submitManualInput() }

                if !tokenInput.isEmpty {
                    Button {
                        revealToken.toggle()
                    } label: {
                        Image(systemName: revealToken ? "eye.slash" : "eye")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NativeDesign.Palette.inkTertiary)
                            .frame(width: 28, height: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(revealToken ? NativeAuthCopy.t(.hideToken) : NativeAuthCopy.t(.showToken))
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 46)
            .nativeComposerSurface(isFocused: isInputFocused, cornerRadius: NativeDesign.Radius.control)

            HStack(spacing: NativeDesign.Spacing.xs) {
                Button {
                    pasteFromClipboard()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "doc.on.clipboard")
                            .font(.caption.weight(.semibold))
                        Text(NativeAuthCopy.t(.pasteFromClipboard))
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(NativeDesign.Palette.inkPrimary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Capsule().fill(NativeDesign.Palette.secondarySurface))
                    .overlay(Capsule().strokeBorder(NativeDesign.Palette.strongHairline, lineWidth: 1))
                }
                .buttonStyle(TactileButtonStyle())
                .disabled(isSubmitting)

                Spacer(minLength: 0)

                if !tokenInput.isEmpty {
                    Button(NativeAuthCopy.t(.clearInput)) {
                        tokenInput = ""
                        feedbackBanner = nil
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(NativeDesign.Palette.inkTertiary)
                    .disabled(isSubmitting)
                }
            }

            Button {
                submitManualInput()
            } label: {
                HStack(spacing: 8) {
                    if isSubmitting {
                        ProgressView()
                            .controlSize(.small)
                            .tint(NativeDesign.Palette.inkInverse)
                    }
                    Text(isSubmitting ? NativeAuthCopy.t(.verifying) : NativeAuthCopy.t(.submitButton))
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NativeDesign.Palette.inkInverse)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(
                    RoundedRectangle(cornerRadius: NativeDesign.Radius.control, style: .continuous)
                        .fill(
                            canSubmitManual
                                ? NativeDesign.Palette.accentPrimary
                                : NativeDesign.Palette.accentPrimary.opacity(0.32)
                        )
                )
            }
            .buttonStyle(TactileButtonStyle())
            .disabled(!canSubmitManual || isSubmitting)
            .padding(.top, 4)

            Text(NativeAuthCopy.t(.pasteHint))
                .font(NativeDesign.Typography.meta)
                .foregroundStyle(NativeDesign.Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var canSubmitManual: Bool {
        !tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var compactHostEndpoint: String {
        guard let host = session.host.baseURL.host else {
            return session.host.baseURL.absoluteString
        }
        if let port = session.host.baseURL.port {
            return "\(host):\(port)"
        }
        return host
    }

    // MARK: - Actions

    private func handleScannedQR(_ raw: String) {
        guard !isSubmitting else { return }
        CompanionHaptics.lightImpact()
        isScannerRunning = false
        submitRawInput(raw, resumeScannerOnFailure: true)
    }

    private func submitManualInput() {
        guard !isSubmitting else { return }
        isInputFocused = false
        submitRawInput(tokenInput, resumeScannerOnFailure: false)
    }

    private func submitRawInput(_ raw: String, resumeScannerOnFailure: Bool) {
        switch NativeHostAuthInputParser.parse(raw, expectedHost: session.host) {
        case .failure(let validationError):
            CompanionHaptics.warning()
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                feedbackBanner = FeedbackBanner(tone: .danger, message: validationError.localizedMessage())
            }
            if resumeScannerOnFailure {
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(1.2))
                    if mode == .scan && !isSubmitting {
                        isScannerRunning = true
                    }
                }
            }

        case .success(let credential):
            submission?.cancel()
            submission = Task {
                await performSubmit(credential, resumeScannerOnFailure: resumeScannerOnFailure)
            }
        }
    }

    private func signInError(_ error: any Error) -> String {
        guard let failure = error as? WorkspaceError else {
            return L10n.t((error as NSError).domain == NSOSStatusErrorDomain ? "auth.keychain" : "auth.failed")
        }
        if failure.code == "admin_required" { return L10n.t("auth.adminRequired") }
        if failure.status == 401 || failure.status == 403 || failure.code == "invalid_request" {
            return L10n.t(session.role.isSignedIn ? "auth.switchFailed" : "auth.failed")
        }
        return failure.localizedDescription
    }

    @MainActor
    private func performSubmit(_ credential: NativeHostAuthCredential, resumeScannerOnFailure: Bool) async {
        guard !Task.isCancelled, !isSigningOut else { return }
        stateRevision = UUID()
        isSubmitting = true
        feedbackBanner = nil
        defer { isSubmitting = false }

        do {
            let updated = try await handlers.onSubmit(credential)
            guard !Task.isCancelled else { return }
            tokenInput = ""
            revealToken = false
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.smooth, reduceMotion: reduceMotion)) {
                session = updated
                feedbackBanner = FeedbackBanner(tone: .success, message: NativeAuthCopy.t(.signInSuccess))
            }
            CompanionHaptics.success()
            onSessionChanged?(updated)
        } catch {
            guard !Task.isCancelled else { return }
            CompanionHaptics.warning()
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                feedbackBanner = FeedbackBanner(tone: .danger, message: signInError(error))
            }
            if resumeScannerOnFailure && mode == .scan {
                try? await Task.sleep(for: .seconds(1.0))
                isScannerRunning = true
            }
        }
    }

    @MainActor
    private func performRefresh() async {
        guard let onRefresh = handlers.onRefresh, !isRefreshing else { return }
        stateRevision = UUID()
        let revision = stateRevision
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            let updated = try await onRefresh()
            guard revision == stateRevision, !Task.isCancelled else { return }
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.smooth, reduceMotion: reduceMotion)) {
                session = updated
            }
            onSessionChanged?(updated)
        } catch {
            guard !Task.isCancelled else { return }
            CompanionHaptics.warning()
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                feedbackBanner = FeedbackBanner(tone: .danger, message: error.localizedDescription)
            }
        }
    }

    @MainActor
    private func performSignOut() async {
        guard let onSignOut = handlers.onSignOut, !isSigningOut else { return }
        stateRevision = UUID()
        isSigningOut = true
        feedbackBanner = nil
        defer { isSigningOut = false }
        do {
            let updated = try await onSignOut()
            tokenInput = ""
            revealToken = false
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.smooth, reduceMotion: reduceMotion)) {
                session = updated
                feedbackBanner = FeedbackBanner(tone: .info, message: NativeAuthCopy.t(.signedOutDone))
            }
            CompanionHaptics.selection()
            onSessionChanged?(updated)
        } catch {
            guard !Task.isCancelled else { return }
            CompanionHaptics.warning()
            withAnimation(NativeDesign.Motion.resolve(NativeDesign.Motion.snappy, reduceMotion: reduceMotion)) {
                feedbackBanner = FeedbackBanner(tone: .danger, message: error.localizedDescription)
            }
        }
    }

    private func pasteFromClipboard() {
        let content: String?
        #if os(iOS)
        content = UIPasteboard.general.string
        #elseif canImport(AppKit)
        content = NSPasteboard.general.string(forType: .string)
        #else
        content = nil
        #endif

        guard let pasted = content?.trimmingCharacters(in: .whitespacesAndNewlines),
              !pasted.isEmpty
        else {
            CompanionHaptics.warning()
            feedbackBanner = FeedbackBanner(tone: .warning, message: NativeAuthCopy.t(.clipboardEmpty))
            return
        }
        CompanionHaptics.selection()
        tokenInput = pasted
        feedbackBanner = nil
    }

    // MARK: - Role Display Helpers

    private func roleLabel(for role: NativeHostAuthRole) -> String {
        switch role {
        case .admin: return NativeAuthCopy.t(.roleAdmin)
        case .scoped(let count): return NativeAuthCopy.scopedRole(count: count)
        case .readOnly: return NativeAuthCopy.t(.roleReadOnly)
        case .saved: return L10n.t("auth.saved")
        case .signedOut: return NativeAuthCopy.t(.roleSignedOut)
        }
    }

    private func roleTone(for role: NativeHostAuthRole) -> NativeStatusPill.Tone {
        switch role {
        case .admin: return .success
        case .scoped: return .info
        case .readOnly: return .warning
        case .signedOut, .saved: return .neutral
        }
    }

    private func roleSummary(for role: NativeHostAuthRole) -> String {
        switch role {
        case .admin: return NativeAuthCopy.t(.summaryAdmin)
        case .scoped(let count): return NativeAuthCopy.scopedSummary(count: count)
        case .readOnly: return NativeAuthCopy.t(.summaryReadOnly)
        case .saved: return L10n.t("auth.unverified")
        case .signedOut: return NativeAuthCopy.t(.signedOutSummary)
        }
    }
}

private extension View {
    @ViewBuilder
    func textInputAutocapitalizationIfSupported() -> some View {
        #if os(iOS)
        textInputAutocapitalization(.never)
        #else
        self
        #endif
    }
}

// MARK: - Lightweight iOS QR Scanner (Self-Contained, Zero Shared File Coupling)

#if os(iOS)
private struct NativeLoginQRScannerView: UIViewRepresentable {
    @Binding var isRunning: Bool
    let onScanned: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onScanned: onScanned)
    }

    func makeUIView(context: Context) -> CameraPreviewView {
        let view = CameraPreviewView()
        context.coordinator.configure(in: view)
        return view
    }

    func updateUIView(_ uiView: CameraPreviewView, context: Context) {
        context.coordinator.setRunning(isRunning)
    }

    static func dismantleUIView(_ uiView: CameraPreviewView, coordinator: Coordinator) {
        coordinator.teardown()
        uiView.previewLayer.session = nil
    }

    final class CameraPreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer {
            layer as! AVCaptureVideoPreviewLayer
        }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
        private let onScanned: @MainActor (String) -> Void
        private let session = AVCaptureSession()
        private let queue = DispatchQueue(label: "io.cccc.companion.nativeauth.qr")
        private var configured = false
        private var delivered = false

        init(onScanned: @escaping @MainActor (String) -> Void) {
            self.onScanned = onScanned
        }

        @MainActor
        func configure(in view: CameraPreviewView) {
            view.backgroundColor = .secondarySystemBackground
            view.previewLayer.session = session
            view.previewLayer.videoGravity = .resizeAspectFill

            queue.async { [weak self] in
                guard let self, !self.configured else { return }
                guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
                      let device = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: device),
                      self.session.canAddInput(input)
                else {
                    return
                }
                self.session.beginConfiguration()
                self.session.addInput(input)
                let output = AVCaptureMetadataOutput()
                if self.session.canAddOutput(output) {
                    self.session.addOutput(output)
                    output.setMetadataObjectsDelegate(self, queue: self.queue)
                    output.metadataObjectTypes = [.qr]
                }
                self.session.commitConfiguration()
                self.configured = true
                self.session.startRunning()
            }
        }

        func setRunning(_ shouldRun: Bool) {
            queue.async { [weak self] in
                guard let self, self.configured else { return }
                if shouldRun {
                    self.delivered = false
                    if !self.session.isRunning {
                        self.session.startRunning()
                    }
                } else if self.session.isRunning {
                    self.session.stopRunning()
                }
            }
        }

        func teardown() {
            queue.async { [weak self] in
                guard let self else { return }
                if self.session.isRunning {
                    self.session.stopRunning()
                }
                self.session.beginConfiguration()
                for input in self.session.inputs { self.session.removeInput(input) }
                for output in self.session.outputs { self.session.removeOutput(output) }
                self.session.commitConfiguration()
                self.configured = false
            }
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !delivered,
                  let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  let value = readable.stringValue
            else { return }
            delivered = true
            if session.isRunning {
                session.stopRunning()
            }
            Task { @MainActor [onScanned] in
                onScanned(value)
            }
        }
    }
}
#endif
