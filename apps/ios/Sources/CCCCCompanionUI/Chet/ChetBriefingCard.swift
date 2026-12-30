#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct ChetBriefingCard: View {
    let report: ChetBriefing
    let openGroup: (String) -> Void
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(L10n.t(report.lookAround ? "chet.briefing.lookAround" : "chet.briefing.report"))
                    .fontWeight(.medium)
                Text(report.date, format: .dateTime.month().day().hour().minute())
            }
            .font(.caption).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(report.sections.enumerated()), id: \.offset) { index, section in
                    if index > 0 && section.startsGroup { Divider() }
                    header(section)
                    ForEach(Array(section.titles.enumerated()), id: \.offset) { number, title in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(section.titles.count > 1 ? String(number + 1) : "")
                                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                                .frame(width: 16).accessibilityHidden(true)
                            Text(verbatim: title).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                if report.more > 0 {
                    Divider()
                    Text(L10n.f("chet.briefing.count", report.shown, report.shown + report.more))
                        .font(.caption).foregroundStyle(.secondary).padding(.leading, 22)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 16))
        }
    }

    private func header(_ section: ChetBriefing.Section) -> some View {
        let done = section.reason == .done
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            HStack(spacing: 6) {
                Image(systemName: done ? "checkmark" : "circle.fill")
                    .font(done ? .caption.bold() : .system(size: 7))
                    .frame(width: 16).accessibilityHidden(true)
                Text(L10n.f("chet.briefing." + section.reason.rawValue, section.member))
                    .font(.footnote.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(done ? (scheme == .dark ? Color.mint : Color(red: 0.02, green: 0.42, blue: 0.30))
                                  : (scheme == .dark ? Color.yellow : Color(red: 0.60, green: 0.30, blue: 0.02)))
            if section.startsGroup {
                if !textSize.isAccessibilitySize { Spacer(minLength: 0) }
                Button { openGroup(section.groupID) } label: {
                    HStack(spacing: 3) {
                        Text(verbatim: section.groupTitle).lineLimit(2)
                        Image(systemName: "arrow.up.right").imageScale(.small)
                    }
                    .font(.footnote).foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, textSize.isAccessibilitySize ? 0 : -6)
                .padding(.leading, textSize.isAccessibilitySize ? 22 : 0)
                .accessibilityLabel(L10n.f("chet.briefing.openGroup", section.groupTitle))
            }
        }
    }
}
#endif
