//! 全局唤醒快捷键注册（默认 `CommandOrControl+Shift+C`）。
//!
//! 若快捷键与其他应用冲突，记录错误并降级，不阻塞桌面壳启动。

use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 注册全局唤醒快捷键：按下时交由调用方切换当前活跃主机窗口的显示/隐藏状态。
pub fn register_wake_shortcut<F>(
    app: &AppHandle,
    shortcut_str: &str,
    on_trigger: F,
) -> Result<(), String>
where
    F: Fn(&AppHandle) + Send + Sync + 'static,
{
    let shortcut = shortcut_str.trim();
    if shortcut.is_empty() {
        return Ok(());
    }

    app.global_shortcut()
        .on_shortcut(shortcut, move |app_handle, _shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            on_trigger(app_handle);
        })
        .map_err(|err| format!("注册全局快捷键 `{shortcut}` 失败: {err}"))
}
