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

/// 点左上角名称时，页面请求打开主机菜单所用的地址。只触发原生菜单，不向页面返回任何主机信息。
pub(crate) const HOST_MENU_URL: &str = "cccc-shell://hosts";

/// 注入主 WebView 的 macOS 桌面壳融合脚本（幂等、防重、零外部依赖）。
#[cfg(target_os = "macos")]
pub(crate) const MACOS_CHROME_INIT_SCRIPT: &str = r#"
(() => {
  if (window.__ccccMacChromeInstalled) return;
  window.__ccccMacChromeInstalled = true;

  const STYLE_ID = "cccc-macos-desktop-chrome";
  const CSS = `
    /* 4C 菜单关闭自动更新后，网页也不再提醒；本机后台的新版由 4C 自己提醒 */
    :root[data-update-notices="off"] [data-update-card],
    :root[data-shell-updates] [data-update-card="release"] {
      display: none !important;
    }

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

      /* 兼容旧版与底部实例栏：未设置 Connect 时，窄侧栏会隐藏名称的父容器。 */
      :root[data-desktop-shell="macos"] aside.glass-sidebar :is([data-sidebar-header], [data-sidebar-instance-footer]) :has(> [data-host-menu]) {
        display: block;
      }

      /* 箭头留在文字截断区域外，旧版页面的纯文本名称也不会把它挤走。 */
      :root[data-desktop-shell="macos"] aside.glass-sidebar [data-host-menu] {
        position: relative;
        display: block;
        width: fit-content;
        max-width: calc(100% + 6px);
        margin-left: -6px;
        padding: 3px 20px 3px 6px;
        border-radius: 6px;
        cursor: default;
        transition: background-color 120ms ease-out;
      }

      :root[data-desktop-shell="macos"] aside.glass-sidebar [data-host-menu]::after {
        content: "";
        position: absolute;
        right: 8px;
        top: 50%;
        width: 5px;
        height: 5px;
        margin-top: -4px;
        border: solid currentColor;
        border-width: 0 1.25px 1.25px 0;
        transform: rotate(45deg);
        opacity: 0.5;
      }

      :root[data-desktop-shell="macos"] aside.glass-sidebar [data-host-menu]:hover {
        background: var(--glass-tab-bg-hover, rgba(127, 127, 127, 0.14));
      }

      :root[data-desktop-shell="macos"] aside.glass-sidebar [data-host-menu]:focus-visible {
        outline: 2px solid var(--color-border-focus, currentColor);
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
    const brand = document.querySelector("aside.glass-sidebar [data-brand-name]");
    if (brand && !brand.hasAttribute("data-host-menu")) {
      // role 同时让顶栏拖拽避开这里
      brand.setAttribute("data-host-menu", "");
      brand.setAttribute("role", "button");
      brand.setAttribute("tabindex", "0");
      brand.setAttribute("aria-haspopup", "menu");
    }
  }

  const hostMenuTarget = (event) =>
    event.target instanceof Element ? event.target.closest("[data-host-menu]") : null;
  const openHostMenu = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    window.location.href = "cccc-shell://hosts";
  };
  document.addEventListener("click", (event) => {
    if (hostMenuTarget(event)) openHostMenu(event);
  }, true);
  document.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && hostMenuTarget(event)) openHostMenu(event);
  }, true);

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

/// 自定义主机没有 ClientCore 收件箱，沿用 Web 自己的待处理数（包括无人值守时的过滤）。
pub(crate) const CUSTOM_HOST_BADGE_SCRIPT: &str = r#"
(() => {
  const set = navigator.setAppBadge?.bind(navigator);
  const clear = navigator.clearAppBadge?.bind(navigator);
  Object.defineProperties(navigator, {
    setAppBadge: { configurable: true, value: async count => {
      if (Number.isSafeInteger(count) && count >= 0) window.__ccccAppBadge = count;
      return set?.(count);
    }},
    clearAppBadge: { configurable: true, value: async () => {
      window.__ccccAppBadge = 0;
      return clear?.();
    }},
  });
})();
"#;

/// 同步 macOS 窗口标题：单主机保持简洁 `"4C"`，多主机显示 `"4C — <主机名>"`。
pub(crate) fn sync_window_title(window: &tauri::WebviewWindow, host_label: &str, multi_host: bool) {
    let title = if multi_host {
        format!("4C — {host_label}")
    } else {
        "4C".to_owned()
    };
    let _ = window.set_title(&title);
}

/// 多主机切换后在窗口顶部居中短暂浮现 1.2s 克制毛玻璃提示（`pointer-events: none`），
/// 明确告知当前所处主机、防止误发消息，且绝不遮挡顶栏、侧边栏或输入框。
pub(crate) fn show_host_switch_toast(window: &tauri::WebviewWindow, host_label: &str) {
    show_toast(window, &format!("已切换至 {host_label}"), "#10b981");
}

pub(crate) fn show_notice(window: &tauri::WebviewWindow, text: &str) {
    show_toast(window, text, "#10b981");
}

/// 切换失败时仍停在原来的主机，说明原因。
pub(crate) fn show_host_switch_error(window: &tauri::WebviewWindow, reason: &str) {
    show_toast(window, reason, "#f59e0b");
}

fn show_toast(window: &tauri::WebviewWindow, text: &str, dot: &str) {
    let Ok(escaped_label) = serde_json::to_string(text) else {
        return;
    };
    let script = format!(
        r##"(() => {{
  const ID = "cccc-host-switch-toast";
  const label = {escaped_label};
  let el = document.getElementById(ID);
  if (!el) {{
    el = document.createElement("div");
    el.id = ID;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    Object.assign(el.style, {{
      position: "fixed",
      top: "52px",
      left: "50%",
      transform: "translateX(-50%) translateY(-6px)",
      zIndex: "2147483647",
      pointerEvents: "none",
      display: "inline-flex",
      alignItems: "center",
      gap: "7px",
      padding: "6px 14px",
      borderRadius: "9999px",
      fontSize: "12.5px",
      fontWeight: "500",
      letterSpacing: "-0.01em",
      lineHeight: "1.2",
      fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif",
      backdropFilter: "blur(18px) saturate(160%)",
      WebkitBackdropFilter: "blur(18px) saturate(160%)",
      transition: "opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
      opacity: "0",
      whiteSpace: "nowrap",
      maxWidth: "min(360px, 80vw)",
      overflow: "hidden",
      textOverflow: "ellipsis",
    }});
    const dot = document.createElement("span");
    Object.assign(dot.style, {{
      width: "7px",
      height: "7px",
      borderRadius: "9999px",
      background: "#10b981",
      flexShrink: "0",
    }});
    const text = document.createElement("span");
    text.dataset.hostToastText = "1";
    el.appendChild(dot);
    el.appendChild(text);
    (document.body || document.documentElement)?.appendChild(el);
  }}
  const isDark = document.documentElement?.classList.contains("dark")
    || window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  el.style.background = isDark ? "rgba(28, 28, 30, 0.86)" : "rgba(255, 255, 255, 0.90)";
  el.style.color = isDark ? "rgba(244, 244, 245, 0.96)" : "rgba(24, 24, 27, 0.94)";
  el.style.border = isDark ? "1px solid rgba(255, 255, 255, 0.14)" : "1px solid rgba(0, 0, 0, 0.08)";
  el.style.boxShadow = isDark ? "0 8px 24px rgba(0, 0, 0, 0.42)" : "0 8px 24px rgba(0, 0, 0, 0.12)";
  const textNode = el.querySelector("[data-host-toast-text]");
  if (textNode) textNode.textContent = label;
  if (el.firstChild) el.firstChild.style.background = "{dot}";
  clearTimeout(window.__ccccHostToastTimer);
  requestAnimationFrame(() => {{
    el.style.opacity = "1";
    el.style.transform = "translateX(-50%) translateY(0)";
  }});
  window.__ccccHostToastTimer = setTimeout(() => {{
    el.style.opacity = "0";
    el.style.transform = "translateX(-50%) translateY(-4px)";
  }}, 1200);
}})();"##
    );
    let _ = window.eval(script);
}
