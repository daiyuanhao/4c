import CCCCCompanionCore
import Foundation

/// A bounded in-memory window. Only a host page supplies the next cursor;
/// a line ID is never substituted for an opaque journal boundary.
enum ThreadHistoryWindow {
    static let maxLines = 240
    static let maxTextBytes = 4 * 1024 * 1024

    static func keepCount(_ rows: [ChetLine]) -> Int {
        var size = 0
        for (index, line) in rows.enumerated() {
            size += line.text.utf8.count
            if index >= maxLines || (index > 0 && size > maxTextBytes) { return index }
        }
        return rows.count
    }

    static func canAppend(_ active: [ChetLine], _ next: [ChetLine]) -> Bool {
        guard active.count + next.count <= maxLines else { return false }
        var size = 0
        for page in [active, next] {
            for line in page {
                size += line.text.utf8.count
                if size > maxTextBytes { return false }
            }
        }
        return true
    }
}
