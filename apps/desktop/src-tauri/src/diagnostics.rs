//! Диагностика Rust-паник и аварийных обрывов сессии оболочки (#1577).
//!
//! 1. `install_panic_hook()` — перехватчик `std::panic::set_hook` с записью
//!    потока, локации, текста паники и усечённого стека + `log::logger().flush()`.
//! 2. `record_session_start()` / `mark_clean_exit()` — файл-маркер
//!    `session-active.json` в каталоге логов: на следующем старте выявляет
//!    аварийное завершение (нативный краш, OOM, принудительное закрытие через
//!    Диспетчер задач) и чисто снимается при штатных выходах и перезапусках.

use std::backtrace::{Backtrace, BacktraceStatus};
use std::fs;
use std::panic::PanicHookInfo;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Имя файла-маркера активной сессии рядом с `nodus-desktop.log` (не `.log`,
/// чтобы ротация `tauri-plugin-log` никогда не трогала его).
const SESSION_MARKER_FILE: &str = "session-active.json";

/// Максимальная длина текстового дампа стека паники в логе.
const MAX_BACKTRACE_CHARS: usize = 1600;

/// Максимальное число строк стека паники в одной записи лога.
const MAX_BACKTRACE_LINES: usize = 24;

/// Защита от повторного логирования штатного выхода (`quit` + `RunEvent::Exit`).
static CLEAN_EXIT_MARKED: AtomicBool = AtomicBool::new(false);

/// Текущий активный маркер сессии в памяти (нужен для восстановления, если
/// автообновление завершилось ошибкой и процесс продолжил работу).
static CURRENT_SESSION: OnceLock<Mutex<Option<SessionMarker>>> = OnceLock::new();

/// Обезличенный маркер активной сессии оболочки (без PII и сетевых адресов).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionMarker {
    /// Идентификатор процесса ОС.
    pub pid: u32,
    /// Версия оболочки (`tauri.conf.json`).
    pub version: String,
    /// Момент запуска в секундах Unix UTC.
    pub started_epoch_sec: u64,
    /// Режим запуска (`manual` / `autostart` / `restart`).
    pub launch_mode: String,
}

/// Устанавливает глобальный перехватчик Rust-паник поверх предыдущего хука.
/// Должен вызываться в самом начале `run()` до создания окон и потоков.
pub(crate) fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let report = format_panic_report(info);
        log::error!("{report}");
        // Гарантируем сброс буфера лога на диск до аварийного завершения процесса.
        log::logger().flush();
        previous(info);
    }));
}

/// Формирует компактную сводку по Rust-панике для журнала.
fn format_panic_report(info: &PanicHookInfo<'_>) -> String {
    let thread_name = std::thread::current()
        .name()
        .unwrap_or("unnamed")
        .to_string();
    let payload = extract_panic_payload(info.payload());
    let location = info
        .location()
        .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
        .unwrap_or_else(|| "unknown".into());
    let backtrace = Backtrace::force_capture();
    let bt_snippet = if backtrace.status() == BacktraceStatus::Captured {
        truncate_backtrace(&backtrace.to_string())
    } else {
        String::new()
    };
    if bt_snippet.is_empty() {
        format!("диагностика: паника Rust [поток={thread_name}] в {location}: {payload}")
    } else {
        format!(
            "диагностика: паника Rust [поток={thread_name}] в {location}: {payload}\n{bt_snippet}"
        )
    }
}

/// Извлекает человекочитаемое сообщение из payload паники без паник внутри.
fn extract_panic_payload(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        (*text).to_string()
    } else if let Some(text) = payload.downcast_ref::<String>() {
        text.clone()
    } else {
        "<нестроковый payload паники>".to_string()
    }
}

/// Усекает стек вызовов по числу строк и символов, чтобы одна паника не
/// затирала полезный контекст ротацией лога.
fn truncate_backtrace(raw: &str) -> String {
    let mut out = String::new();
    for (idx, line) in raw.lines().enumerate() {
        if idx >= MAX_BACKTRACE_LINES || out.len() + line.len() + 1 > MAX_BACKTRACE_CHARS {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str("  ... (стек усечён)");
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    out
}

/// Возвращает текущее время Unix UTC в секундах.
fn now_epoch_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Регистрирует старт новой сессии оболочки: при наличии незакрытого маркера
/// прошлой сессии пишет в лог предупреждение об аварийном обрыве, затем
/// атомарно записывает маркер текущей сессии.
pub(crate) fn record_session_start(app: &AppHandle, launch_mode: &str) {
    let Some(dir) = resolve_log_dir(app) else {
        log::warn!("диагностика: каталог логов недоступен — маркер сессии не создан");
        return;
    };
    let current = SessionMarker {
        pid: std::process::id(),
        version: app.package_info().version.to_string(),
        started_epoch_sec: now_epoch_sec(),
        launch_mode: launch_mode.to_string(),
    };
    if let Some(previous) = read_previous_marker(&dir) {
        let uptime_hint = current
            .started_epoch_sec
            .saturating_sub(previous.started_epoch_sec);
        log::warn!(
            "диагностика: предыдущая сессия завершилась аварийно \
             (pid={}, v={}, режим={}, с момента старта прошло≈{} с — \
             возможен нативный краш, OOM или принудительное завершение)",
            previous.pid,
            previous.version,
            previous.launch_mode,
            uptime_hint
        );
        log::logger().flush();
    }
    CLEAN_EXIT_MARKED.store(false, Ordering::Release);
    if let Err(err) = write_marker_atomic(&dir, &current) {
        log::warn!("диагностика: не удалось записать маркер сессии: {err}");
    }
    let slot = CURRENT_SESSION.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(current);
    }
}

/// Фиксирует штатное завершение или перезапуск оболочки и удаляет маркер
/// активной сессии, чтобы следующий запуск не считал выход аварийным.
pub(crate) fn mark_clean_exit(app: &AppHandle, reason: &str) {
    if CLEAN_EXIT_MARKED.swap(true, Ordering::AcqRel) {
        return;
    }
    log::info!("диагностика: штатное завершение сессии (причина={reason})");
    log::logger().flush();
    if let Some(dir) = resolve_log_dir(app) {
        remove_marker(&dir);
    }
}

/// Восстанавливает маркер активной сессии, если запланированный выход
/// (например, установка обновления) завершился ошибкой и процесс жив.
pub(crate) fn restore_active_session(app: &AppHandle) {
    CLEAN_EXIT_MARKED.store(false, Ordering::Release);
    let marker = CURRENT_SESSION
        .get()
        .and_then(|slot| slot.lock().ok().and_then(|guard| guard.clone()));
    if let (Some(dir), Some(marker)) = (resolve_log_dir(app), marker) {
        if let Err(err) = write_marker_atomic(&dir, &marker) {
            log::warn!("диагностика: не удалось восстановить маркер сессии: {err}");
        }
    }
}

/// Возвращает каталог логов приложения.
fn resolve_log_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_log_dir().ok()
}

/// Читает маркер прошлой сессии из каталога логов; битый файл трактуется как
/// аварийный маркер с пометкой `"corrupted"`, не вызывая паники.
fn read_previous_marker(dir: &Path) -> Option<SessionMarker> {
    let path = dir.join(SESSION_MARKER_FILE);
    let raw = match fs::read_to_string(&path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Err(err) => {
            log::warn!("диагностика: не удалось прочитать прошлый маркер сессии: {err}");
            return None;
        }
    };
    match serde_json::from_str::<SessionMarker>(&raw) {
        Ok(marker) => Some(marker),
        Err(err) => {
            log::warn!("диагностика: прошлый маркер сессии повреждён ({err})");
            Some(SessionMarker {
                pid: 0,
                version: "unknown".into(),
                started_epoch_sec: 0,
                launch_mode: "corrupted".into(),
            })
        }
    }
}

/// Атомарно записывает маркер сессии (`tmp` → `rename`), не паникуя при ошибках ФС.
fn write_marker_atomic(dir: &Path, marker: &SessionMarker) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string(marker).map_err(|e| e.to_string())?;
    let final_path = dir.join(SESSION_MARKER_FILE);
    let tmp_path = dir.join(format!("{SESSION_MARKER_FILE}.tmp"));
    fs::write(&tmp_path, json).map_err(|e| e.to_string())?;
    if fs::rename(&tmp_path, &final_path).is_err() {
        let _ = fs::remove_file(&final_path);
        fs::rename(&tmp_path, &final_path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Удаляет маркер активной сессии при штатном выходе.
fn remove_marker(dir: &Path) {
    let path = dir.join(SESSION_MARKER_FILE);
    if let Err(err) = fs::remove_file(&path) {
        if err.kind() != std::io::ErrorKind::NotFound {
            log::warn!("диагностика: не удалось удалить маркер сессии: {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Временный каталог для изолированных файловых тестов маркера сессии.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("nodus-diagnostics-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("временный каталог создан");
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn маркер_сессии_различает_аварийный_обрыв_и_штатный_выход() {
        let tmp = TempDir::new("session");
        assert_eq!(read_previous_marker(&tmp.0), None);

        let marker = SessionMarker {
            pid: 4242,
            version: "1.0.34".into(),
            started_epoch_sec: 1_765_000_000,
            launch_mode: "manual".into(),
        };
        write_marker_atomic(&tmp.0, &marker).expect("маркер записан");
        assert_eq!(read_previous_marker(&tmp.0), Some(marker));

        remove_marker(&tmp.0);
        assert_eq!(read_previous_marker(&tmp.0), None);
    }

    #[test]
    fn битый_маркер_сессии_не_роняет_старт() {
        let tmp = TempDir::new("corrupt");
        fs::write(tmp.0.join(SESSION_MARKER_FILE), "{not valid json").expect("записан битый файл");
        let parsed = read_previous_marker(&tmp.0).expect("аварийный маркер распознан");
        assert_eq!(parsed.launch_mode, "corrupted");
    }

    #[test]
    fn усечение_стека_паники_ограничивает_размер() {
        let long_bt = (0..50)
            .map(|i| format!("  {i}: nodus_desktop_lib::frame_{i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let cut = truncate_backtrace(&long_bt);
        assert!(cut.lines().last() == Some("  ... (стек усечён)"));
        assert!(cut.lines().count() <= MAX_BACKTRACE_LINES + 1);
    }

    #[test]
    fn извлечение_текста_паники_поддерживает_str_string_и_прочие_типы() {
        let s_ref: Box<dyn std::any::Any + Send> = Box::new("проверка str");
        assert_eq!(extract_panic_payload(s_ref.as_ref()), "проверка str");

        let s_owned: Box<dyn std::any::Any + Send> = Box::new(String::from("проверка String"));
        assert_eq!(extract_panic_payload(s_owned.as_ref()), "проверка String");

        let other: Box<dyn std::any::Any + Send> = Box::new(12345u32);
        assert!(extract_panic_payload(other.as_ref()).contains("нестроковый"));
    }
}
