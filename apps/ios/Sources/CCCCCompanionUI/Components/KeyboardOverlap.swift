import SwiftUI

#if os(iOS)
import UIKit
#endif

/// 键盘在底部安全区之上盖住的高度，供网页所在的页面让位。
///
/// 系统的键盘避让会带着动画压缩 `WKWebView`，而网页来不及同步重排，内容会先掉下去再弹回来。
/// 这里一次到位地改高度：弹出时等键盘盖住底部再收，收起时立即放开，变化都藏在键盘后面。
@MainActor
@Observable
final class KeyboardOverlap {
    private(set) var isVisible = false
    private(set) var height: CGFloat = 0

    #if os(iOS)
    @ObservationIgnored private var observer: (any NSObjectProtocol)?
    @ObservationIgnored private var pendingShow: Task<Void, Never>?

    func start() {
        guard observer == nil else { return }
        // 不经过队列，赶在键盘动画开始之前更新
        observer = NotificationCenter.default.addObserver(
            forName: UIResponder.keyboardWillChangeFrameNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
            MainActor.assumeIsolated {
                self?.update(endFrame: frame, duration: duration)
            }
        }
    }

    private func update(endFrame: CGRect, duration: Double) {
        let window = UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }
            .first
        guard let window else { return }
        let frame = window.convert(endFrame, from: window.screen.coordinateSpace)
        // iPad 的浮动键盘不贴底边，不需要让位
        let isAttachedToBottom = frame.maxY >= window.bounds.maxY - 1
        let overlap = isAttachedToBottom
            ? max(0, window.bounds.maxY - window.safeAreaInsets.bottom - frame.minY)
            : 0

        pendingShow?.cancel()
        isVisible = overlap > 0
        guard height == 0, overlap > 0, duration > 0 else {
            apply(overlap)
            return
        }
        pendingShow = Task { [weak self] in
            try? await Task.sleep(for: .seconds(duration * 0.6))
            guard !Task.isCancelled else { return }
            self?.apply(overlap)
        }
    }

    private func apply(_ overlap: CGFloat) {
        guard overlap != height else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { height = overlap }
    }
    #else
    func start() {}
    #endif
}
