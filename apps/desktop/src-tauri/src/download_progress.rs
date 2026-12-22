//! Прогресс скачиваний WebView2 для единой веб-панели «Загрузки» (#1069, #1358).
//!
//! wry отдаёт только `Requested`/`Finished`; процент есть только у
//! `ICoreWebView2DownloadOperation` (`DownloadStarting` → `BytesReceived` /
//! `TotalBytesToReceive`). Поэтому на главный вебвью параллельно ставится
//! свой `DownloadStarting`-обработчик: wry-обработчик (ставится при создании
//! окна) уже выставил `Handled(true)` и путь — наш только читает операцию и
//! подписывается на байты. Старт загрузки регистрирует `transfer_id` в
//! `downloads::notify_started`, сюда приходит только прогресс и уходит в портал
//! событием `download-progress`.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, Url};
use webview2_com::{
    BytesReceivedChangedEventHandler, CoTaskMemPWSTR, DownloadStartingEventHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2DownloadOperation, ICoreWebView2_4},
};
use windows_core::{Interface, PWSTR};

use crate::bridge;
use crate::downloads;

/// Повесить на главное окно обработчик прогресса. Ошибка (нет главного окна,
/// WebView2 не отдал `ICoreWebView2_4`) — лог без падения: карточка просто
/// остаётся с бегущей полоской без процентов.
pub(crate) fn install(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        log::warn!("download-progress: главного окна нет — прогресс без процентов");
        return;
    };
    let app = app.clone();
    let _ = win.with_webview(move |webview| {
        let result = unsafe { attach(&app, &webview) };
        if let Err(error) = result {
            log::warn!("download-progress: обработчик не установлен: {error}");
        }
    });
}

/// Приватная часть установки (WebView2 COM, вызывается на потоке окна).
unsafe fn attach(
    app: &AppHandle,
    webview: &tauri::webview::PlatformWebview,
) -> windows_core::Result<()> {
    let core = webview.controller().CoreWebView2()?;
    let core4: ICoreWebView2_4 = core.cast()?;
    let app = app.clone();
    let handler = DownloadStartingEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else {
            return Ok(());
        };
        // Если on_download уже отменил загрузку — не подписываемся на прогресс (W15-08).
        let mut cancelled = windows_core::BOOL(0);
        if args.Cancel(&mut cancelled).is_ok() && cancelled.as_bool() {
            return Ok(());
        }
        let operation = args.DownloadOperation()?;
        let mut raw = PWSTR::null();
        if operation.Uri(&mut raw).is_err() {
            return Ok(());
        }
        let raw_url = CoTaskMemPWSTR::from(raw).to_string();
        // Нормализуем URI через `Url::parse`, чтобы ключ совпадал с `wry::Url::as_str()`.
        let url = Url::parse(&raw_url)
            .map(|parsed| parsed.to_string())
            .unwrap_or(raw_url);
        let mut total = 0i64;
        if operation.TotalBytesToReceive(&mut total).is_ok()
            && total > 0
            && (total as u64) > downloads::MAX_DOWNLOAD_BYTES
        {
            let _ = args.SetCancel(true);
            downloads::cancel_transfer(&app, &url);
            return Ok(());
        }
        subscribe_progress(app.clone(), operation, url);
        Ok(())
    }));
    let mut token = 0i64;
    core4.add_DownloadStarting(&handler, &mut token)?;
    Ok(())
}

/// Подписка на байты одной загрузки: процент считается из
/// `BytesReceived`/`TotalBytesToReceive`, шлётся только при смене целого
/// процента (для больших файлов — ≤ 100 eval'ов на загрузку). `transfer_id`
/// фиксируется ОДИН раз для этой операции, чтобы параллельные загрузки того же
/// URL не перехватывали чужие тики прогресса.
fn subscribe_progress(app: AppHandle, operation: ICoreWebView2DownloadOperation, url: String) {
    let last = Arc::new(AtomicU8::new(u8::MAX));
    let locked_id = Arc::new(Mutex::new(downloads::active_transfer_id(&url)));
    let handler = BytesReceivedChangedEventHandler::create(Box::new(move |operation, _| {
        if let Some(operation) = operation {
            let mut total = 0i64;
            let mut received = 0i64;
            unsafe {
                let _ = operation.TotalBytesToReceive(&mut total);
                let _ = operation.BytesReceived(&mut received);
            }
            // Контролируем потолок размера и для chunked-потоков без Content-Length (W15-08).
            if (received > 0 && (received as u64) > downloads::MAX_DOWNLOAD_BYTES)
                || (total > 0 && (total as u64) > downloads::MAX_DOWNLOAD_BYTES)
            {
                unsafe {
                    let _ = operation.Cancel();
                }
                downloads::cancel_transfer(&app, &url);
                return Ok(());
            }
            if total > 0 && received >= 0 {
                let percent = ((received as u64 * 100) / total as u64).min(100) as u8;
                if last.swap(percent, Ordering::Relaxed) != percent {
                    let id = {
                        let mut guard = locked_id
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        if guard.is_none() {
                            *guard = downloads::active_transfer_id(&url);
                        }
                        guard.clone()
                    };
                    if let Some(id) = id {
                        bridge::push_to_portal(
                            &app,
                            "download-progress",
                            &serde_json::json!({
                                "id": id,
                                "percent": percent,
                            }),
                        );
                    }
                }
            }
        }
        Ok(())
    }));
    let mut token = 0i64;
    unsafe {
        let _ = operation.add_BytesReceivedChanged(&handler, &mut token);
    }
}
