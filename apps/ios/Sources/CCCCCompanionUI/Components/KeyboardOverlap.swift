import SwiftUI

#if os(iOS)
import UIKit
#endif

/// 系统负责输入栏避让，底部胶囊只需知道键盘是否贴在窗口底边。
@MainActor
@Observable
final class KeyboardOverlap {
    private(set) var isVisible = false

    #if os(iOS)
    @ObservationIgnored private var observer: (any NSObjectProtocol)?

    func start() {
        guard observer == nil else { return }
        // 不经过队列，赶在键盘动画开始之前更新
        observer = NotificationCenter.default.addObserver(
            forName: UIResponder.keyboardWillChangeFrameNotification,
            object: nil,
            queue: nil
        ) { [weak self] notification in
            guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            MainActor.assumeIsolated {
                self?.update(endFrame: frame)
            }
        }
    }

    private func update(endFrame: CGRect) {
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

        isVisible = overlap > 0
    }
    #else
    func start() {}
    #endif
}
