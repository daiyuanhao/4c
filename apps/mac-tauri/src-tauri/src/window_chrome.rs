//! macOS 沉浸式标题栏（Overlay Titlebar）与 Web UI 顶栏融合。
//!
//! 职责：
//! - 统一将红黄绿交通灯垂直居中到 44px 桌面顶栏；
//! - 向 WebView 注入轻量壳级引导脚本，确保无论连接本机未重启 daemon 还是远端 Host，
//!   都能实现左侧通顶、44px 顶栏齐平、折叠态防遮挡、全屏自动收回留白以及顶栏无缝拖拽。

#[cfg(target_os = "macos")]
pub(crate) const TRAFFIC_LIGHT_X: f64 = 14.0;
/// tao 中 `title_bar_frame_height = close_button_height(16) + y`，
/// 按钮距 container 底边约 6pt；实测 y=22 时圆心在 19.5pt，调至 y=24 使圆心精准落于 44px 顶栏中线（21.5pt）。
#[cfg(target_os = "macos")]
pub(crate) const TRAFFIC_LIGHT_Y: f64 = 24.0;

/// 注入主 WebView 的 macOS 桌面壳融合脚本（幂等、防重、零外部依赖）。
#[cfg(target_os = "macos")]
pub(crate) const MACOS_CHROME_INIT_SCRIPT: &str = r#"
(() => {
  if (window.__ccccMacChromeInstalled) return;
  window.__ccccMacChromeInstalled = true;

  const STYLE_ID = "cccc-macos-desktop-chrome";
  const CSS = `
    @media (min-width: 768px) {
      /* 桌面顶栏统一 44px，消除左右分栏底部横线错位 */
      :root[data-desktop-shell="macos"] aside.glass-sidebar > div:first-child,
      :root[data-desktop-shell="macos"] [data-sidebar-header],
      :root[data-desktop-shell="macos"] [data-app-header],
      :root[data-desktop-shell="macos"] [data-chet-header],
      :root[data-desktop-shell="macos"] header[class*="chet-header"],
      :root[data-desktop-shell="macos"] [data-pending-inbox-header],
      :root[data-desktop-shell="macos"] [data-pending-inbox] > div:first-child {
        height: 44px !important;
        min-height: 44px !important;
        user-select: none;
        -webkit-user-select: none;
      }

      /* 非全屏展开态：左侧留出红黄绿安全区（绿灯右缘 ~73px + 15px 留白 = 88px，与左边距 14.5px 对称） */
      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar > div:first-child,
      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) [data-sidebar-header] {
        padding-left: 88px !important;
      }

      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar > div:first-child [data-sidebar-brand-logo],
      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar > div:first-child > div > div:first-child > div:first-child:has(img) {
        display: none !important;
      }

      :root[data-desktop-shell="macos"] aside.glass-sidebar [data-brand-name] {
        font-size: 13px !important;
        letter-spacing: -0.02em;
      }

      /* 折叠态宽度扩至 86px（左右各约 14px 呼吸留白），红黄绿稳居中不越过竖线 */
      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar[class*="w-[60px]"] {
        width: 86px !important;
      }

      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar[class*="w-[60px]"] > div:first-child {
        padding-left: 0 !important;
        padding-right: 0 !important;
      }

      :root[data-desktop-shell="macos"]:not([data-desktop-fullscreen="true"]) aside.glass-sidebar[class*="w-[60px]"] > div:first-child > * {
        visibility: hidden;
        pointer-events: none;
      }

      /* 底部状态栏增加左右内边距，避开 macOS 窗口底部圆角 */
      :root[data-desktop-shell="macos"] [data-app-status-bar] {
        padding-left: 14px !important;
        padding-right: 14px !important;
      }
    }
  `;

  const DRAG_SELECTORS = [
    "aside.glass-sidebar > div:first-child",
    "[data-sidebar-header]",
    "[data-app-header]",
    "[data-chet-header]",
    'header[class*="chet-header"]',
    "[data-pending-inbox-header]",
    "[data-pending-inbox] > div:first-child",
  ].join(",");

  function ensureShellChrome() {
    const root = document.documentElement;
    if (!root) return;
    if (root.dataset.desktopShell !== "macos") {
      root.dataset.desktopShell = "macos";
    }
    if (!document.getElementById(STYLE_ID) && document.head) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    const nodes = document.querySelectorAll(DRAG_SELECTORS);
    for (const node of nodes) {
      if (node.getAttribute("data-tauri-drag-region") !== "deep") {
        node.setAttribute("data-tauri-drag-region", "deep");
      }
    }
  }

  let scheduled = false;
  function scheduleSync() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensureShellChrome();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureShellChrome, { once: true });
  } else {
    ensureShellChrome();
  }

  const observer = new MutationObserver(scheduleSync);
  const startObserve = () => {
    ensureShellChrome();
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  };
  if (document.documentElement) {
    startObserve();
  } else {
    document.addEventListener("DOMContentLoaded", startObserve, { once: true });
  }
})();
"#;

/// 同步当前窗口全屏状态到 WebView，退出全屏时自动恢复交通灯安全区。
#[cfg(target_os = "macos")]
pub(crate) fn sync_fullscreen_attr(window: &tauri::WebviewWindow, is_fullscreen: bool) {
    let val = if is_fullscreen { "true" } else { "false" };
    let _ = window.eval(format!(
        "document.documentElement && (document.documentElement.dataset.desktopFullscreen = '{val}');"
    ));
}
