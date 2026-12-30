import AVFAudio
import Foundation

/// Used by a single serial tap. No captured samples are written to disk.
public final class ChetMicrophoneConverter {
    private let converter: AVAudioConverter
    private let target: AVAudioFormat
    private var framer = ChetPCMFrames()

    public init?(source: AVAudioFormat) {
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000,
                                         channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source, to: target) else { return nil }
        // AVAudioConverter otherwise maps only channel zero, which can be silent.
        converter.downmix = source.channelCount > 1
        self.target = target
        self.converter = converter
    }

    public func convert(_ buffer: AVAudioPCMBuffer) -> [Data] {
        guard buffer.frameLength > 0, buffer.format == converter.inputFormat else { return [] }
        let frames = ceil(Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate)
        guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(frames) + 32)
        else { return [] }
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
        guard result != .error, let samples = converted.int16ChannelData?[0] else { return [] }
        return framer.append(Data(bytes: samples, count: Int(converted.frameLength) * 2))
    }
}

/// All times are monotonic. Quiet audio, a lost input tap and a stalled socket
/// need different responses. A quiet caller must not be disconnected.
public struct ChetMicrophoneWatch: Sendable {
    public enum Action: Equatable, Sendable { case healthy, silence, restart, noInput, blocked }
    private var lastFrame: TimeInterval
    private var lastSignal: TimeInterval
    private var sendingSince: TimeInterval?
    private var restarted = false

    public init(now: TimeInterval) {
        lastFrame = now
        lastSignal = now
    }

    public mutating func sending(_ frame: Data, now: TimeInterval) {
        lastFrame = now
        if frame.contains(where: { $0 != 0 }) { lastSignal = now }
        sendingSince = now
        restarted = false
    }

    public mutating func sent() { sendingSince = nil }

    public mutating func check(now: TimeInterval, muted: Bool) -> Action {
        if let sendingSince { return now - sendingSince >= 10 ? .blocked : .healthy }
        if muted {
            self = Self(now: now)
            return .healthy
        }
        if now - lastFrame >= 3 {
            guard !restarted else { return .noInput }
            restarted = true
            lastFrame = now
            return .restart
        }
        return now - lastSignal >= 6 ? .silence : .healthy
    }
}
