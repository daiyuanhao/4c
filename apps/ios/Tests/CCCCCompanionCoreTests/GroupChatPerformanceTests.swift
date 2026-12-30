import CCCCCompanionCore
import Foundation
import Testing

private actor ChatFeed: ClientCoreAdapter {
  nonisolated var managesOfflineQueue: Bool { true }
  var reads = 0
  var inboxReads = 0
  var cacheReads = 0
  var sent = 0
  var held = false
  var reject = false
  var listener: (@Sendable (CompanionLiveChange) -> Void)?

  func hold(_ value: Bool) { held = value }
  func rejectNextSend() { reject = true }
  func emit(_ change: CompanionLiveChange, count: Int = 1) {
    for _ in 0..<count { listener?(change) }
  }
  func setOnLiveEvent(_ handler: (@Sendable (CompanionLiveChange) -> Void)?) async {
    listener = handler
  }

  func summary(_ host: HostRecord, name: String) -> NeedsYouSummary {
    NeedsYouSummary(
      hostId: host.hostId, generatedAt: "2026-01-01T00:00:00Z",
      totalCount: 0, items: [],
      groups: (0..<10).map {
        GroupNeedsYouCounts(
          groupId: "g\($0)", title: "\(name) \($0)", unreadCount: 0,
          runningCount: 1, needsYouCount: 0)
      })
  }
  func cachedRefreshOutcomes(for hosts: [HostRecord]) async -> [HostRefreshOutcome]? {
    cacheReads += 1
    return hosts.map {
      HostRefreshOutcome(
        hostId: $0.hostId, summary: summary($0, name: "Saved"), connectionState: .online)
    }
  }
  func fetchNeedsYou(host: HostRecord) async throws -> NeedsYouSummary {
    inboxReads += 1
    while held { try await Task.sleep(for: .milliseconds(5)) }
    return summary(host, name: "Live")
  }
  func cachedGroupMessages(host: HostRecord, groupId: String, limit: Int) async -> [ThreadMessage] {
    [ThreadMessage(id: "old", sender: "dev", isUser: false, text: "Saved message", timestamp: "")]
  }
  func fetchGroupContext(host: HostRecord, groupId: String, limit: Int) async throws
    -> [ThreadMessage]
  {
    reads += 1
    while held { try await Task.sleep(for: .milliseconds(5)) }
    return [
      ThreadMessage(id: "new", sender: "dev", isUser: false, text: "Live message", timestamp: "")
    ]
  }
  func executeAction(_ action: OfflineAction, host: HostRecord) async throws
    -> IdempotentActionReceipt
  {
    sent += 1
    while held { try await Task.sleep(for: .milliseconds(5)) }
    if reject {
      reject = false
      throw ClientCoreError.serverRejected(statusCode: 409, code: "rejected", message: "Not sent")
    }
    return IdempotentActionReceipt(
      idempotencyKey: action.idempotencyKey, action: action.payload.actionName, replayed: false)
  }
  func exchangePairing(
    payload: DevicePairingPayload, endpoint: URL, deviceName: String,
    identity: DeviceSigningIdentity
  ) async throws -> PairingExchangeResponse {
    throw ClientCoreError.invalidResponse("unused")
  }
  func revokeDevice(host: HostRecord, deviceId: String) async throws {}
  func registerPushToken(host: HostRecord, request: PushDeviceRegisterRequest) async throws
    -> PushDeviceView
  {
    throw ClientCoreError.invalidResponse("unused")
  }
}

@Suite("Native group chat")
@MainActor
struct GroupChatPerformanceTests {
  private func fixture(
    _ directory: URL, _ feed: ChatFeed, scopes: [DeviceScope] = [.read, .reply],
    allowed: [String] = []
  ) async throws -> CompanionStore {
    let hosts = HostStore(directoryURL: directory)
    let host = HostRecord(
      hostId: "studio", displayName: "Studio", baseURL: URL(string: "https://example.test")!,
      hostPublicKey: "", deviceId: "test", deviceName: "Phone", scopes: scopes,
      allowedGroups: allowed)
    try await hosts.saveHosts([host])
    return CompanionStore(
      adapter: CompositeClientAdapter(liveAdapter: feed), hostStore: hosts,
      identityStore: DeviceIdentityStore(secretStore: InMemorySecretStore()),
      offlineQueue: OfflineActionQueue(directoryURL: directory),
      adminAuthStore: HostAdminAuthStore(secretStore: InMemorySecretStore()),
      snapshotDirectoryURL: directory, seedDemoIfEmpty: false)
  }

  @Test(
    "Cached group names and messages appear before a slow network reply, with no history prefetch")
  func cacheFirst() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let feed = ChatFeed()
    let store = try await fixture(directory, feed, allowed: ["g0"])
    await feed.hold(true)
    let start = Task { await store.bootstrap() }
    for _ in 0..<200 {
      if await feed.inboxReads > 0 { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(store.chatGroups.map(\.title) == ["Saved 0"])
    #expect(store.lastUpdatedAt == nil)
    #expect(await feed.reads == 0)
    await feed.hold(false)
    await start.value
    let group = try #require(store.chatGroups.first(where: { $0.groupId == "g0" }))
    #expect(group.title == "Live 0")
    await feed.hold(true)
    let open = Task { await store.openGroupChat(group) }
    for _ in 0..<200 {
      if await feed.reads > 0 { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(store.threadMessagesByKey[group.id]?.first?.text == "Saved message")
    let repeated = Task { await store.openGroupChat(group) }
    await feed.hold(false)
    await open.value
    await repeated.value
    #expect(store.threadMessagesByKey[group.id]?.first?.text == "Live message")
    for _ in 0..<5 {
      store.closeGroupChat(group)
      await store.openGroupChat(group)
    }
    #expect(await feed.reads == 1)
    await store.loadGroupContextIfNeeded(hostId: "studio", groupId: "g0", limit: 24, force: true)
    #expect(await feed.reads == 2)
  }

  @Test("Only the visible host and group refresh for messages, and bursts coalesce")
  func scopedEvents() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let feed = ChatFeed()
    let store = try await fixture(directory, feed)
    await store.bootstrap()
    let group = try #require(store.chatGroups.first)
    await store.openGroupChat(group)
    await feed.emit(.messages(hostId: "other", groupId: group.groupId), count: 10)
    await feed.emit(.messages(hostId: "studio", groupId: "unrelated"), count: 10)
    try await Task.sleep(for: .milliseconds(300))
    #expect(await feed.reads == 1)
    #expect(await feed.cacheReads == 1)
    await feed.emit(.messages(hostId: "studio", groupId: group.groupId), count: 20)
    try await Task.sleep(for: .milliseconds(350))
    #expect(await feed.reads == 2)
    store.closeGroupChat(group)
    await feed.emit(.messages(hostId: "studio", groupId: group.groupId))
    try await Task.sleep(for: .milliseconds(270))
    #expect(await feed.reads == 2)
    await store.openGroupChat(group)
    #expect(await feed.reads == 3)
    await feed.emit(.resync)
    try await Task.sleep(for: .milliseconds(320))
    #expect(await feed.reads == 4)
    #expect(await feed.cacheReads == 2)
  }

  @Test("A delayed receipt leaves the next draft intact, including identical text")
  func delayedSend() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let feed = ChatFeed()
    let store = try await fixture(directory, feed)
    await store.bootstrap()
    let key = CompanionStore.groupChatDraftKey(hostId: "studio", groupId: "g0")
    store.saveDraft("same", for: key)
    await feed.hold(true)
    let send = Task {
      await store.sendGroupMessage(
        hostId: "studio", groupId: "g0", recipient: "@foreman", text: "same")
    }
    for _ in 0..<200 {
      if await feed.sent > 0 { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(store.draft(for: key).isEmpty)
    store.editDraft("same", for: key)
    await feed.hold(false)
    #expect(await send.value)
    #expect(store.draft(for: key) == "same")
    await feed.rejectNextSend()
    #expect(
      await !store.sendGroupMessage(
        hostId: "studio", groupId: "g0", recipient: "@foreman", text: "same"))
    #expect(store.draft(for: key) == "same")
    await feed.rejectNextSend()
    #expect(
      await !store.sendGroupMessage(
        hostId: "studio", groupId: "g0", recipient: "@foreman", text: "other"))
    #expect(store.draft(for: key) == "same")
  }

  @Test("Switching through many conversations bounds hot history independently of freshness")
  func boundedHistory() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let feed = ChatFeed()
    let store = try await fixture(directory, feed)
    await store.bootstrap()
    for group in store.chatGroups {
      await store.openGroupChat(group)
      store.closeGroupChat(group)
      await feed.emit(.messages(hostId: group.hostId, groupId: group.groupId))
    }
    #expect(store.threadMessagesByKey.count == 8)
    #expect(store.threadMessagesByKey["studio::g0"] == nil)
    #expect(store.threadMessagesByKey["studio::g9"]?.first?.text == "Live message")
  }

  @Test("Read-only and out-of-scope groups never send, and removing a host clears history")
  func revoke() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let feed = ChatFeed()
    let store = try await fixture(directory, feed, scopes: [.read], allowed: ["g0"])
    await store.bootstrap()
    let group = try #require(store.chatGroups.first(where: { $0.groupId == "g0" }))
    #expect(!store.canChat(in: group))
    #expect(
      await !store.sendGroupMessage(
        hostId: "studio", groupId: "g0", recipient: "@foreman", text: "Demo"))
    #expect(await feed.sent == 0)
    await store.loadGroupContextIfNeeded(hostId: "studio", groupId: "g3", limit: 24)
    #expect(await feed.reads == 0)
    await store.openGroupChat(group)
    #expect(store.threadMessagesByKey[group.id]?.count == 1)
    let host = try #require(store.hosts.first)
    await store.revokeAndRemoveHost(host)
    #expect(store.threadMessagesByKey.isEmpty)
    #expect(store.chatGroups.isEmpty)
  }
}
