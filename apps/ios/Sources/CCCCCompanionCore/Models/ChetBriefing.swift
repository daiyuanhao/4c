import Foundation

/// A short, read-only report. The host keeps only the first five task titles.
public struct ChetBriefing: Identifiable, Sendable, Equatable {
    public enum Reason: String, Sendable {
        case done, waitingForUser = "waiting_for_user", waitingForPerson = "waiting_for_person"
        case memberStopped = "member_stopped", noProgress = "no_progress", notStarted = "not_started"
    }

    public struct Section: Sendable, Equatable {
        public let groupID: String
        public let groupTitle: String
        public let startsGroup: Bool
        public let reason: Reason
        public let member: String
        public fileprivate(set) var titles: [String]
    }

    public let id: String
    public let date: Date
    public let lookAround: Bool
    public let sections: [Section]
    public let more: Int
    public var shown: Int { sections.reduce(0) { $0 + $1.titles.count } }

    public static func read(_ result: JSONValue, for address: ChetAddress) -> [Self] {
        guard address.accepts(result) else { return [] }
        var seen = Set<String>()
        var reports: [Self] = []
        for key in ["briefings", "look_around_reports"] {
            for row in result[key]?.arrayValue ?? [] {
                guard let id = row["id"]?.stringValue, !id.isEmpty,
                      let date = row["created_at"]?.stringValue.flatMap(ISO8601DateParser.parse),
                      let items = row["items"]?.arrayValue else { continue }
                let sections = group(items)
                let stableID = key + ":" + id
                guard !sections.isEmpty, seen.insert(stableID).inserted else { continue }
                let more: Int
                if case let .integer(value) = row["more"], value > 0, value <= Int.max - items.count {
                    more = Int(value)
                } else { more = 0 }
                reports.append(Self(id: stableID, date: date, lookAround: key == "look_around_reports",
                                    sections: sections, more: more))
            }
        }
        return reports.sorted { $0.date < $1.date }
    }

    private static func group(_ items: [JSONValue]) -> [Section] {
        var sections: [Section] = []
        for item in items {
            func field(_ key: String) -> String {
                item[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            }
            let groupID = field("group_id")
            let title = field("title").isEmpty ? field("task_id") : field("title")
            guard !groupID.isEmpty, !title.isEmpty, let reason = Reason(rawValue: field("kind")) else { continue }
            let member = reason == .done || reason == .waitingForUser ? "" : field("member")
            let startsGroup = sections.last?.groupID != groupID
            if !startsGroup, sections.last?.reason == reason, sections.last?.member == member {
                sections[sections.count - 1].titles.append(title)
            } else {
                let label = field("group_title")
                sections.append(Section(groupID: groupID, groupTitle: label.isEmpty ? groupID : label,
                                        startsGroup: startsGroup, reason: reason, member: member, titles: [title]))
            }
        }
        return sections
    }
}

public enum ChetTimelineEntry: Identifiable, Sendable {
    case message(ChetLine)
    case briefing(ChetBriefing)

    public var id: String {
        switch self {
        case let .message(line): line.id
        case let .briefing(report): report.id
        }
    }

    /// Preserve the history order and don't put older reports above the current page boundary.
    public static func merge(_ lines: [ChetLine], reports: [ChetBriefing], hasEarlier: Bool) -> [Self] {
        var rest = reports[...]
        if hasEarlier, let start = lines.first?.date {
            rest = rest.drop(while: { $0.date < start })
        }
        var result: [Self] = []
        for line in lines {
            if let date = line.date {
                while let report = rest.first, report.date < date {
                    result.append(.briefing(report))
                    rest.removeFirst()
                }
            }
            result.append(.message(line))
        }
        result.append(contentsOf: rest.map(Self.briefing))
        return result
    }
}
