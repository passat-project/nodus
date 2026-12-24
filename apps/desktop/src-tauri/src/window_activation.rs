//! Надёжный вывод главного окна на передний план на Windows 10/11 (#1698).
//!
//! Зачем отдельный модуль: клик по всплывающему попапу (`WS_EX_NOACTIVATE`)
//! обрабатывается кросс-процессным `msedgewebview2.exe`, поэтому процесс
//! `nodus-desktop.exe` часто НЕ владеет правом на `SetForegroundWindow`
//! (Windows Foreground Lock). Обычная цепочка `win.show(); win.unminimize();
//! win.set_focus();` оставляет `main` позади активного чужого окна и с мигающей
//! кнопкой в панели задач (после чего первый клик по иконке в taskbar только
//! сворачивает/переключает окно, и лишь второй реально его открывает).
//!
//! Дополнительно в `tao 0.38.0` есть две ловушки:
//! 1. `WM_SYSCOMMAND` проверяет `SC_MINIMIZE`/`SC_RESTORE` без маски `& 0xFFF0`,
//!    из-за чего кэш `WindowFlags::MINIMIZED` может залипать в `true` и делать
//!    `win.set_focus()` полным no-op;
//! 2. `win.unminimize()` на максимизированном свёрнутом окне сначала зовёт
//!    `SW_MAXIMIZE`, а затем `SW_RESTORE`, сбрасывая максимизацию.
//!
//! Решение: вся операция `show_main` выполняется атомарно на главном потоке:
//! (1) отменяются все фоновые сторожа фокуса `focus-guard` (эпоха), чтобы сторож
//! с `pre_theft = Some(FOREIGN)` не увёл foreground обратно в чужое приложение;
//! (2) окно выводится из скрытого/свёрнутого состояния с сохранением `MAXIMIZED`
//! и синхронизацией кэша `tao`; (3) выполняется каскадная активация foreground
//! с реальной проверкой `GetForegroundWindow() == main` и гашением мигания taskbar.
//
// >300 строк — обоснование (I5): одна когерентная ответственность (атомарный
// подъём/вывод главного окна из трея и свёрнутости + диагностика + inline-тесты).

use tauri::{AppHandle, Manager, WebviewWindow};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, BringWindowToTop, FlashWindowEx, GetForegroundWindow,
    GetWindowPlacement, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible,
    IsZoomed, SetForegroundWindow, SetWindowPos, ShowWindow, FLASHWINFO, FLASHW_STOP,
    HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE,
    SW_SHOW, SW_SHOWMAXIMIZED, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

/// Числовое значение `SW_SHOWMAXIMIZED` для чистых тестов без HWND.
const SHOW_CMD_MAXIMIZED: u32 = SW_SHOWMAXIMIZED.0 as u32;
/// Флаг `WPF_RESTORETOMAXIMIZED` для чистых тестов без HWND.
const FLAG_RESTORE_TO_MAXIMIZED: u32 = WPF_RESTORETOMAXIMIZED.0;

/// Способ, которым удалось сделать главное окно системным foreground-окном.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ActivationMethod {
    /// Главное окно уже было foreground до вызова.
    AlreadyForeground,
    /// Сработал штатный `BringWindowToTop` + `SetForegroundWindow` + `SetFocus`.
    Direct,
    /// Потребовалась кратковременная привязка очереди ввода (`AttachThreadInput`).
    AttachThreadInput,
    /// Сработал кратковременный подъём `HWND_TOPMOST` → `HWND_NOTOPMOST` + активация.
    TopmostPulse,
    /// Сработал резервный `tao::Window::set_focus()` (Alt-сигнал).
    TaoFallback,
    /// Windows отказала в передаче foreground (например, активно elevated-окно с UIPI).
    Failed,
}

impl ActivationMethod {
    /// Читаемое имя метода для диагностического журнала оболочки.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::AlreadyForeground => "already_foreground",
            Self::Direct => "direct",
            Self::AttachThreadInput => "attach_thread_input",
            Self::TopmostPulse => "topmost_pulse",
            Self::TaoFallback => "tao_fallback",
            Self::Failed => "failed",
        }
    }
}

/// Подробный снимок состояния окна при выводе из трея/свёрнутости (для диагностики #1698).
#[derive(Debug, Clone, Copy, Default)]
struct RevealDiagnostics {
    was_visible: bool,
    was_iconic: bool,
    was_zoomed: bool,
    wp_show_cmd: u32,
    wp_flags: u32,
    restore_max: bool,
}

/// Чистое правило: нужно ли восстанавливать окно в развёрнутом (`MAXIMIZED`) режиме.
/// - Для свёрнутого (`IsIconic`) окна Windows хранит прежнюю развёрнутость во флаге
///   `WINDOWPLACEMENT.flags & WPF_RESTORETOMAXIMIZED`.
/// - Для скрытого в трей (`!IsWindowVisible`, не свёрнутого) — в стиле `WS_MAXIMIZE`
///   (`IsZoomed`) или в `WINDOWPLACEMENT.showCmd == SW_SHOWMAXIMIZED`.
/// - Для уже видимого не-свёрнутого окна геометрия не меняется (`false`).
pub(crate) fn should_restore_maximized(
    was_visible: bool,
    was_iconic: bool,
    was_zoomed: bool,
    wp_show_cmd: u32,
    wp_flags: u32,
) -> bool {
    if was_iconic {
        (wp_flags & FLAG_RESTORE_TO_MAXIMIZED) != 0
    } else if !was_visible {
        was_zoomed || wp_show_cmd == SHOW_CMD_MAXIMIZED
    } else {
        false
    }
}

/// Колбэк, выполняемый на главном потоке сразу после подъёма и активации `main` (#1844).
pub(crate) type AfterShowMain = Box<dyn FnOnce(&AppHandle) + Send>;

/// Показать главное окно (из попапа, трея, deep link, плашки таймера или второго инстанса),
/// развернуть без потери `MAXIMIZED`, перевести в системный foreground и уведомить портал.
pub(crate) fn show_main(app: &AppHandle, reason: &'static str) {
    show_main_then(app, reason, None);
}

/// Атомарно на главном потоке поднимает и активирует `main`, доставляет `shell-focus`
/// и `shell-visibility`, а затем выполняет `after` (например, `open-conversation` при
/// клике по попапу, чтобы навигация приходила в уже сфокусированное окно, #1844).
pub(crate) fn show_main_then(
    app: &AppHandle,
    reason: &'static str,
    after: Option<AfterShowMain>,
) {
    // Отменяем активные сторожа фокуса попапов немедленно, до постановки на главный поток.
    crate::focus::cancel_guards();
    let app_for_main = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        show_main_now(&app_for_main, reason);
        if let Some(callback) = after {
            callback(&app_for_main);
        }
    }) {
        log::warn!("show_main ({reason}): не удалось поставить задачу на главный поток: {e}");
    }
}

/// Явная активация уже видимого главного окна по внешнему жесту (например, drag & drop
/// файла с другого монитора, #1681). Скрытые или свёрнутые окна не поднимает.
pub(crate) fn activate_visible_main(app: &AppHandle, reason: &'static str) {
    crate::focus::cancel_guards();
    let app_for_main = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let Some(win) = app_for_main.get_webview_window("main") else {
            return;
        };
        let Ok(raw) = win.hwnd() else {
            return;
        };
        let hwnd = HWND(raw.0);
        let visible = unsafe { IsWindowVisible(hwnd) }.as_bool();
        let iconic = unsafe { IsIconic(hwnd) }.as_bool();
        if !visible || iconic {
            return;
        }
        let fg_before = unsafe { GetForegroundWindow() }.0 as isize;
        let rev = RevealDiagnostics {
            was_visible: visible,
            was_iconic: iconic,
            was_zoomed: unsafe { IsZoomed(hwnd) }.as_bool(),
            ..Default::default()
        };
        let method = activate_main_window_now(&app_for_main, &win, reason, rev, fg_before);
        if method != ActivationMethod::Failed {
            crate::emit_shell_focus(&app_for_main, true);
        }
    }) {
        log::warn!("activate_visible_main ({reason}): не поставлено на главный поток: {e}");
    }
}

/// Синхронная атомарная реализация `show_main`. ТОЛЬКО с главного потока.
fn show_main_now(app: &AppHandle, reason: &'static str) {
    // Повторная отмена на главном потоке отсекает сторожа, стартовавшего в гонке до очереди.
    crate::focus::cancel_guards();
    if let Some(win) = app.get_webview_window("main") {
        // Снимаем системный foreground ДО `reveal_main_window_now`, чтобы в журнале
        // была видна реальная смена активного окна (включая подъём самим `ShowWindow`).
        let fg_before = unsafe { GetForegroundWindow() }.0 as isize;
        let rev = reveal_main_window_now(&win);
        let method = activate_main_window_now(app, &win, reason, rev, fg_before);
        // При скрытии в трей Windows снимает кнопку окна с панели задач вместе с оверлеем;
        // сразу после показа/выхода из минимизации восстанавливаем кэшированный бейдж (#1425).
        crate::badge::reapply(app);
        if method != ActivationMethod::Failed {
            crate::emit_shell_focus(app, true);
        }
    } else {
        log::warn!("show_main ({reason}): главное окно main не найдено");
    }
    crate::bridge::push_to_portal(
        app,
        "shell-visibility",
        &serde_json::json!({ "visible": true }),
    );
}

/// Выводит главное окно из скрытого (трей) и/или свёрнутого состояния с сохранением
/// `MAXIMIZED` и синхронизацией внутреннего кэша `tao::WindowFlags`. ТОЛЬКО главный поток.
fn reveal_main_window_now(win: &WebviewWindow) -> RevealDiagnostics {
    let Ok(raw) = win.hwnd() else {
        let _ = win.show();
        let _ = win.unminimize();
        return RevealDiagnostics::default();
    };
    let hwnd = HWND(raw.0);
    let was_visible = unsafe { IsWindowVisible(hwnd) }.as_bool();
    let was_iconic = unsafe { IsIconic(hwnd) }.as_bool();
    let was_zoomed = unsafe { IsZoomed(hwnd) }.as_bool();
    let mut wp = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    let has_wp = unsafe { GetWindowPlacement(hwnd, &mut wp) }.is_ok();
    let wp_show_cmd = if has_wp { wp.showCmd } else { 0 };
    let wp_flags = if has_wp { wp.flags.0 } else { 0 };
    let restore_max =
        should_restore_maximized(was_visible, was_iconic, was_zoomed, wp_show_cmd, wp_flags);

    if !was_visible {
        // Сначала штатный `win.show()`, чтобы синхронизировать `tao::WindowFlags::VISIBLE`.
        let _ = win.show();
        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            unsafe {
                let cmd = if restore_max {
                    SW_SHOWMAXIMIZED
                } else {
                    SW_SHOW
                };
                let _ = ShowWindow(hwnd, cmd);
            }
        }
    }

    // Разворачиваем нативным `ShowWindow` ДО `win.unminimize()`: в `tao 0.38.0` вызов
    // `set_minimized(false)` на максимизированном свёрнутом окне сначала зовёт `SW_MAXIMIZE`,
    // а следом `SW_RESTORE`, сбивая развёрнутость.
    if unsafe { IsIconic(hwnd) }.as_bool() {
        unsafe {
            let cmd = if restore_max {
                SW_SHOWMAXIMIZED
            } else {
                SW_RESTORE
            };
            let _ = ShowWindow(hwnd, cmd);
        }
    } else if restore_max && !unsafe { IsZoomed(hwnd) }.as_bool() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        }
    }

    // Когда `IsIconic == false`, `tao::Window::set_minimized(false)` сбрасывает
    // возможный залипший флаг `WindowFlags::MINIMIZED` in-place и пропускает `SW_RESTORE`.
    let _ = win.unminimize();

    RevealDiagnostics {
        was_visible,
        was_iconic,
        was_zoomed,
        wp_show_cmd,
        wp_flags,
        restore_max,
    }
}

/// Гасит оранжевое мигание кнопки окна на панели задач, которое Windows могла зажечь
/// при первичном отказе `SetForegroundWindow`.
fn stop_taskbar_flash(hwnd: HWND) {
    let info = FLASHWINFO {
        cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
        hwnd,
        dwFlags: FLASHW_STOP,
        uCount: 0,
        dwTimeout: 0,
    };
    unsafe {
        let _ = FlashWindowEx(&info);
    }
}

/// Каскадно переводит главное окно в системный foreground, поднимает его по Z-order
/// и возвращает клавиатурный фокус в главный webview. ТОЛЬКО главный поток.
fn activate_main_window_now(
    _app: &AppHandle,
    win: &WebviewWindow,
    reason: &'static str,
    rev: RevealDiagnostics,
    fg_before: isize,
) -> ActivationMethod {
    let Ok(raw) = win.hwnd() else {
        log::warn!("show_main ({reason}): hwnd главного окна недоступен");
        return ActivationMethod::Failed;
    };
    let main_hwnd = HWND(raw.0);
    let main_id = main_hwnd.0 as isize;
    let fg_now = unsafe { GetForegroundWindow() }.0 as isize;

    let method = if fg_now == main_id {
        unsafe {
            let _ = BringWindowToTop(main_hwnd);
            let _ = SetFocus(Some(main_hwnd));
        }
        if fg_before == main_id {
            ActivationMethod::AlreadyForeground
        } else {
            ActivationMethod::Direct
        }
    } else {
        try_escalated_foreground(win, main_hwnd)
    };

    if method != ActivationMethod::Failed {
        stop_taskbar_flash(main_hwnd);
        // Гарантируем, что клавиатурный фокус реально встал в главный webview
        // (wry на `WM_SETFOCUS` родителя зовёт `MoveFocus` в Chromium).
        if let Some(snap) = crate::focus::snapshot(main_id) {
            if snap.focus_root != main_id {
                unsafe {
                    let _ = SetFocus(Some(main_hwnd));
                }
            }
        }
    }

    let now_visible = unsafe { IsWindowVisible(main_hwnd) }.as_bool();
    let now_iconic = unsafe { IsIconic(main_hwnd) }.as_bool();
    let now_zoomed = unsafe { IsZoomed(main_hwnd) }.as_bool();
    let snap = crate::focus::snapshot(main_id);
    let snap_line = snap
        .as_ref()
        .map(|s| s.log_line())
        .unwrap_or_else(|| "snap=none".into());
    // Классы окон (без заголовков/PII) помогают мгновенно увидеть, какая
    // программа удерживала foreground (например, elevated-окно или оверлей).
    let fg_before_class = crate::focus::window_class(fg_before);
    let fg_after_class = snap
        .as_ref()
        .map(|s| crate::focus::window_class(s.foreground))
        .unwrap_or_default();
    let fg_before_hung = fg_before != 0
        && unsafe { IsHungAppWindow(HWND(fg_before as *mut std::ffi::c_void)) }.as_bool();
    let details = format!(
        "method={} visible={}->{} iconic={}->{} zoomed={}->{} wp=({},0x{:x},max={}) \
         fg_before=0x{:x}({fg_before_class},hung={fg_before_hung}) \
         fg_after_class={fg_after_class} main=0x{:x} {snap_line}",
        method.as_str(),
        rev.was_visible,
        now_visible,
        rev.was_iconic,
        now_iconic,
        rev.was_zoomed,
        now_zoomed,
        rev.wp_show_cmd,
        rev.wp_flags,
        rev.restore_max,
        fg_before,
        main_id,
    );
    if method == ActivationMethod::Failed {
        log::warn!("show_main ({reason}): не удалось поднять main в foreground ({details})");
    } else {
        log::info!("show_main ({reason}): {details}");
    }

    method
}

/// Четырёхступенчатая эскалация активации foreground на Windows 10/11:
/// 1) штатный `BringWindowToTop` + `SetForegroundWindow` + `SetFocus`;
/// 2) `AttachThreadInput` к текущему foreground-потоку (с защитой `IsHungAppWindow`);
/// 3) кратковременный пульс `HWND_TOPMOST` → `HWND_NOTOPMOST` + `AllowSetForegroundWindow`;
/// 4) резервный `tao::Window::set_focus()` (Alt-сигнал), только если шаги 1–3 не сработали.
fn try_escalated_foreground(win: &WebviewWindow, main_hwnd: HWND) -> ActivationMethod {
    // Шаг 1: чистый штатный путь (срабатывает без хаков, когда право foreground уже есть).
    unsafe {
        let _ = BringWindowToTop(main_hwnd);
        let _ = SetForegroundWindow(main_hwnd);
        let _ = SetFocus(Some(main_hwnd));
    }
    if unsafe { GetForegroundWindow() } == main_hwnd {
        return ActivationMethod::Direct;
    }

    // Шаг 2: временная привязка очереди ввода к потоку активного окна (преодолевает
    // Windows Foreground Lock при клике по `WS_EX_NOACTIVATE` попапу / WebView2).
    // Зависшее чужое окно не привязываем, чтобы не заблокировать главный поток Tauri.
    unsafe {
        let fg = GetForegroundWindow();
        if !fg.0.is_null() && fg != main_hwnd && !IsHungAppWindow(fg).as_bool() {
            let fg_tid = GetWindowThreadProcessId(fg, None);
            let cur_tid = GetCurrentThreadId();
            if fg_tid != 0
                && fg_tid != cur_tid
                && AttachThreadInput(cur_tid, fg_tid, true).as_bool()
            {
                let _ = BringWindowToTop(main_hwnd);
                let _ = SetWindowPos(
                    main_hwnd,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
                let _ = SetForegroundWindow(main_hwnd);
                let _ = SetFocus(Some(main_hwnd));
                let _ = AttachThreadInput(cur_tid, fg_tid, false);
            }
        }
    }
    if unsafe { GetForegroundWindow() } == main_hwnd {
        return ActivationMethod::AttachThreadInput;
    }

    // Шаг 3: подъём Z-order через кратковременный TOPMOST → NOTOPMOST и попытка
    // активации (страхует случай пустого foreground / рабочего стола / UIPI).
    unsafe {
        let _ = AllowSetForegroundWindow(GetCurrentProcessId());
        let _ = SetWindowPos(
            main_hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        let _ = SetWindowPos(
            main_hwnd,
            Some(HWND_NOTOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        let _ = BringWindowToTop(main_hwnd);
        let _ = SetForegroundWindow(main_hwnd);
        let _ = SetFocus(Some(main_hwnd));
    }
    if unsafe { GetForegroundWindow() } == main_hwnd {
        return ActivationMethod::TopmostPulse;
    }

    // Шаг 4: резервный вызов `tao::set_focus()` (`SendInput(VK_LMENU)` + `SetForegroundWindow`).
    // Сюда доходим только если шаги 1–3 не дали foreground, поэтому в штатных сценариях
    // синтетический Alt в чужие окна не отправляется.
    let _ = win.set_focus();
    unsafe {
        let _ = SetFocus(Some(main_hwnd));
    }
    if unsafe { GetForegroundWindow() } == main_hwnd {
        ActivationMethod::TaoFallback
    } else {
        ActivationMethod::Failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Сохранение `MAXIMIZED` при выходе из трея и свёрнутого состояния (#1698).
    #[test]
    fn восстановление_сохраняет_максимизацию_во_всех_состояниях() {
        assert!(should_restore_maximized(
            true,
            true,
            false,
            2,
            FLAG_RESTORE_TO_MAXIMIZED
        ));
        assert!(should_restore_maximized(
            false,
            true,
            false,
            2,
            FLAG_RESTORE_TO_MAXIMIZED
        ));
        assert!(!should_restore_maximized(true, true, false, 2, 0));
        assert!(!should_restore_maximized(false, true, false, 2, 0));
        assert!(should_restore_maximized(false, false, true, 0, 0));
        assert!(should_restore_maximized(
            false,
            false,
            false,
            SHOW_CMD_MAXIMIZED,
            0
        ));
        assert!(!should_restore_maximized(false, false, false, 1, 0));
        assert!(!should_restore_maximized(
            true,
            false,
            true,
            SHOW_CMD_MAXIMIZED,
            0
        ));
    }

    #[test]
    fn имена_методов_активации_стабильны() {
        assert_eq!(
            ActivationMethod::AlreadyForeground.as_str(),
            "already_foreground"
        );
        assert_eq!(ActivationMethod::Direct.as_str(), "direct");
        assert_eq!(
            ActivationMethod::AttachThreadInput.as_str(),
            "attach_thread_input"
        );
        assert_eq!(ActivationMethod::TopmostPulse.as_str(), "topmost_pulse");
        assert_eq!(ActivationMethod::TaoFallback.as_str(), "tao_fallback");
        assert_eq!(ActivationMethod::Failed.as_str(), "failed");
    }
}
