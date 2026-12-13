//! Надёжный автозапуск оболочки Nodus на Windows 10/11 (#1475, #1493).
//!
//! Объединяет два штатных механизма Windows без планировщика задач и без
//! багов `auto-launch 0.6.0` (незакавыченные пути с пробелами, уход в `HKLM`):
//! 1. `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` — путь к текущему
//!    `.exe` всегда в двойных кавычках с аргументом `"<exe>" --autostart`,
//!    строго в профиле текущего пользователя (`HKCU`), с уважением
//!    `Explorer\StartupApproved\Run` (Диспетчер задач) и самопочинкой на старте.
//! 2. `RegisterApplicationRestart("--restart", RESTART_NO_CRASH | RESTART_NO_HANG | RESTART_NO_PATCH)`
//!    — официальный Win32 Restart Manager (как в Chromium/Electron/Bitrix24):
//!    после перезагрузки Windows восстанавливает Nodus сразу при входе через
//!    `RunOnce`, не дожидаясь медленной очереди `HKCU\Run` (`WaitForIdleState`).
//!    Повторный запуск из `HKCU\Run` (`--autostart`) тихо поглощается
//!    `single-instance` без перехвата фокуса.

use std::fs;
use std::path::Path;

use tauri::{AppHandle, Manager};

use crate::autostart_win as win_impl;
use crate::updates;

/// Аргумент командной строки для записи в `HKCU\...\Run`.
pub const AUTOSTART_ARG: &str = "--autostart";

/// Аргумент командной строки для Win32 Restart Manager (`RegisterApplicationRestart`).
pub const RESTART_ARG: &str = "--restart";

/// Имя файла-маркера однократного включения автозапуска по умолчанию (#1475).
const AUTOSTART_DEFAULT_FLAG: &str = "autostart-default.flag";

/// Предельная длина команды в `Run`/`RunOnce` по спецификации Microsoft Learn.
const WINDOWS_RUN_MAX_CHARS: usize = 260;

/// Снимок состояния автозапуска в реестре Windows (передаётся из `autostart_win`).
#[derive(Debug, Default)]
pub(crate) struct RegistrySnapshot {
    /// Строка команды в `HKCU\...\Run`, если существует.
    pub(crate) hkcu_value: Option<String>,
    /// Одобрена ли запись в `HKCU\...\StartupApproved\Run` (или отсутствует).
    pub(crate) hkcu_approved: bool,
    /// Есть ли запись в `HKLM\...\Run` (наследие админ-запуска `auto-launch 0.6.0`).
    pub(crate) hklm_registered: bool,
    /// Одобрена ли запись в `HKLM\...\StartupApproved\Run` (или отсутствует).
    pub(crate) hklm_approved: bool,
}

/// Решение стартовой сверки автозапуска (чистая модель для unit-тестов).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReconcileAction {
    /// Первый старт: включить автозапуск (HKCU Run + StartupApproved), записать маркер и зарегистрировать Restart Manager.
    EnableAndWriteMarker,
    /// Первый старт, но идеальная запись уже стоит: записать маркер и зарегистрировать Restart Manager.
    WriteMarkerAndRegisterRestart,
    /// Маркер уже есть, автозапуск включён, но строка в реестре устарела (без кавычек/пробел/старый путь/HKLM): починить и зарегистрировать Restart Manager.
    RepairRunValueAndRegisterRestart,
    /// Маркер уже есть, автозапуск включён и строка корректна: только зарегистрировать Restart Manager.
    RegisterRestartOnly,
    /// Пользователь отключил автозапуск в трее или Диспетчере задач: ничего не трогать.
    Noop,
}

/// Определяет режим текущего запуска процесса для диагностического лога.
pub fn detect_launch_mode() -> &'static str {
    let args: Vec<String> = std::env::args().collect();
    launch_mode_from_argv(&args)
}

/// Чистая классификация режима запуска по вектору `argv` (для unit-тестов).
pub(crate) fn launch_mode_from_argv(argv: &[String]) -> &'static str {
    let tail = argv.get(1..).unwrap_or(&[]);
    if tail.iter().any(|a| a == RESTART_ARG) {
        "restart-manager"
    } else if tail.iter().any(|a| a == AUTOSTART_ARG) {
        "autostart"
    } else if tail.iter().any(|a| a.starts_with("nodus://")) {
        "deep-link"
    } else {
        "manual"
    }
}

/// Истина, если второй экземпляр процесса был запущен системой автозапуска
/// (`--autostart` или `--restart`): `single-instance` не должен выдёргивать
/// уже свёрнутое в трей окно поверх работы пользователя.
pub fn is_background_autostart_argv(argv: &[String]) -> bool {
    argv.get(1..)
        .unwrap_or(&[])
        .iter()
        .any(|a| a == AUTOSTART_ARG || a == RESTART_ARG)
}

/// Формирует безопасную команду для `HKCU\...\Run`: путь в двойных кавычках,
/// без префикса расширенного пути `\\?\`, без хвостового пробела и без
/// управляющих символов/кавычек (#1493).
pub(crate) fn format_run_command(exe_path: &Path) -> Result<String, String> {
    let raw = exe_path.to_string_lossy();
    let clean = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    if clean.is_empty() || clean.chars().any(|c| c == '"' || c.is_control()) {
        return Err("недопустимый путь исполняемого файла для автозапуска".into());
    }
    Ok(format!("\"{clean}\" {AUTOSTART_ARG}"))
}

/// Интерпретирует бинарное значение `Explorer\StartupApproved\Run`.
/// По формату Windows 10/11: отсутствие значения или чётный первый байт
/// (`0x02`, `0x06`) = включено; нечётный первый байт (`0x01`, `0x03`, `0x07`) = отключено.
pub(crate) fn is_startup_approved(bytes: Option<&[u8]>) -> bool {
    match bytes {
        None | Some([]) => true,
        Some(data) => data[0] & 1 == 0,
    }
}

/// Чистая логика стартовой сверки: однократное включение по умолчанию,
/// самопочинка битой/устаревшей записи (например, после `1.0.31`) и уважение
/// ручного отключения в трее или Диспетчере задач.
fn plan_startup_reconcile(
    marker_exists: bool,
    current_hkcu_value: Option<&str>,
    hkcu_approved: bool,
    hklm_registered: bool,
    hklm_approved: bool,
    expected_command: &str,
) -> ReconcileAction {
    let hkcu_active = current_hkcu_value.is_some() && hkcu_approved;
    let hkcu_explicitly_disabled = current_hkcu_value.is_some() && !hkcu_approved;
    let hklm_active = hklm_registered && hklm_approved;

    if !marker_exists {
        if hkcu_active && current_hkcu_value == Some(expected_command) {
            return ReconcileAction::WriteMarkerAndRegisterRestart;
        }
        return ReconcileAction::EnableAndWriteMarker;
    }

    if hkcu_active {
        if current_hkcu_value == Some(expected_command) {
            ReconcileAction::RegisterRestartOnly
        } else {
            ReconcileAction::RepairRunValueAndRegisterRestart
        }
    } else if hkcu_explicitly_disabled {
        // Пользователь явно отключил HKCU-запись в Диспетчере задач: не перетираем
        // его выбор, даже если в HKLM осталась устаревшая запись от админ-запуска.
        ReconcileAction::Noop
    } else if hklm_active {
        // Пользователь обновился с 1.0.31, запущенной под админом (запись ушла в HKLM):
        // переносим корректную запись в HKCU, не ломая его включённый автозапуск.
        ReconcileAction::RepairRunValueAndRegisterRestart
    } else {
        ReconcileAction::Noop
    }
}

/// Проверяет, включён ли автозапуск для текущего пользователя (с учётом
/// Диспетчера задач `StartupApproved\Run`).
pub fn is_enabled(app: &AppHandle) -> bool {
    let name = crate::display_name(app);
    win_impl::is_enabled(&name)
}

/// Включает автозапуск в `HKCU\...\Run` (в двойных кавычках + `--autostart`),
/// сбрасывает блокировку в `StartupApproved\Run` и регистрирует Restart Manager.
pub fn enable(app: &AppHandle) -> Result<(), String> {
    let name = crate::display_name(app);
    let exe = std::env::current_exe().map_err(|e| format!("не определён путь exe: {e}"))?;
    let cmd = format_run_command(&exe)?;
    if cmd.chars().count() > WINDOWS_RUN_MAX_CHARS {
        log::warn!(
            "автозапуск: длина команды ({}) превышает лимит Windows Run ({})",
            cmd.chars().count(),
            WINDOWS_RUN_MAX_CHARS
        );
    }
    win_impl::write_hkcu_run(&name, &cmd)?;
    if let Err(e) = win_impl::set_hkcu_startup_approved_enabled(&name) {
        log::warn!("автозапуск: не удалось обновить StartupApproved: {e}");
    }
    if !cfg!(debug_assertions) && !updates::beta_channel(app) {
        win_impl::register_restart_manager();
    }
    Ok(())
}

/// Отключает автозапуск (удаляет запись в `HKCU\...\Run`, при наличии прав —
/// и старую запись в `HKLM\...\Run`) и снимает регистрацию в Restart Manager.
pub fn disable(app: &AppHandle) -> Result<(), String> {
    let name = crate::display_name(app);
    win_impl::unregister_restart_manager();
    win_impl::remove_run_entries(&name)?;
    Ok(())
}

/// Стартовая сверка автозапуска в release-сборке (#1475, #1493):
/// - при первом запуске включает автозапуск и сохраняет однократный маркер;
/// - при последующих запусках, если автозапуск включён, чинит устаревшую/незакавыченную
///   запись в реестре (миграция с `1.0.31`) и регистрирует Win32 Restart Manager;
/// - если пользователь снял галочку в трее или Диспетчере задач, ничего не меняет.
pub fn reconcile_on_startup(app: &AppHandle) {
    if cfg!(debug_assertions) || updates::beta_channel(app) {
        return;
    }
    let Ok(config_dir) = app.path().app_config_dir() else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Ok(expected_cmd) = format_run_command(&exe) else {
        return;
    };
    let name = crate::display_name(app);
    let marker_path = config_dir.join(AUTOSTART_DEFAULT_FLAG);
    let snapshot = win_impl::read_registry_snapshot(&name);

    let action = plan_startup_reconcile(
        marker_path.exists(),
        snapshot.hkcu_value.as_deref(),
        snapshot.hkcu_approved,
        snapshot.hklm_registered,
        snapshot.hklm_approved,
        &expected_cmd,
    );

    match action {
        ReconcileAction::EnableAndWriteMarker => {
            if let Err(e) = enable(app) {
                log::warn!("включение автозапуска по умолчанию не удалось: {e}");
                return;
            }
            write_marker(&marker_path);
            log::info!("автозапуск: включён по умолчанию ({expected_cmd})");
        }
        ReconcileAction::WriteMarkerAndRegisterRestart => {
            write_marker(&marker_path);
            win_impl::register_restart_manager();
        }
        ReconcileAction::RepairRunValueAndRegisterRestart => {
            if let Err(e) = win_impl::write_hkcu_run(&name, &expected_cmd) {
                log::warn!("автозапуск: самопочинка записи HKCU\\Run не удалась: {e}");
            } else {
                // При миграции с HKLM в HKCU сбрасываем возможный осиротевший флаг
                // отключения в HKCU\StartupApproved, иначе перенесённая запись окажется заблокирована.
                if snapshot.hkcu_value.is_none() && !snapshot.hkcu_approved {
                    if let Err(e) = win_impl::set_hkcu_startup_approved_enabled(&name) {
                        log::warn!(
                            "автозапуск: не удалось снять старую блокировку StartupApproved при миграции: {e}"
                        );
                    }
                }
                log::info!(
                    "автозапуск: запись реестра обновлена до канонического формата ({expected_cmd})"
                );
                if snapshot.hklm_registered {
                    // Убираем устаревшую запись HKLM, если у процесса есть права; без прав игнорируем.
                    let _ = win_impl::try_remove_hklm_run(&name);
                }
            }
            win_impl::register_restart_manager();
        }
        ReconcileAction::RegisterRestartOnly => {
            win_impl::register_restart_manager();
        }
        ReconcileAction::Noop => {
            log::info!("автозапуск: выключен пользователем");
        }
    }
}

/// Записывает однократный файл-маркер `autostart-default.flag` в `app_config_dir`.
fn write_marker(marker_path: &Path) {
    if let Some(dir) = marker_path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Err(e) = fs::write(marker_path, b"1") {
        log::warn!("не удалось сохранить маркер автозапуска: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Форматирование команды реестра: двойные кавычки, без `\\?\`, отказ при кавычках/управляющих символах.
    #[test]
    fn format_run_command_quotes_paths_and_rejects_unsafe_chars() {
        assert_eq!(
            format_run_command(&PathBuf::from(r"C:\Program Files\Nodus\nodus-desktop.exe"))
                .unwrap(),
            r#""C:\Program Files\Nodus\nodus-desktop.exe" --autostart"#
        );
        assert_eq!(
            format_run_command(&PathBuf::from(
                r"\\?\C:\Users\Ivan Petrov\AppData\Local\Nodus\nodus-desktop.exe"
            ))
            .unwrap(),
            r#""C:\Users\Ivan Petrov\AppData\Local\Nodus\nodus-desktop.exe" --autostart"#
        );
        assert!(format_run_command(&PathBuf::from("C:\\bad\"path\\app.exe")).is_err());
        assert!(format_run_command(&PathBuf::from("C:\\bad\npath\\app.exe")).is_err());
        assert!(format_run_command(&PathBuf::from("")).is_err());
    }

    /// Формат `StartupApproved\Run`: чётный первый байт или отсутствие = включено; нечётный = отключено.
    #[test]
    fn startup_approved_interprets_windows_flags() {
        assert!(is_startup_approved(None));
        assert!(is_startup_approved(Some(&[])));
        assert!(is_startup_approved(Some(&[
            0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(is_startup_approved(Some(&[
            0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(!is_startup_approved(Some(&[
            0x03, 0, 0, 0, 0xFB, 0x46, 0x89, 0x52, 0x97, 0xD6, 0xDA, 0x01
        ])));
        assert!(!is_startup_approved(Some(&[
            0x07, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
        assert!(!is_startup_approved(Some(&[
            0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ])));
    }

    /// Стартовая сверка: первый запуск, самопочинка 1.0.31 и уважение отключения пользователем.
    #[test]
    fn reconcile_plan_handles_first_run_repair_and_user_opt_out() {
        let expected = r#""C:\Users\User\AppData\Local\Nodus\nodus-desktop.exe" --autostart"#;
        let legacy_unquoted = r"C:\Users\User\AppData\Local\Nodus\nodus-desktop.exe ";

        assert_eq!(
            plan_startup_reconcile(false, None, true, false, true, expected),
            ReconcileAction::EnableAndWriteMarker
        );
        assert_eq!(
            plan_startup_reconcile(false, Some(expected), true, false, true, expected),
            ReconcileAction::WriteMarkerAndRegisterRestart
        );
        assert_eq!(
            plan_startup_reconcile(true, Some(legacy_unquoted), true, false, true, expected),
            ReconcileAction::RepairRunValueAndRegisterRestart
        );
        assert_eq!(
            plan_startup_reconcile(true, None, true, true, true, expected),
            ReconcileAction::RepairRunValueAndRegisterRestart
        );
        // Миграция с HKLM при осиротевшем HKCU StartupApproved=false (HKCU-записи нет).
        assert_eq!(
            plan_startup_reconcile(true, None, false, true, true, expected),
            ReconcileAction::RepairRunValueAndRegisterRestart
        );
        assert_eq!(
            plan_startup_reconcile(true, Some(expected), true, false, true, expected),
            ReconcileAction::RegisterRestartOnly
        );
        assert_eq!(
            plan_startup_reconcile(true, None, true, false, true, expected),
            ReconcileAction::Noop
        );
        assert_eq!(
            plan_startup_reconcile(true, Some(legacy_unquoted), false, false, true, expected),
            ReconcileAction::Noop
        );
        // Явное отключение HKCU-записи в Диспетчере задач не перетирается устаревшей HKLM-записью.
        assert_eq!(
            plan_startup_reconcile(true, Some(legacy_unquoted), false, true, true, expected),
            ReconcileAction::Noop
        );
    }

    /// Классификация аргументов запуска и тихая дедупликация второго инстанса.
    #[test]
    fn argv_classification_and_dedup() {
        let exe = "nodus-desktop.exe".to_string();
        assert_eq!(launch_mode_from_argv(std::slice::from_ref(&exe)), "manual");
        assert_eq!(
            launch_mode_from_argv(&[exe.clone(), "--autostart".into()]),
            "autostart"
        );
        assert_eq!(
            launch_mode_from_argv(&[exe.clone(), "--restart".into()]),
            "restart-manager"
        );
        assert_eq!(
            launch_mode_from_argv(&[exe.clone(), "nodus://chat/123".into()]),
            "deep-link"
        );

        assert!(!is_background_autostart_argv(std::slice::from_ref(&exe)));
        assert!(is_background_autostart_argv(&[
            exe.clone(),
            "--autostart".into()
        ]));
        assert!(is_background_autostart_argv(&[
            exe.clone(),
            "--restart".into()
        ]));
    }
}
