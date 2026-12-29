import Foundation

/// 一台主机的网页是否已经画出首屏。未就绪时原生界面盖着占位，就绪后淡出。
///
/// 就绪信号有两种：网页主动通知，或加载结束一段时间后的兜底（旧版主机不会通知）。
/// 每次开始加载都换一个编号，上一次加载留下的兜底不会误揭开新页面。
public struct WebWorkspacePaintGate: Sendable, Equatable {
    /// 加载结束后，再等这么久仍没有通知就直接揭开。
    public static let finishFallback: Duration = .milliseconds(350)
    /// 内容已到达但迟迟没有加载结束时的上限，避免一直盖着可用的页面。
    public static let commitFallback: Duration = .seconds(8)
    /// 占位停留这么久后，提示仍在连接。
    public static let slowNotice: Duration = .seconds(3)

    private static let terminationWindow: TimeInterval = 60
    private static let maxReloadsInWindow = 3

    public private(set) var isReady = false
    public private(set) var navigation = 0
    private var terminations: [Date] = []

    public init() {}

    public mutating func navigationStarted() {
        navigation += 1
    }

    /// 返回状态是否真的变了。
    @discardableResult
    public mutating func markReady() -> Bool {
        guard !isReady else { return false }
        isReady = true
        return true
    }

    @discardableResult
    public mutating func fallbackElapsed(for navigation: Int) -> Bool {
        guard navigation == self.navigation else { return false }
        return markReady()
    }

    /// 网页进程被系统回收。返回是否应自动重载；短时间内反复被回收时返回 `false`，改由用户重试。
    public mutating func processTerminated(at date: Date = Date()) -> Bool {
        isReady = false
        navigation += 1
        terminations.removeAll { date.timeIntervalSince($0) > Self.terminationWindow }
        terminations.append(date)
        return terminations.count <= Self.maxReloadsInWindow
    }
}
