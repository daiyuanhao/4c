#if os(iOS)
import AVFoundation
import CCCCCompanionCore
import SwiftUI

struct ChetCallView: View {
    let call: ChetCall
    @Environment(\.verticalSizeClass) private var verticalSize
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL

    var body: some View {
        let compact = verticalSize == .compact
        let face = ChetFace(profile: call.profile, size: 128)
        VStack(spacing: 0) {
            Spacer(minLength: compact ? 4 : 16)
            Text(call.profile.name).font(compact ? .title2.bold() : .largeTitle.bold())
                .lineLimit(compact ? 1 : 2).minimumScaleFactor(0.7)
            HStack(spacing: 6) {
                if let started = call.connectedAt, !call.ended {
                    Image(systemName: "phone.fill").font(.caption2)
                    Text(started, style: .timer).monospacedDigit().fixedSize()
                } else {
                    Text(L10n.t(call.ended ? (call.connectedAt == nil ? "chet.failed" : "chet.finished") : "chet.connecting"))
                }
            }
            .foregroundStyle(.secondary).padding(.top, 7)
            if !compact {
                Spacer(minLength: 12)
                ZStack {
                    Circle().fill(face.tint.opacity(0.08)).frame(width: 204)
                    Circle().fill(face.tint.opacity(0.15)).frame(width: 163)
                        .scaleEffect(reduceMotion ? 1 : 1 + call.level * 0.24)
                    face.shadow(color: face.tint.opacity(0.34), radius: 28, y: 10)
                        .scaleEffect(reduceMotion ? 1 : 1 + call.level * 0.075)
                }
                .frame(height: 215)
                .animation(.easeOut(duration: 0.15), value: call.level)
                .accessibilityHidden(true)
            }
            VStack(spacing: 12) {
                if let error = call.error {
                    Text(error.localizedDescription).font(.body)
                    if error == .microphone, let settings = URL(string: UIApplication.openSettingsURLString) {
                        Button(L10n.t("chet.settings")) { openURL(settings) }.buttonStyle(.bordered)
                    }
                } else if !call.ended && call.connectedAt != nil {
                    Text(call.caption.isEmpty ?
                         L10n.t(call.muted ? "chet.muted" : call.speaking ? "chet.speaking" : "chet.listening")
                         : call.caption)
                        .lineLimit(compact ? 2 : 3).truncationMode(.head)
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 6)
            .frame(minHeight: compact ? 60 : 86)
            Spacer(minLength: 12)
            HStack(spacing: 24) {
                if !call.ended {
                    control(call.muted ? "mic.slash.fill" : "mic.fill",
                            call.muted ? "chet.unmute" : "chet.mute", active: call.muted, action: call.toggleMute)
                        .disabled(call.connectedAt == nil)
                }
                control(call.ended ? "xmark" : "phone.down.fill", call.ended ? "chet.close" : "chet.hangup", end: !call.ended) {
                    call.stop()
                    dismiss()
                }
                if !call.ended {
                    control(call.speaker ? "speaker.wave.3.fill" : "speaker.wave.2.fill",
                            "chet.speaker", active: call.speaker, action: call.toggleSpeaker)
                        .disabled(call.connectedAt == nil)
                }
            }.padding(.bottom, compact ? 4 : 28)
        }
        .padding(.horizontal, 22)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            RadialGradient(colors: [face.tint.opacity(0.16), CompanionTheme.canvas],
                           center: UnitPoint(x: 0.5, y: 0.4), startRadius: 10, endRadius: 410)
                .ignoresSafeArea()
        }
        .interactiveDismissDisabled()
        .onAppear { Task { await call.start() } }
        .onDisappear { call.stop() }
        .onChange(of: scene) { if scene == .background { call.stop() } }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { notice in
            if let kind = notice.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               kind == AVAudioSession.InterruptionType.began.rawValue { call.stop(.audio) }
        }
    }

    private func control(_ symbol: String, _ title: String, active: Bool = false,
                         end: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 9) {
                Image(systemName: symbol)
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(end ? Color.white : active ? CompanionTheme.inkInverse : CompanionTheme.inkPrimary)
                    .frame(width: 64, height: 64)
                    .background(end ? Color.red : active ? CompanionTheme.inkPrimary : CompanionTheme.subtleFill, in: Circle())
                Text(L10n.t(title)).font(.footnote).lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t(title))
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier(title)
    }
}
#endif
