#if os(iOS)
import CCCCCompanionCore
import SwiftUI
import UIKit

/// Self-sizing cells can grow after a thumbnail or a code block arrives. UIKit
/// will not follow the bottom when that happens without a new data snapshot.
private final class ChatCollection: UICollectionView {
    var didResize: (() -> Void)?
    private var measured = CGSize.zero
    private var previousBounds = CGSize.zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard measured != contentSize || previousBounds != bounds.size else { return }
        measured = contentSize
        previousBounds = bounds.size
        didResize?()
    }
}

/// Stable ledger IDs keep the same row on screen across merges and receipt updates.
/// Measure only mounted cells. The scroll view owns the keyboard and dynamic heights.
struct NativeMessageTimeline: UIViewRepresentable {
    let store: NativeChatStore
    let composer: NativeComposerState
    let rows: [NativeChatItem]
    let earlier: Bool
    let loadingEarlier: Bool
    let scroll: ChatScroll?
    let highlight: String?
    let submissions: [ChatSubmission]
    let actors: [WorkspaceActor]

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UICollectionView {
        let layout = UICollectionViewCompositionalLayout { _, environment in
            let size = NSCollectionLayoutSize(widthDimension: .fractionalWidth(1), heightDimension: .estimated(92))
            let item = NSCollectionLayoutItem(layoutSize: size)
            let group = NSCollectionLayoutGroup.vertical(layoutSize: size, subitems: [item])
            let section = NSCollectionLayoutSection(group: group)
            let margin = max(12, (environment.container.effectiveContentSize.width - 746) / 2)
            section.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: margin, bottom: 8, trailing: margin)
            return section
        }
        let list = ChatCollection(frame: .zero, collectionViewLayout: layout)
        list.backgroundColor = .clear
        list.alwaysBounceVertical = true
        list.keyboardDismissMode = .interactive
        list.contentInsetAdjustmentBehavior = .never
        list.accessibilityIdentifier = "native.chat.timeline"
        list.delegate = context.coordinator
        context.coordinator.install(on: list)
        return list
    }

    func updateUIView(_ list: UICollectionView, context: Context) {
        context.coordinator.update(self, in: list)
    }

    @MainActor final class Coordinator: NSObject, UICollectionViewDelegate {
        typealias Source = UICollectionViewDiffableDataSource<Int, String>
        private var source: Source?
        private weak var collection: UICollectionView?
        private var parent: NativeMessageTimeline
        private var items: [String: NativeChatItem] = [:]
        private var opened = Set<String>()
        private var lastScroll: UUID?
        private var following = true
        // Keep the event, not its estimated offset, while hosted rows self-size.
        private var focusedID: String?
        private var tracksLayout: Bool { following || focusedID != nil }
        private var paginating = false
        private var didScroll = false
        private var resizing = false
        private var restoring = false
        private var revision = 0
        private let earlierID = "local:earlier"

        init(_ parent: NativeMessageTimeline) { self.parent = parent }

        func install(on list: UICollectionView) {
            collection = list
            (list as? ChatCollection)?.didResize = { [weak self, weak list] in
                guard let self, let list, self.tracksLayout, !self.restoring, !self.resizing,
                      !list.isDragging, !list.isDecelerating, !list.isTracking else { return }
                self.resizing = true
                Task { @MainActor [weak self, weak list] in
                    guard let self else { return }
                    defer { self.resizing = false }
                    guard let list, self.tracksLayout, !self.restoring, !list.isDragging,
                          !list.isDecelerating, !list.isTracking else { return }
                    self.position(nil, follow: self.following, anchor: nil, in: list)
                    self.syncFocusedTail(in: list)
                }
            }
            let registration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
                guard let self else { return }
                cell.contentConfiguration = UIHostingConfiguration { self.content(id) }
                    .margins(.horizontal, 0).margins(.vertical, 5)
                cell.backgroundConfiguration = .clear()
            }
            source = Source(collectionView: list) { collection, index, id in
                collection.dequeueConfiguredReusableCell(using: registration, for: index, item: id)
            }
        }

        @ViewBuilder private func content(_ id: String) -> some View {
            if id == earlierID {
                Button {
                    self.stopFollowing()
                    Task { await self.parent.store.earlier() }
                } label: {
                    if parent.loadingEarlier { ProgressView() }
                    else { Label(chatText("chat.earlier"), systemImage: "chevron.up") }
                }
                .font(.footnote.weight(.medium)).frame(maxWidth: .infinity, minHeight: 42)
                .disabled(parent.loadingEarlier).accessibilityIdentifier("native.chat.earlier")
            } else if let item = items[id] {
                switch item {
                case .message(let m):
                    NativeMessageRow(message: m, store: parent.store, composer: parent.composer, highlighted: parent.highlight == m.id,
                                     maxUserWidth: min(740, collection?.bounds.width ?? 375) * 0.78)
                case .topic(let topic):
                    NativeFoldedChatterRow(topic: topic, store: parent.store, open: opened.contains(topic.id))
                case .more(let topic, let count):
                    Button { self.parent.store.toggle(topic, more: true) } label: {
                        Label(chatText("chat.moreMessages") + " · \(count)", systemImage: "chevron.up")
                    }
                    .font(.footnote).frame(maxWidth: .infinity, minHeight: 36)
                }
            }
        }

        private func visibleAnchor(_ list: UICollectionView) -> (String, CGFloat)? {
            guard let source else { return nil }
            for index in list.indexPathsForVisibleItems.sorted() {
                guard let id = source.itemIdentifier(for: index), id != earlierID,
                      let frame = list.layoutAttributesForItem(at: index)?.frame else { continue }
                return (id, frame.minY - list.contentOffset.y)
            }
            return nil
        }

        func update(_ next: NativeMessageTimeline, in list: UICollectionView) {
            guard let source else { return }
            let previous = parent
            parent = next
            let command = next.scroll?.id != lastScroll ? next.scroll : nil
            let ids = (next.earlier ? [earlierID] : []) + next.rows.map(\.id)
            let old = source.snapshot().itemIdentifiers
            let anchor = visibleAnchor(list)
            let newItems = Dictionary(next.rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let wasOpen = opened
            var nowOpen = Set<String>()
            for (index, row) in next.rows.enumerated() where index + 1 < next.rows.count {
                guard case .topic(let topic) = row else { continue }
                switch next.rows[index + 1] {
                case .more: nowOpen.insert(topic.id)
                case .message(let first) where topic.messages.contains(where: { $0.id == first.id }):
                    nowOpen.insert(topic.id)
                default: break
                }
            }
            let oldIDs = Set(old)
            let rosterChanged = previous.actors != next.actors
            let changed = ids.filter { id in
                guard oldIDs.contains(id) else { return false }
                return items[id] != newItems[id] || id == previous.highlight || id == next.highlight ||
                    (id == earlierID && previous.loadingEarlier != next.loadingEarlier) ||
                    (id.hasPrefix("local:") && previous.submissions.map(\.failed) != next.submissions.map(\.failed)) ||
                    wasOpen.contains(id) != nowOpen.contains(id) || rosterChanged
            }
            guard old != ids || !changed.isEmpty || command != nil else { return }
            let topChanged = old.first(where: { $0 != earlierID }) != ids.first(where: { $0 != earlierID })
            // A tap on "earlier" or an accessibility scroll may not start a pan
            // gesture. Do not let a delayed row resize pull that reader to the tail.
            if next.loadingEarlier || (topChanged && anchor != nil && old.last == ids.last) {
                following = false
            }
            // At the window limit an append also evicts the first row. That
            // rotation must still follow the new tail when the user is at it.
            let follow = command == nil && following && !list.isTracking
            items = newItems
            opened = nowOpen
            lastScroll = next.scroll?.id
            revision += 1
            let ticket = revision
            if case .message(let id) = command?.destination {
                focusedID = id
                following = false
            } else if let id = focusedID,
                      command?.destination == .bottom || next.loadingEarlier || newItems[id] == nil ||
                      (following && id != ids.last) {
                focusedID = nil
            }
            restoring = true
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([0])
            snapshot.appendItems(ids)
            snapshot.reconfigureItems(changed)
            UIView.performWithoutAnimation {
                source.apply(snapshot, animatingDifferences: false)
                list.layoutIfNeeded()
                if topChanged || (!list.isDragging && !list.isDecelerating) {
                    position(command, follow: follow, anchor: anchor, in: list)
                }
            }
            // Hosting cells may report a second height after their first layout.
            Task { @MainActor [weak self, weak list] in
                await Task.yield()
                guard let self, self.revision == ticket else { return }
                self.restoring = false
                guard let list, !list.isDragging, !list.isDecelerating, !list.isTracking else { return }
                list.layoutIfNeeded()
                self.position(command, follow: follow, anchor: anchor, in: list)
                self.syncFocusedTail(in: list)
            }
        }

        // A deep link can land on the final message. Hide the floating return
        // button only once the end really is visible, after self-sizing.
        private func syncFocusedTail(in list: UICollectionView) {
            guard let focusedID, focusedID == parent.rows.last?.id, !parent.store.hasLater,
                  list.bounds.height > 0 else { return }
            let gap = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.maxY
            following = gap < 1
            if parent.store.atBottom != following { parent.store.atBottom = following }
            if following && parent.store.unseen > 0 { parent.store.unseen = 0 }
        }

        private func position(_ command: ChatScroll?, follow: Bool, anchor: (String, CGFloat)?, in list: UICollectionView) {
            guard let source, list.bounds.height > 0 else { return }
            let height = list.bounds.height
            let end = max(0, list.contentSize.height - height + list.adjustedContentInset.bottom)
            let requested: CGFloat
            if let focusedID, let index = source.indexPath(for: focusedID),
               let frame = list.layoutAttributesForItem(at: index)?.frame {
                // Center a short reply. Start a long one at its heading.
                requested = frame.minY - max(8, (height - frame.height) / 2)
            } else if command?.destination == .bottom || follow {
                requested = end
                following = true
            } else if let (id, offset) = anchor, let index = source.indexPath(for: id),
                      let attr = list.layoutAttributesForItem(at: index) {
                requested = attr.frame.minY - offset
            } else { return }
            let y = min(end, max(0, requested))
            if abs(y - list.contentOffset.y) > 0.5 {
                list.setContentOffset(CGPoint(x: 0, y: y), animated: false)
            }
        }

        private func stopFollowing() {
            revision += 1
            restoring = false
            focusedID = nil
            following = false
            if parent.store.atBottom { parent.store.atBottom = false }
        }

        func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
            didScroll = true
            stopFollowing()
        }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            stopFollowing()
            return true
        }

        func scrollViewDidScrollToTop(_ scrollView: UIScrollView) {
            stopFollowing()
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard didScroll, scrollView.isDragging || scrollView.isDecelerating else { return }
            let gap = scrollView.contentSize.height - scrollView.bounds.height - scrollView.contentOffset.y
            following = gap < 65
            if parent.store.atBottom != following {
                parent.store.atBottom = following
                if following && !parent.store.hasLater { parent.store.unseen = 0 }
            }
            guard !paginating else { return }
            if scrollView.contentOffset.y < 100 && parent.earlier && !parent.loadingEarlier {
                paginating = true
                Task { [weak self] in
                    await self?.parent.store.earlier()
                    self?.paginating = false
                }
            } else if gap < 96 && parent.store.hasLater {
                paginating = true
                Task { [weak self] in
                    await self?.parent.store.newer()
                    self?.paginating = false
                }
            }
        }
    }
}
#endif
