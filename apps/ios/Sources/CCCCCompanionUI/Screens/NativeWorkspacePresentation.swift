import CCCCCompanionCore
import SwiftUI

extension NativeWorkspaceClient: WorkspaceToolsTransport {}

/// Ignore last-sync timestamps and reachability changes. Neither should
/// recreate an active conversation while the user types.
struct WorkspaceHostIdentity: Equatable {
    let id: String
    let url: URL
    let device: String
    let publicKey: String

    init(_ host: HostRecord) {
        id = host.hostId
        url = host.baseURL
        device = host.deviceId
        publicKey = host.hostPublicKey
    }
}

struct NativeWorkspaceLogin: View {
    let host: HostRecord
    let onChange: (NativeHostAuthSession) -> Void
    @State private var initial: NativeHostAuthSession?
    @State private var handlers: NativeHostAuthHandlers?

    var body: some View {
        Group {
            if let initial, let handlers {
                NativeHostLoginSheet(session: initial, handlers: handlers, onSessionChanged: onChange)
            } else {
                ProgressView()
            }
        }
        .task(id: host.hostId) {
            // An offline host must not prevent signing out of a saved session.
            let saved = (try? await HostAdminAuthStore.shared.hasCredential(for: host)) == true
            guard !Task.isCancelled else { return }
            handlers = .workspace(host)
            initial = NativeHostAuthSession(host: host, role: saved ? .saved : .signedOut)
        }
    }
}

private extension NativeHostAuthHandlers {
    static func workspace(_ host: HostRecord) -> Self {
        let client = NativeWorkspaceClient(host: host)
        @Sendable func snapshot(_ state: WorkspaceSession) -> NativeHostAuthSession {
            var result = NativeHostAuthSession.fromWorkspaceFlags(
                host: host, isAdmin: state.isAdmin, authenticated: state.authenticated,
                authRequired: state.authRequired, userId: state.userID.isEmpty ? nil : state.userID
            )
            result.principalKind = state.principalKind
            result.bootstrapRequired = state.bootstrapRequired
            return result
        }
        return Self(
            onSubmit: { credential in
                let session: WorkspaceSession
                switch credential {
                case .exchangeCode(let code, let url):
                    if let url { session = try await client.exchange(url: url) }
                    else { session = try await client.exchange(code: code) }
                case .accessToken(let value):
                    session = try await client.login(token: value)
                case .cookie(let value):
                    session = try await client.login(cookie: value)
                }
                return snapshot(session)
            },
            onRefresh: { try await snapshot(client.session()) },
            onSignOut: {
                try await client.logout()
                return NativeHostAuthSession(host: host, role: .signedOut)
            }
        )
    }
}

struct WorkspaceGroupContext {
    let client: NativeWorkspaceClient
    let groupID: String
}

enum WorkspaceGroupTool: String, Identifiable, CaseIterable {
    case tasks = "tasks.title"
    case members = "members.title"
    case settings = "settings.title"
    var id: String { rawValue }
}

struct WorkspaceGroupSheet: Identifiable {
    let group: WorkspaceGroupContext
    let tool: WorkspaceGroupTool
    var id: String { tool.id }

    @ViewBuilder @MainActor
    func content(onJump: @escaping (String) -> Void, onUpdate: @escaping () -> Void) -> some View {
        let service = RESTWorkspaceToolsService(transport: group.client)
        switch tool {
        case .tasks:
            NativeTasksBoardView(groupID: group.groupID, service: service, onJumpToMessage: onJump)
        case .members:
            NativeMembersDrawerView(groupID: group.groupID, service: service)
        case .settings:
            NativeGroupSettingsSheet(groupID: group.groupID, service: service, onGroupUpdated: onUpdate)
        }
    }
}
