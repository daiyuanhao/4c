#if os(iOS)
import AVFoundation
import CCCCCompanionCore

/// The input tap is serial. Its converter and framing buffer stay on the audio
/// callback; only immutable 20 ms frames cross to the asynchronous sender.
private final class ChetInput: @unchecked Sendable {
    private let converter: ChetMicrophoneConverter
    private let sender: AsyncStream<Data>.Continuation

    init(source: AVAudioFormat, sender: AsyncStream<Data>.Continuation) throws {
        guard let converter = ChetMicrophoneConverter(source: source) else { throw ChetProblem.audio }
        self.converter = converter
        self.sender = sender
    }

    func capture(_ buffer: AVAudioPCMBuffer) {
        for frame in converter.convert(buffer) { sender.yield(frame) }
    }
}

@MainActor
final class ChetAudio {
    private let session = AVAudioSession.sharedInstance()
    private var engine = AVAudioEngine()
    private var player = AVAudioPlayerNode()
    private var playbackFormat: AVAudioFormat?
    private var stream: AsyncStream<Data>.Continuation?
    private var attached = false
    private var playbackCount = 0
    private var epoch = 0
    private var active = false

    nonisolated private static func install(_ input: AVAudioInputNode, format: AVAudioFormat, sink: ChetInput) {
        input.installTap(onBus: 0, bufferSize: 960, format: format) { samples, _ in
            sink.capture(samples)
        }
    }

    func start() throws -> AsyncStream<Data> {
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        try session.setActive(true)
        active = true
        let (frames, sender) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(10))
        stream = sender
        try attach(sender)
        return frames
    }

    private func attach(_ sender: AsyncStream<Data>.Continuation) throws {
        guard session.isInputAvailable else { throw ChetProblem.noInput }
        let input = engine.inputNode
        if !input.isVoiceProcessingEnabled { try input.setVoiceProcessingEnabled(true) }
        let source = input.outputFormat(forBus: 0)
        guard let target = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)
        else { throw ChetProblem.audio }
        let sink = try ChetInput(source: source, sender: sender)
        playbackFormat = target
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: target)
        Self.install(input, format: source, sink: sink)
        attached = true
        engine.prepare()
        try engine.start()
        player.play()
    }

    /// Rebuild the input format after a lost tap or a hardware route change.
    /// Keep the existing media stream and call, and respect the current device route.
    func restartCapture() throws {
        guard active, let stream else { throw ChetProblem.noInput }
        detach()
        engine = AVAudioEngine()
        player = AVAudioPlayerNode()
        try session.setActive(true)
        try attach(stream)
    }

    func setSpeaker(_ enabled: Bool) throws {
        try session.overrideOutputAudioPort(enabled ? .speaker : .none)
    }

    func play(_ bytes: Data) {
        guard active, engine.isRunning, bytes.count == ChetPCMFrames.byteCount,
              let format = playbackFormat,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 480),
              let samples = buffer.floatChannelData?[0] else { return }
        if playbackCount >= 25 { interrupt() }
        buffer.frameLength = 480
        bytes.withUnsafeBytes { raw in
            for i in 0..<480 {
                let word = raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)
                samples[i] = Float(Int16(littleEndian: word)) / 32768
            }
        }
        playbackCount += 1
        let current = epoch
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, current == self.epoch else { return }
                self.playbackCount -= 1
            }
        }
    }

    func interrupt() {
        epoch += 1
        playbackCount = 0
        player.stop()
        if engine.isRunning { player.play() }
    }

    func stop() {
        guard active else { return }
        active = false
        stream?.finish()
        stream = nil
        detach()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func detach() {
        epoch += 1
        playbackCount = 0
        if attached {
            engine.inputNode.removeTap(onBus: 0)
            attached = false
            player.stop()
        }
        engine.stop()
    }
}
#endif
