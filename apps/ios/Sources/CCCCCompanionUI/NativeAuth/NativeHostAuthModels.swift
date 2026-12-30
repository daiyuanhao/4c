import CCCCCompanionCore
import Foundation

// MARK: - Native Host Auth Models & Contract

/// 当前设备在目标主机上的原生访问权限级别。
public enum NativeHostAuthRole: Sendable, Hashable {
    /// 管理员权限：可管理工作组、成员与设置。
    case admin
    /// 受限成员权限：仅可访问被授权的部分工作组。
    case scoped(groupCount: Int)
    /// 只读浏览权限。
    case readOnly
    /// A local login is present, but the host has not confirmed its permissions yet.
    case saved
    /// 尚未登录或登录已失效。
    case signedOut

    public var isSignedIn: Bool {
        self != .signedOut
    }
}

/// 目标主机当前原生会话快照（供状态卡展示，不含明文密钥）。
public struct NativeHostAuthSession: Sendable, Equatable {
    public var host: HostRecord
    public var role: NativeHostAuthRole
    public var userId: String?
    /// 仅保存脱敏后的凭证标识（例如 `••••a8f2`），绝不放明文 Token。
    public var tokenIdMasked: String?
    public var principalKind: String?
    public var bootstrapRequired: Bool

    public init(
        host: HostRecord,
        role: NativeHostAuthRole,
        userId: String? = nil,
        tokenIdMasked: String? = nil,
        principalKind: String? = nil,
        bootstrapRequired: Bool = false
    ) {
        self.host = host
        self.role = role
        self.userId = userId
        self.tokenIdMasked = tokenIdMasked
        self.principalKind = principalKind
        self.bootstrapRequired = bootstrapRequired
    }

    /// 按 M1 `WorkspaceSession`（`isAdmin / authenticated / authRequired`）三元组快速构建权限快照。
    public static func fromWorkspaceFlags(
        host: HostRecord,
        isAdmin: Bool,
        authenticated: Bool,
        authRequired: Bool,
        userId: String? = nil,
        tokenIdMasked: String? = nil
    ) -> Self {
        let role: NativeHostAuthRole
        if isAdmin {
            role = .admin
        } else if authenticated {
            role = host.allowedGroups.isEmpty ? .readOnly : .scoped(groupCount: host.allowedGroups.count)
        } else {
            role = authRequired ? .signedOut : .readOnly
        }
        return Self(
            host: host,
            role: role,
            userId: userId,
            tokenIdMasked: tokenIdMasked
        )
    }
}

/// 解析后的登录输入，与 M1 `NativeWorkspaceClient` 的 `exchange(code:)` / `login(token:)` 1:1 对应。
public enum NativeHostAuthCredential: Sendable, Equatable {
    /// 已校验同源并提取出 `code` 的一次性登录码（直接传入 `client.exchange(code:)`）。
    case exchangeCode(String, sourceURL: URL?)
    /// 直接提供的 Access Token（直接传入 `client.login(token:)`）。
    case accessToken(String)
    case cookie(String)
}

/// 输入校验错误（仅包含人话提示，绝不回显用户输入的敏感凭据）。
public enum NativeHostAuthInputError: Error, Sendable, Equatable {
    case empty
    case hostMismatch(expectedHost: String)
    case invalidFormat

    public func localizedMessage(language: CompanionLanguage? = nil) -> String {
        switch self {
        case .empty:
            return NativeAuthCopy.t(.errorEmpty, language: language)
        case .hostMismatch(let expected):
            return NativeAuthCopy.hostMismatch(expected: expected, language: language)
        case .invalidFormat:
            return NativeAuthCopy.t(.errorInvalid, language: language)
        }
    }
}

/// 纯值解析器：识别扫码或粘贴的登录链接与访问令牌，并强制做同源防护。
public enum NativeHostAuthInputParser {
    public static func parse(
        _ raw: String,
        expectedHost: HostRecord
    ) -> Result<NativeHostAuthCredential, NativeHostAuthInputError> {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .failure(.empty)
        }

        if ["Cookie:", "cccc_access_", "__Host-cccc_access_"].contains(where: trimmed.hasPrefix) {
            return .success(.cookie(trimmed))
        }

        // 1. 若是 URL，校验同源并识别 `/web_access/exchange?code=...`
        if trimmed.contains("://") {
            guard let url = HostRecord.validatedWebLoginURL(from: trimmed) else {
                return .failure(.invalidFormat)
            }
            guard expectedHost.isSameOrigin(as: url) else {
                return .failure(.hostMismatch(expectedHost: expectedHost.displayName))
            }
            if let code = extractExchangeCode(from: url) {
                return .success(.exchangeCode(code, sourceURL: url))
            }
            if let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
               let token = query.first(where: { $0.name == "token" || $0.name == "access_token" })?.value?
                   .trimmingCharacters(in: .whitespacesAndNewlines),
               !token.isEmpty
            {
                return .success(.accessToken(token))
            }
            return .failure(.invalidFormat)
        }

        // 2. 非 URL：去掉误复制的 `Bearer ` 前缀，校验无内部空白且长度合理
        let stripped: String
        if trimmed.lowercased().hasPrefix("bearer ") {
            stripped = String(trimmed.dropFirst(7)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            stripped = trimmed
        }

        guard stripped.count >= 8,
              stripped.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
        else {
            return .failure(.invalidFormat)
        }

        return .success(.accessToken(stripped))
    }

    private static func extractExchangeCode(from url: URL) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.path.lowercased().contains("/web_access/exchange"),
              let code = components.queryItems?.first(where: { $0.name == "code" })?.value?
                  .trimmingCharacters(in: .whitespacesAndNewlines),
              !code.isEmpty
        else {
            return nil
        }
        return code
    }
}

/// 原生主机认证异步操作回调（由 M1/M2 网络层注入，保持 UI 与网络解耦）。
public struct NativeHostAuthHandlers: Sendable {
    public var onSubmit: @Sendable (NativeHostAuthCredential) async throws -> NativeHostAuthSession
    public var onRefresh: (@Sendable () async throws -> NativeHostAuthSession)?
    public var onSignOut: (@Sendable () async throws -> NativeHostAuthSession)?

    public init(
        onSubmit: @escaping @Sendable (NativeHostAuthCredential) async throws -> NativeHostAuthSession,
        onRefresh: (@Sendable () async throws -> NativeHostAuthSession)? = nil,
        onSignOut: (@Sendable () async throws -> NativeHostAuthSession)? = nil
    ) {
        self.onSubmit = onSubmit
        self.onRefresh = onRefresh
        self.onSignOut = onSignOut
    }
}

// MARK: - Trilingual Natural Copy (Zero Shared File Modification)

enum NativeAuthCopy {
    enum Key {
        case sheetTitle, done, cancel
        case roleAdmin, roleReadOnly, roleSignedOut
        case summaryAdmin, summaryReadOnly, signedOutSummary, bootstrapHint
        case accountLabel, credentialLabel
        case refreshStatus, signOutAction, signOutConfirmTitle, signOutConfirmMessage, signedOutDone
        case signInTitle, switchAccessTitle, entrySubtitle
        case modeScan, modePaste
        case scanHint, verifying
        case cameraPromptTitle, cameraPromptMessage, cameraAllowButton
        case cameraDeniedTitle, cameraDeniedMessage, openSettingsButton
        case inputPlaceholder, pasteFromClipboard, clearInput, submitButton, pasteHint
        case showToken, hideToken, clipboardEmpty, signInSuccess
        case errorEmpty, errorInvalid
    }

    static func t(_ key: Key, language: CompanionLanguage? = nil) -> String {
        switch (language ?? CompanionLanguagePreference.current()).resolved {
        case .zhHans: return zhHans(key)
        case .ja: return ja(key)
        case .en: return en(key)
        }
    }

    static func hostMismatch(expected: String, language: CompanionLanguage? = nil) -> String {
        switch (language ?? CompanionLanguagePreference.current()).resolved {
        case .zhHans: return "这个登录码属于另一台主机，当前页面用于登录「\(expected)」。"
        case .ja: return "このログインコードは別のホスト用です。現在は「\(expected)」へのサインイン画面です。"
        case .en: return "This login link belongs to another host. You are signing in to \(expected)."
        }
    }

    static func scopedRole(count: Int, language: CompanionLanguage? = nil) -> String {
        switch (language ?? CompanionLanguagePreference.current()).resolved {
        case .zhHans: return count > 0 ? "已授权 \(count) 个工作组" : "部分权限"
        case .ja: return count > 0 ? "\(count) 件のグループ" : "限定権限"
        case .en: return count > 0 ? "\(count) groups" : "Scoped access"
        }
    }

    static func scopedSummary(count: Int, language: CompanionLanguage? = nil) -> String {
        switch (language ?? CompanionLanguagePreference.current()).resolved {
        case .zhHans:
            return count > 0
                ? "当前令牌可访问 \(count) 个指定工作组；如需管理整台主机，可扫描管理员登录码升级。"
                : "当前令牌仅开放部分工作组；如需完整管理权限，可扫描管理员登录码。"
        case .ja:
            return count > 0
                ? "現在のトークンで \(count) 件のグループにアクセスできます。ホスト全体を管理するには管理者コードでサインインしてください。"
                : "一部のグループのみ利用可能です。全体管理には管理者コードが必要です。"
        case .en:
            return count > 0
                ? "This token covers \(count) allowed groups. Scan an admin login QR code to manage the whole host."
                : "This token grants access to selected groups. Scan an admin login QR code for full control."
        }
    }

    private static func zhHans(_ key: Key) -> String {
        switch key {
        case .sheetTitle: return "主机权限"
        case .done: return "完成"
        case .cancel: return "取消"
        case .roleAdmin: return "管理员"
        case .roleReadOnly: return "只读"
        case .roleSignedOut: return "未登录"
        case .summaryAdmin: return "你已获得这台主机的完整管理权限，可操作工作组、成员与 Chet。"
        case .summaryReadOnly: return "当前仅能查看内容；扫描或粘贴管理员令牌后即可操作。"
        case .signedOutSummary: return "登录后即可管理这台主机上的工作组与成员。"
        case .bootstrapHint: return "这台主机尚未设置管理员令牌，请先在电脑端创建后再登录。"
        case .accountLabel: return "身份"
        case .credentialLabel: return "当前凭证"
        case .refreshStatus: return "刷新状态"
        case .signOutAction: return "退出登录"
        case .signOutConfirmTitle: return "退出当前主机登录？"
        case .signOutConfirmMessage: return "退出后会清除这台设备上的访问会话，之后可随时重新扫码登录。"
        case .signedOutDone: return "已退出登录。"
        case .signInTitle: return "登录这台主机"
        case .switchAccessTitle: return "更新或切换权限"
        case .entrySubtitle: return "使用这台主机的一次性登录链接或管理员令牌。"
        case .modeScan: return "扫码登录"
        case .modePaste: return "粘贴令牌"
        case .scanHint: return "对准电脑屏幕上的登录二维码，识别后会自动完成验证。"
        case .verifying: return "正在验证…"
        case .cameraPromptTitle: return "需要相机权限"
        case .cameraPromptMessage: return "用于扫描电脑端 CCCC 显示的登录二维码。"
        case .cameraAllowButton: return "允许使用相机"
        case .cameraDeniedTitle: return "相机权限未开启"
        case .cameraDeniedMessage: return "可在系统设置中开启相机权限，或直接切换到「粘贴令牌」。"
        case .openSettingsButton: return "前往系统设置"
        case .inputPlaceholder: return "粘贴访问令牌或登录链接"
        case .pasteFromClipboard: return "从剪贴板粘贴"
        case .clearInput: return "清空"
        case .submitButton: return "确认登录"
        case .pasteHint: return "令牌仅保存在本机安全钥匙串中，不会以明文记录。"
        case .showToken: return "显示内容"
        case .hideToken: return "隐藏内容"
        case .clipboardEmpty: return "剪贴板里没有可用文字。"
        case .signInSuccess: return "登录成功，权限已生效。"
        case .errorEmpty: return "请先粘贴访问令牌或登录链接。"
        case .errorInvalid: return "无法识别这段内容，请确认复制的是完整的登录链接或访问令牌。"
        }
    }

    private static func ja(_ key: Key) -> String {
        switch key {
        case .sheetTitle: return "ホスト権限"
        case .done: return "完了"
        case .cancel: return "キャンセル"
        case .roleAdmin: return "管理者"
        case .roleReadOnly: return "閲覧のみ"
        case .roleSignedOut: return "未サインイン"
        case .summaryAdmin: return "このホストの管理者権限が有効です。グループや Chet を操作できます。"
        case .summaryReadOnly: return "現在は閲覧のみです。管理者トークンでサインインすると操作できます。"
        case .signedOutSummary: return "サインインすると、このホストのグループとメンバーを管理できます。"
        case .bootstrapHint: return "このホストにはまだ管理者トークンがありません。先に PC 側で作成してください。"
        case .accountLabel: return "アカウント"
        case .credentialLabel: return "トークン"
        case .refreshStatus: return "状態を更新"
        case .signOutAction: return "サインアウト"
        case .signOutConfirmTitle: return "サインアウトしますか？"
        case .signOutConfirmMessage: return "この端末のホストセッションを削除します。いつでも再サインインできます。"
        case .signedOutDone: return "サインアウトしました。"
        case .signInTitle: return "このホストにサインイン"
        case .switchAccessTitle: return "権限を更新・切り替え"
        case .entrySubtitle: return "このホストのワンタイムログインリンクか管理者トークンを使用してください。"
        case .modeScan: return "QR スキャン"
        case .modePaste: return "トークン貼付"
        case .scanHint: return "PC 画面のログイン QR コードを枠内に合わせると自動で認証します。"
        case .verifying: return "確認中…"
        case .cameraPromptTitle: return "カメラへのアクセスが必要です"
        case .cameraPromptMessage: return "PC 版 CCCC のログイン QR コードを読み取るために使用します。"
        case .cameraAllowButton: return "カメラを許可"
        case .cameraDeniedTitle: return "カメラがオフになっています"
        case .cameraDeniedMessage: return "設定アプリでカメラを許可するか、「トークン貼付」からサインインしてください。"
        case .openSettingsButton: return "設定を開く"
        case .inputPlaceholder: return "アクセストークンまたはログインリンク"
        case .pasteFromClipboard: return "クリップボードから貼付"
        case .clearInput: return "クリア"
        case .submitButton: return "サインイン"
        case .pasteHint: return "トークンはこの端末のキーチェーンに安全に保管されます。"
        case .showToken: return "表示"
        case .hideToken: return "隠す"
        case .clipboardEmpty: return "クリップボードにテキストがありません。"
        case .signInSuccess: return "サインインしました。"
        case .errorEmpty: return "アクセストークンまたはログインリンクを入力してください。"
        case .errorInvalid: return "形式を認識できませんでした。ログインリンクまたはトークン全体を確認してください。"
        }
    }

    private static func en(_ key: Key) -> String {
        switch key {
        case .sheetTitle: return "Host access"
        case .done: return "Done"
        case .cancel: return "Cancel"
        case .roleAdmin: return "Admin"
        case .roleReadOnly: return "Read-only"
        case .roleSignedOut: return "Signed out"
        case .summaryAdmin: return "You have full admin access on this host for groups, members, and Chet."
        case .summaryReadOnly: return "You can browse this host in read-only mode. Sign in with an admin token to make changes."
        case .signedOutSummary: return "Sign in to manage groups and members on this host."
        case .bootstrapHint: return "No admin token exists on this host yet. Create one on your computer first."
        case .accountLabel: return "Account"
        case .credentialLabel: return "Credential"
        case .refreshStatus: return "Refresh"
        case .signOutAction: return "Sign out"
        case .signOutConfirmTitle: return "Sign out of this host?"
        case .signOutConfirmMessage: return "This removes the active session on this device. You can sign back in anytime."
        case .signedOutDone: return "Signed out."
        case .signInTitle: return "Sign in to this host"
        case .switchAccessTitle: return "Update or switch access"
        case .entrySubtitle: return "Use a one-time sign-in link or an administrator token for this host."
        case .modeScan: return "Scan QR"
        case .modePaste: return "Paste token"
        case .scanHint: return "Point your camera at the login QR code on your computer to sign in automatically."
        case .verifying: return "Verifying…"
        case .cameraPromptTitle: return "Camera access needed"
        case .cameraPromptMessage: return "Used to scan the one-time login QR code shown in CCCC on your computer."
        case .cameraAllowButton: return "Allow camera"
        case .cameraDeniedTitle: return "Camera access is off"
        case .cameraDeniedMessage: return "Enable camera access in Settings, or switch to Paste token instead."
        case .openSettingsButton: return "Open Settings"
        case .inputPlaceholder: return "Paste access token or login link"
        case .pasteFromClipboard: return "Paste from clipboard"
        case .clearInput: return "Clear"
        case .submitButton: return "Sign in"
        case .pasteHint: return "Your token is stored securely in this device's Keychain."
        case .showToken: return "Show"
        case .hideToken: return "Hide"
        case .clipboardEmpty: return "Clipboard has no text to paste."
        case .signInSuccess: return "Signed in. Your new host access is active."
        case .errorEmpty: return "Paste an access token or login link first."
        case .errorInvalid: return "Couldn't recognize that link or token. Check that you copied it completely."
        }
    }
}
