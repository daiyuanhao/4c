import Foundation

/// Bloub's dark playground swatches plus its light ink. Colors are fixed across
/// appearances so a Chet keeps the look chosen on this device.
public enum ChetCoat: String, CaseIterable, Sendable {
    case ink, brown, red, orange, amber, green, turquoise, blue, purple, pink, gray, black

    public var rgb: Int {
        switch self {
        case .ink: 0xFFFFFF
        case .brown: 0xA36E3A
        case .red: 0xFE3342
        case .orange: 0xFD690D
        case .amber: 0xF79411
        case .green: 0x13C16F
        case .turquoise: 0x15BAA6
        case .blue: 0x1F87FC
        case .purple: 0x935EFD
        case .pink: 0xFD369B
        case .gray: 0x777777
        case .black: 0x000000
        }
    }

    public var hex: String { String(format: "#%06X", rgb) }

    public static func preference(for id: ChetAddress) -> String {
        "cccc.chet.coat.\(id.hostID.utf8.count).\(id.hostID).\(id.chetID ?? "")"
    }
}
