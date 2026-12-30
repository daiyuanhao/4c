#if os(iOS)
import CCCCCompanionCore
import SwiftUI

struct NativeLiveTurn: Identifiable, Equatable {
    let id: String
    var stream = ""
    var request = ""
    var summary = ""
    var text = ""
    var waiting = false
}

/// Keep token-sized events away from the chat history and its layout.
@MainActor @Observable
final class NativeLiveTurns {
    private(set) var turns: [NativeLiveTurn] = []
    @ObservationIgnored private var active: [String: NativeLiveTurn] = [:]
    @ObservationIgnored private var seen = Set<String>()
    @ObservationIgnored private var recent: [String] = []
    @ObservationIgnored private var displayTask: Task<Void, Never>?

    private func publish() {
        guard displayTask == nil else { return }
        displayTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(90))
            guard let self, !Task.isCancelled else { return }
            self.displayTask = nil
            let rows = self.active.values.sorted { $0.id < $1.id }
            if self.turns != rows { self.turns = rows }
        }
    }

    func consume(_ raw: JSONValue, in groupID: String) {
        let actor = raw.chatString("actor_id")
        let eventID = raw.chatString("id")
        let source = raw.chatString("group_id")
        guard !actor.isEmpty, !eventID.isEmpty, source.isEmpty || source == groupID,
              seen.insert(eventID).inserted else { return }
        recent.append(eventID)
        if recent.count > 1024 {
            seen.subtract(recent.prefix(256))
            recent.removeFirst(256)
        }
        let type = raw.chatString("type")
        let data = raw["data"] ?? .null
        let stream = data.chatString("stream_id")
        let request = data.chatString("event_id")
        var turn = active[actor] ?? NativeLiveTurn(id: actor)
        switch type {
        case "headless.turn.completed", "headless.turn.cancelled", "headless.turn.failed",
             "headless.control.completed", "headless.control.failed", "headless.session.stopped":
            guard type == "headless.session.stopped" || stream.isEmpty || turn.stream.isEmpty ||
                    turn.stream == stream || turn.stream == stream + ":thinking" else { return }
            active[actor] = nil
            publish()
            return
        case "headless.turn.started", "headless.control.started":
            turn = NativeLiveTurn(id: actor)
        case "headless.turn.progress":
            turn.waiting = false
        case "headless.turn.stalled", "headless.control.stalled", "headless.control.queued", "headless.control.requeued":
            turn.waiting = true
        case "headless.activity.started", "headless.activity.updated", "headless.activity.completed", "headless.activity.failed":
            let activity = data["activity"] ?? data
            turn.summary = String(activity.chatString("summary").prefix(280))
            turn.waiting = ["waiting", "approval", "permission"].contains(activity.chatString("kind"))
        case "headless.message.started", "headless.message.delta", "headless.message.completed":
            if type == "headless.message.started" || (!stream.isEmpty && stream != turn.stream) { turn.text = "" }
            if let full = data["text"]?.stringValue, !full.isEmpty { turn.text = full }
            else if let delta = data["delta"]?.stringValue { turn.text.append(delta) }
            if turn.text.utf8.count > 8192 { turn.text = String(turn.text.suffix(2048)) }
            turn.waiting = false
        default: return
        }
        if !stream.isEmpty { turn.stream = stream }
        if !request.isEmpty { turn.request = request }
        active[actor] = turn
        publish()
    }

    func settle(_ event: WorkspaceMessage) {
        guard let row = active[event.by] else { return }
        let stream = event.chatData.chatString("stream_id")
        if (!row.stream.isEmpty && row.stream == stream) ||
            (!row.request.isEmpty && row.request == event.replyTo) {
            active[event.by] = nil
            publish()
        }
    }

    func follow(client: NativeWorkspaceClient, groupID: String) async {
        var delay = 1
        while !Task.isCancelled {
            do {
                for try await frame in client.headlessEvents(groupID: groupID) {
                    guard !Task.isCancelled else { return }
                    delay = 1
                    if frame.event == "headless.snapshot" {
                        active.removeAll()
                        seen.removeAll()
                        recent.removeAll()
                        for event in frame.data["events"]?.arrayValue ?? [] { consume(event, in: groupID) }
                        publish()
                    } else if frame.event == "headless" { consume(frame.data, in: groupID) }
                }
            } catch let error as WorkspaceError where error.status == 401 || error.status == 403 {
                active.removeAll()
                publish()
                return
            } catch { if Task.isCancelled { return } }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(20, delay * 2)
        }
    }
}

struct NativeLiveTurnView: View {
    let store: NativeChatStore
    @State private var expanded = false

    var body: some View {
        let turns = store.live.turns
        if !turns.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(turns.prefix(expanded ? turns.count : 1)) { turn in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 7) {
                            if turn.waiting { Image(systemName: "clock").foregroundStyle(ChatPalette.warning) }
                            else { ProgressView().controlSize(.mini) }
                            Text(store.name(turn.id)).fontWeight(.semibold).lineLimit(1)
                            Text(chatText(turn.waiting ? "chat.waiting" : "chat.working")).foregroundStyle(.secondary)
                            Spacer(minLength: 2)
                            if turns.count > 1 && !expanded { Text("+\(turns.count - 1)") }
                            Image(systemName: expanded ? "chevron.down" : "chevron.up").foregroundStyle(.secondary)
                        }.font(.caption)
                        if !turn.summary.isEmpty {
                            Text(turn.summary).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        if !turn.text.isEmpty {
                            Text(verbatim: turn.text).font(.subheadline).lineLimit(expanded ? 6 : 2)
                                .truncationMode(.head)
                        }
                    }
                }
            }
            .padding(.horizontal, 18).padding(.vertical, 8)
            .background(ChatPalette.chromeSurface)
            .contentShape(Rectangle())
            .onTapGesture { withAnimation(.easeInOut(duration: 0.18)) { expanded.toggle() } }
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("native.chat.live")
        }
    }
}
#endif
