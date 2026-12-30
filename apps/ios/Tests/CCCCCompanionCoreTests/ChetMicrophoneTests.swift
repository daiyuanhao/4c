import AVFAudio
import CCCCCompanionCore
import Foundation
import Testing

@Suite("Chet microphone")
struct ChetMicrophoneTests {
    @Test("The 24 kHz bridge receives complete mono frames from either input channel",
          arguments: [8000, 16000, 24000, 44100, 48000])
    func channels(_ rate: Int) throws {
        for (channels, live) in [(1, 0), (2, 0), (2, 1), (2, -1)] {
            let format = try #require(AVAudioFormat(standardFormatWithSampleRate: Double(rate),
                                                    channels: AVAudioChannelCount(channels)))
            let converter = try #require(ChetMicrophoneConverter(source: format))
            var count = 0
            var peak = 0
            for step in 0..<10 {
                let capacity = AVAudioFrameCount(rate / 10)
                let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity))
                buffer.frameLength = capacity
                let data = try #require(buffer.floatChannelData)
                for channel in 0..<channels {
                    for i in 0..<Int(capacity) {
                        let time = Double(step * Int(capacity) + i) / Double(rate)
                        data[channel][i] = channel == live ? Float(0.45 * sin(time * 800 * Double.pi)) : 0
                    }
                }
                for frame in converter.convert(buffer) {
                    #expect(frame.count == ChetPCMFrames.byteCount)
                    count += 1
                    frame.withUnsafeBytes { bytes in
                        for i in stride(from: 0, to: bytes.count, by: 2) {
                            let sample = bytes.loadUnaligned(fromByteOffset: i, as: Int16.self)
                            peak = max(peak, abs(Int(Int16(littleEndian: sample))))
                        }
                    }
                }
            }
            #expect((48...50).contains(count))
            #expect(live < 0 ? peak < 4 : peak > 3000)
        }
    }

    @Test("Quiet audio and intentional mute never cause a lost-tap restart")
    func silenceAndMute() {
        var watch = ChetMicrophoneWatch(now: 0)
        for tick in 1...8 {
            watch.sending(Data(repeating: 0, count: 960), now: Double(tick))
            watch.sent()
        }
        let silent = watch.check(now: 8, muted: false)
        #expect(silent == .silence)
        watch.sending(Data([1, 2]), now: 8.1)
        watch.sent()
        let restored = watch.check(now: 9, muted: false)
        #expect(restored == .healthy)
        let muted = watch.check(now: 32, muted: true)
        let unmuted = watch.check(now: 33, muted: false)
        #expect(muted == .healthy && unmuted == .healthy)
    }

    @Test("A lost tap is recovered once and a blocked media send is a different failure")
    func recovery() {
        var watch = ChetMicrophoneWatch(now: 0)
        let first = watch.check(now: 3, muted: false)
        let again = watch.check(now: 6, muted: false)
        #expect(first == .restart && again == .noInput)
        watch.sending(Data([1, 0]), now: 7)
        let sending = watch.check(now: 11, muted: false)
        let stalled = watch.check(now: 17, muted: false)
        #expect(sending == .healthy && stalled == .blocked)
        watch.sent()
        watch.sending(Data([1, 0]), now: 17.1)
        watch.sent()
        let newLoss = watch.check(now: 21, muted: false)
        #expect(newLoss == .restart)
    }
}
