import Foundation

/// 审批行左右滑动动作语义：右滑允许、左滑拒绝。
public enum ApprovalSwipeAction: String, Sendable, Equatable {
    case approve
    case deny
}

/// 滑动手势轴向锁，防止横向滑动误吞纵向 `ScrollView` 滚动。
public enum ApprovalSwipeAxisLock: Sendable, Equatable {
    case undecided
    case horizontal
    case vertical
}

/// 审批行松手后的结算结果。
public enum ApprovalSwipeResolution: Sendable, Equatable {
    case collapsed
    case revealed(ApprovalSwipeAction, restingOffset: Double)
    case committed(ApprovalSwipeAction)
}

/// 审批行两段阈值左右滑状态机（纯函数，无 UIKit 依赖，便于全平台单元测试）：
/// - 右滑（`offset > 0`）露出绿色「允许」，左滑（`offset < 0`）露出红色「拒绝」；
/// - 轻滑超过 `revealThreshold`（48pt）未达 `commitThreshold`（118pt）松手时停靠在 `±88pt` 露出确认按钮；
/// - 滑过 `commitThreshold`（118pt）触发清脆触觉反馈，松手直接提交；若松手前滑回阈值内则取消激活态不触发。
public enum ApprovalSwipeStateMachine {
    public static let revealWidth: Double = 88.0
    public static let revealThreshold: Double = 48.0
    public static let commitThreshold: Double = 118.0
    public static let maxOffset: Double = 168.0

    /// 方向门控：只有明确偏向水平（`|tx| >= max(12, |ty| * 1.35)`）才锁入横向滑动，正常上下滚动 100% 放行。
    public static func resolveAxisLock(
        translationWidth tx: Double,
        translationHeight ty: Double
    ) -> ApprovalSwipeAxisLock {
        let absX = abs(tx)
        let absY = abs(ty)
        if absX < 10.0 && absY < 10.0 {
            return .undecided
        }
        if absX >= max(12.0, absY * 1.35) {
            return .horizontal
        }
        return .vertical
    }

    /// 计算带橡皮筋阻尼的跟手位移：阈值内 1:1 跟手，超过提交阈值后施加柔和阻尼并限制最大偏移。
    public static func dampedOffset(baseOffset: Double, translationX: Double) -> Double {
        let raw = baseOffset + translationX
        let magnitude = abs(raw)
        let sign = raw >= 0 ? 1.0 : -1.0
        if magnitude <= commitThreshold {
            return raw
        }
        let excess = magnitude - commitThreshold
        let damped = min(maxOffset, commitThreshold + excess * 0.35)
        return sign * damped
    }

    /// 判断当前位移是否已跨过直接提交阈值（用于驱动触觉反馈边沿检测与图标/文案强调态）。
    public static func activeCommitAction(for offset: Double) -> ApprovalSwipeAction? {
        if offset >= commitThreshold {
            return .approve
        }
        if offset <= -commitThreshold {
            return .deny
        }
        return nil
    }

    /// 松手时根据当前位移结算最终状态：回弹收起 / 停靠露出按钮 / 立即提交。
    public static func resolveEnd(offset: Double) -> ApprovalSwipeResolution {
        if let committed = activeCommitAction(for: offset) {
            return .committed(committed)
        }
        if offset >= revealThreshold {
            return .revealed(.approve, restingOffset: revealWidth)
        }
        if offset <= -revealThreshold {
            return .revealed(.deny, restingOffset: -revealWidth)
        }
        return .collapsed
    }
}
