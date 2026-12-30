#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct NativeFoldedChatterRow: View {
    let topic: NativeTopic
    let store: NativeChatStore
    let open: Bool

    var body: some View {
        Button { store.toggle(topic) } label: {
            HStack(spacing: 10) {
                HStack(spacing: -5) {
                    ForEach(topic.participants.prefix(3), id: \.self) { sender in
                        NativeActorAvatar(runtime: store.actors.first { $0.id == sender }?.runtime,
                                          title: store.name(sender), size: 22)
                            .background(ChatPalette.canvas, in: Circle())
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(topic.participants.prefix(3).map(store.name).joined(separator: " · "))
                        .font(.caption.weight(.medium)).foregroundStyle(ChatPalette.inkSecondary).lineLimit(1)
                    if !open {
                        Text(topic.messages.last?.shortText ?? chatText("chat.topic"))
                            .font(.subheadline).lineLimit(1).foregroundStyle(ChatPalette.inkSecondary)
                    }
                }
                Spacer(minLength: 0)
                Text("\(topic.messages.count)").monospacedDigit().font(.caption)
                Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption2.bold())
            }
            .foregroundStyle(ChatPalette.inkSecondary)
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(ChatPalette.secondarySurface, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(chatText("chat.topic") + " · " + String(topic.messages.count)))
        .accessibilityValue(chatText(open ? "chat.collapse" : "chat.expand"))
        .accessibilityIdentifier("native.chat." + topic.id)
    }
}
#endif
