//! Windows/WebView2-слой диагностики оболочки (#1577):
//! - однократная обезличенная сводка окружения при старте (сборка Windows,
//!   версия WebView2 Runtime, число мониторов, PID);
//! - подписка `ICoreWebView2::add_ProcessFailed` для логирования падений и
//!   зависаний дочерних процессов WebView2 (`GPU`, `Renderer`, `Browser`,
//!   `Utility`) без URL и PII.

use tauri::{AppHandle, Manager};
use webview2_com::{
    CoTaskMemPWSTR,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ProcessFailedEventArgs, ICoreWebView2ProcessFailedEventArgs2, ICoreWebView2_2,
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_REASON, COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
        COREWEBVIEW2_PROCESS_FAILED_REASON_PROFILE_DELETED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE,
    },
    ProcessFailedEventHandler,
};
use windows_core::{Interface, PWSTR};

/// Максимальная длина описания упавшего процесса WebView2 в журнале.
const MAX_PROCESS_DESC_CHARS: usize = 80;

/// Вешает обработчик `ProcessFailed` на главное окно и один раз записывает
/// обезличенную сводку окружения (Windows build, WebView2 Runtime, мониторы).
pub(crate) fn install_main(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        log::warn!("диагностика: главного окна нет — подписка WebView2 не установлена");
        return;
    };
    let monitors = win.available_monitors().map(|list| list.len()).unwrap_or(0);
    let os_build = read_windows_build();
    let version = app.package_info().version.to_string();
    let pid = std::process::id();

    let _ = win.with_webview(move |webview| {
        let wv2_version =
            unsafe { read_webview2_version(&webview) }.unwrap_or_else(|| "unknown".to_string());
        log::info!(
            "диагностика: окружение version={version}, os=Windows({os_build}), \
             webview2={wv2_version}, monitors={monitors}, pid={pid}"
        );
        if let Err(err) = unsafe { attach_process_failed(&webview, "main", None) } {
            log::warn!("диагностика: подписка WebView2 ProcessFailed не установлена: {err}");
        }
    });
}

/// Подписывает окно плашки таймера (`popup-timer`) на `ICoreWebView2::add_ProcessFailed` (#2014):
/// логирует сбой без PII и передаёт тип отказа в `timer_widget::on_webview_process_failed`
/// для автоматического пересоздания или переутверждения композиции.
pub(crate) fn install_timer_widget(app: &AppHandle, win: &tauri::WebviewWindow) {
    let app = app.clone();
    let _ = win.with_webview(move |webview| {
        let on_failed: Box<dyn Fn(COREWEBVIEW2_PROCESS_FAILED_KIND) + Send + 'static> =
            Box::new(move |kind| {
                crate::timer_widget::on_webview_process_failed(&app, kind);
            });
        if let Err(err) =
            unsafe { attach_process_failed(&webview, crate::timer_widget::LABEL, Some(on_failed)) }
        {
            log::warn!(
                "диагностика: подписка WebView2 ProcessFailed на плашку таймера не установлена: {err}"
            );
        }
    });
}

/// Читает версию активного WebView2 Runtime через `ICoreWebView2Environment`.
unsafe fn read_webview2_version(webview: &tauri::webview::PlatformWebview) -> Option<String> {
    let core = webview.controller().CoreWebView2().ok()?;
    let core2: ICoreWebView2_2 = core.cast().ok()?;
    let env = core2.Environment().ok()?;
    let mut raw = PWSTR::null();
    env.BrowserVersionString(&mut raw).ok()?;
    let text = CoTaskMemPWSTR::from(raw).to_string();
    let clean = sanitize_short_label(&text);
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

/// Регистрирует COM-обработчик `ICoreWebView2::add_ProcessFailed` для окна.
/// В штатной работе нагрузка строго нулевая — колбэк вызывается только при сбое.
unsafe fn attach_process_failed(
    webview: &tauri::webview::PlatformWebview,
    window_label: &'static str,
    on_failed: Option<Box<dyn Fn(COREWEBVIEW2_PROCESS_FAILED_KIND) + Send + 'static>>,
) -> windows_core::Result<()> {
    let core = webview.controller().CoreWebView2()?;
    let handler = ProcessFailedEventHandler::create(Box::new(
        move |_sender, args: Option<ICoreWebView2ProcessFailedEventArgs>| {
            let Some(args) = args else {
                return Ok(());
            };
            let kind = log_process_failed(window_label, &args);
            if let (Some(cb), Some(kind)) = (&on_failed, kind) {
                cb(kind);
            }
            Ok(())
        },
    ));
    let mut token = 0i64;
    core.add_ProcessFailed(&handler, &mut token)?;
    Ok(())
}

/// Извлекает технические поля события `ProcessFailed` (без URL и PII), пишет
/// немедленно сбрасываемую ошибку в `nodus-desktop.log` и возвращает `ProcessFailedKind`.
fn log_process_failed(
    window_label: &str,
    args: &ICoreWebView2ProcessFailedEventArgs,
) -> Option<COREWEBVIEW2_PROCESS_FAILED_KIND> {
    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(0);
    let (kind_out, kind_name) = if unsafe { args.ProcessFailedKind(&mut kind) }.is_ok() {
        (Some(kind), describe_failed_kind(kind))
    } else {
        (None, "read_error".to_string())
    };

    let mut reason_name = "n/a".to_string();
    let mut exit_code: Option<i32> = None;
    let mut process_desc = String::new();

    if let Ok(args2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
        let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON(0);
        if unsafe { args2.Reason(&mut reason) }.is_ok() {
            reason_name = describe_failed_reason(reason);
        }
        let mut code = 0i32;
        if unsafe { args2.ExitCode(&mut code) }.is_ok() {
            exit_code = Some(code);
        }
        let mut raw_desc = PWSTR::null();
        if unsafe { args2.ProcessDescription(&mut raw_desc) }.is_ok() {
            let text = CoTaskMemPWSTR::from(raw_desc).to_string();
            process_desc = sanitize_short_label(&text);
        }
    }

    let code_text = match exit_code {
        Some(code) => format!("0x{:08x} ({code})", code as u32),
        None => "n/a".to_string(),
    };
    let desc_text = if process_desc.is_empty() {
        "n/a"
    } else {
        &process_desc
    };

    log::error!(
        "диагностика: сбой процесса WebView2 [окно={window_label}]: \
         kind={kind_name}, reason={reason_name}, exit_code={code_text}, proc={desc_text}"
    );
    log::logger().flush();
    kind_out
}

/// Преобразует `COREWEBVIEW2_PROCESS_FAILED_KIND` в стабильную текстовую метку.
fn describe_failed_kind(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> String {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser_exited".into(),
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "render_exited".into(),
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
            "render_unresponsive".into()
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => {
            "frame_render_exited".into()
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED => "utility_exited".into(),
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED => {
            "sandbox_helper_exited".into()
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "gpu_exited".into(),
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_PLUGIN_PROCESS_EXITED => {
            "ppapi_plugin_exited".into()
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_PPAPI_BROKER_PROCESS_EXITED => {
            "ppapi_broker_exited".into()
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED => "unknown_exited".into(),
        other => format!("unknown({})", other.0),
    }
}

/// Преобразует `COREWEBVIEW2_PROCESS_FAILED_REASON` в стабильную текстовую метку.
fn describe_failed_reason(reason: COREWEBVIEW2_PROCESS_FAILED_REASON) -> String {
    match reason {
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED => "unexpected".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE => "unresponsive".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED => "terminated".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED => "crashed".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED => "launch_failed".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY => "out_of_memory".into(),
        COREWEBVIEW2_PROCESS_FAILED_REASON_PROFILE_DELETED => "profile_deleted".into(),
        other => format!("unknown({})", other.0),
    }
}

/// Очищает короткую техническую строку от управляющих символов и ограничивает
/// длину (защита от log-injection и лишнего шума).
fn sanitize_short_label(raw: &str) -> String {
    raw.chars()
        .filter(|ch| !ch.is_control())
        .take(MAX_PROCESS_DESC_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Читает номер сборки Windows из `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`
/// (`CurrentBuildNumber` + `UBR`) без PII.
fn read_windows_build() -> String {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_QUERY_VALUE,
        REG_DWORD, REG_SZ, REG_VALUE_TYPE,
    };

    /// RAII-гарда для закрытия открытого ключа реестра.
    struct KeyGuard(HKEY);
    impl Drop for KeyGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = RegCloseKey(self.0);
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    let subkey_w = to_wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let mut hkey = HKEY::default();
    let status = unsafe {
        RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey_w.as_ptr()),
            Some(0),
            KEY_QUERY_VALUE,
            &mut hkey,
        )
    };
    if status != ERROR_SUCCESS {
        return "build=unknown".into();
    }
    let _guard = KeyGuard(hkey);

    let read_sz = |name: &str| -> Option<String> {
        let name_w = to_wide(name);
        let mut val_type = REG_VALUE_TYPE::default();
        let mut len: u32 = 0;
        let q1 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                None,
                Some(&mut len),
            )
        };
        if q1 != ERROR_SUCCESS || val_type != REG_SZ || len < 2 {
            return None;
        }
        let mut buf = vec![0u8; len as usize];
        let q2 = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some(buf.as_mut_ptr()),
                Some(&mut len),
            )
        };
        if q2 != ERROR_SUCCESS {
            return None;
        }
        let wide: Vec<u16> = buf
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&chunk| u16::from_le_bytes(chunk))
            .take_while(|&c| c != 0)
            .collect();
        Some(sanitize_short_label(&String::from_utf16_lossy(&wide)))
    };

    let read_dword = |name: &str| -> Option<u32> {
        let name_w = to_wide(name);
        let mut val_type = REG_VALUE_TYPE::default();
        let mut value: u32 = 0;
        let mut len = std::mem::size_of::<u32>() as u32;
        let q = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut val_type),
                Some((&mut value as *mut u32).cast::<u8>()),
                Some(&mut len),
            )
        };
        if q == ERROR_SUCCESS && val_type == REG_DWORD {
            Some(value)
        } else {
            None
        }
    };

    let build = read_sz("CurrentBuildNumber").unwrap_or_else(|| "unknown".into());
    match read_dword("UBR") {
        Some(ubr) => format!("build={build}.{ubr}"),
        None => format!("build={build}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn маппинг_видов_и_причин_сбоя_webview2() {
        assert_eq!(
            describe_failed_kind(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED),
            "gpu_exited"
        );
        assert_eq!(
            describe_failed_kind(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE),
            "render_unresponsive"
        );
        assert_eq!(
            describe_failed_kind(COREWEBVIEW2_PROCESS_FAILED_KIND(999)),
            "unknown(999)"
        );
        assert_eq!(
            describe_failed_reason(COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY),
            "out_of_memory"
        );
        assert_eq!(
            describe_failed_reason(COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED),
            "crashed"
        );
        assert_eq!(
            describe_failed_reason(COREWEBVIEW2_PROCESS_FAILED_REASON(777)),
            "unknown(777)"
        );
    }

    #[test]
    fn санитизация_убирает_управляющие_символы_и_режет_длину() {
        let dirty = "  GPU\r\nProcess\t\x00Name  ";
        assert_eq!(sanitize_short_label(dirty), "GPUProcessName");

        let huge = "a".repeat(200);
        assert_eq!(sanitize_short_label(&huge).len(), MAX_PROCESS_DESC_CHARS);
    }

    #[test]
    fn сборка_windows_читается_с_префиксом_build() {
        let build = read_windows_build();
        assert!(build.starts_with("build="), "неожиданный формат: {build}");
    }
}
