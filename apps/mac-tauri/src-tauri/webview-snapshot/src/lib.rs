//! 截取 4C 自己窗口里的网页画面。只读取本应用的 WebView，不需要屏幕录制权限。
//!
//! 主程序禁用 `unsafe`，因此把唯一需要的系统调用单独放在这里。
#![cfg(target_os = "macos")]

use std::cell::Cell;

use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSImageCompressionFactor};
use objc2_foundation::{NSDictionary, NSError, NSNumber, NSString};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
use tauri::WebviewWindow;

/// 截取当前可见内容，编码为 JPEG 后在主线程回调一次。`width` 是输出宽度（点），`None` 为原尺寸。
pub fn capture<F>(window: &WebviewWindow, width: Option<f64>, done: F) -> tauri::Result<()>
where
    F: FnOnce(Option<Vec<u8>>) + Send + 'static,
{
    window.with_webview(move |view| {
        let Some(mtm) = MainThreadMarker::new() else {
            return done(None);
        };
        let done = Cell::new(Some(done));
        let block = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            // SAFETY: WebKit 传入空指针，或在回调期间有效的 NSImage。
            let jpeg = unsafe { image.as_ref() }.and_then(encode);
            if let Some(done) = done.take() {
                done(jpeg);
            }
        });
        // SAFETY: 当前在主线程，Tauri 保证 `inner()` 在本闭包内指向存活的 WKWebView，
        // 配置对象和回调都由 WebKit 自行保留。
        unsafe {
            let webview = &*view.inner().cast::<WKWebView>();
            let config = WKSnapshotConfiguration::new(mtm);
            config.setAfterScreenUpdates(false);
            if let Some(width) = width {
                config.setSnapshotWidth(Some(&NSNumber::new_f64(width)));
            }
            webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
        }
    })
}

fn encode(image: &NSImage) -> Option<Vec<u8>> {
    let bitmap = NSBitmapImageRep::imageRepWithData(&*image.TIFFRepresentation()?)?;
    let quality = NSNumber::new_f64(0.82);
    let value: &AnyObject = &quality;
    // SAFETY: `NSImageCompressionFactor` 是 AppKit 导出的常量，它要求的值类型正是 NSNumber。
    let data = unsafe {
        let options =
            NSDictionary::<NSString, AnyObject>::from_slices(&[NSImageCompressionFactor], &[value]);
        bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &options)
    }?;
    Some(data.to_vec())
}
