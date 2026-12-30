#if os(iOS)
import AVFoundation
import CCCCCompanionCore

/// The input tap is serial. Its converter and framing buffer stay on the audio
/// callback; only immutable 20 ms frames cross to the asynchronous sender.
private final class ChetInput: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let format: AVAudioFormat
    private var framer = ChetPCMFrames()
    private let sender: AsyncStream<Data>.Continuation

    init(source: AVAudioFormat, sender: AsyncStream<Data>.Continuation) throws {
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000,
                                         channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source, to: target) else { throw ChetProblem.audio }
        self.format = target
        self.converter = converter
        self.sender = sender
    }

    func capture(_ buffer: AVAudioPCMBuffer) {
        let frames = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames) + 32)
        else { return }
        var supplied = false
        let result = converter.convert(to: converted, error: nil) { _, status in
            if supplied {
                status.pointee = .noDataNow
                return nil
            }
            supplied = true
            status.pointee = .haveData
            return buffer
        }
        guard result != .error, let samples = converted.int16ChannelData?[0] else { return }
        let bytes = Data(bytes: samples, count: Int(converted.frameLength) * 2)
        for frame in framer.append(bytes) { sender.yield(frame) }
    }
}

@MainActor
final class ChetAudio {
    private let session = AVAudioSession.sharedInstance()
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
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
        let input = engine.inputNode
        if !input.isVoiceProcessingEnabled { try input.setVoiceProcessingEnabled(true) }
        let source = input.outputFormat(forBus: 0)
        guard let target = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)
        else { throw ChetProblem.audio }
        let (frames, sender) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(10))
        let sink = try ChetInput(source: source, sender: sender)
        stream = sender
        playbackFormat = target
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: target)
        Self.install(input, format: source, sink: sink)
        attached = true
        engine.prepare()
        try engine.start()
        player.play()
        return frames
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
        if attached {
            engine.inputNode.removeTap(onBus: 0)
            attached = false
            player.stop()
        }
        engine.stop()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
}
#endif
