//! Надёжный вывод главного окна на передний план на Windows 10/11 (#1698, #1977).
//!
//! Зачем отдельный модуль:
//! 1. Клик по всплывающему попапу (`WS_EX_NOACTIVATE`) обрабатывается
//!    кросс-процессным `msedgewebview2.exe`, а клик по закреплённой иконке на
//!    панели задач при скрытом в трей окне приходит через `single_instance` —
//!    в обоих сценариях `nodus-desktop.exe` часто не имеет права foreground или
//!    оказывается ниже других окон в Z-порядке.
//! 2. В `tao 0.38.0` есть три ловушки (`winit#4586`, `PR #4587`):
//!    - `win.show()` на скрытом развёрнутом (`MAXIMIZED`) окне в `apply_diff`
//!      сначала зовёт `SW_MAXIMIZE`, затем снимает `WS_VISIBLE` напрямую через
//!      `SetWindowLongW` + `SetWindowPos(SWP_FRAMECHANGED | SWP_NOACTIVATE)` и
//!      затем снова зовёт `SW_SHOW` — это даёт двойной показ и срыв Z-order;
//!    - `WM_SYSCOMMAND` проверяет `SC_MINIMIZE`/`SC_RESTORE` без маски `& 0xFFF0`,
//!      из-за чего кэш `WindowFlags::MINIMIZED` может залипать в `true`;
//!    - `win.unminimize()` на свёрнутом максимизированном окне сбрасывает `MAXIMIZED`.
//! 3. Одного `GetForegroundWindow() == main` недостаточно: DWM/Windows 11 может
//!    отдать `main` системный foreground, оставив его позади чужих окон (`above > 0`).
//!
//! Решение (канон Chromium `hwnd_message_handler.cc` + MS Learn):
//! - скрытие в трей (`hide_main_to_tray`) и показ (`reveal_main_window_now`)
//!   выполняются одним чистым нативным `ShowWindow`, не вызывая `tao::apply_diff`;
//! - истинный критерий успеха активации — `IsWindowVisible && !IsIconic &&
//!   GetForegroundWindow == main && window_zorder::inspect_above_main.is_at_top()`;
//! - каскад эскалации проверяет и foreground, и Z-order на каждом шаге;
//! - через 80 мс выполняется однократная безопасная пост-проверка с эпохой
//!   `ACTIVATION_EPOCH` и проверкой `activity::last_input_ms()` (не вмешивается,
//!   если пользователь сам кликнул/нажал клавишу, свернул или скрыл окно).
//
// >300 строк — обоснование (I5): единый атомарный цикл скрытия/показа,
// каскадной активации, пост-проверки +80 мс, диагностики и inline-тестов;
// инспекция Z-порядка уже вынесена в отдельный модуль `window_zorder.rs`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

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
    HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    SW_HIDE, SW_RESTORE, SW_SHOW, SW_SHOWMAXIMIZED, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

use crate::window_zorder::{self, ZOrderSnapshot};

/// Числовое значение `SW_SHOWMAXIMIZED` для чистых тестов без HWND.
const SHOW_CMD_MAXIMIZED: u32 = SW_SHOWMAXIMIZED.0 as u32;
/// Флаг `WPF_RESTORETOMAXIMIZED` для чистых тестов без HWND.
const FLAG_RESTORE_TO_MAXIMIZED: u32 = WPF_RESTORETOMAXIMIZED.0;
/// Задержка однократной пост-проверки после `show_main_now` (мс): перекрывает
/// асинхронное завершение второго процесса `single_instance` и пересчёт DWM (#1977).
const POST_CHECK_DELAY_MS: u64 = 80;

/// Монотонная эпоха показа/скрытия главного окна: инкрементируется на каждом
/// `show_main_now` и `hide_main_to_tray`, отменяя устаревшую пост-проверку.
static ACTIVATION_EPOCH: AtomicU64 = AtomicU64::new(0);

/// Способ, которым удалось поднять главное окно в foreground и на верх Z-полосы.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ActivationMethod {
    /// Главное окно уже было foreground и на вершине Z-полосы до вызова.
    AlreadyForeground,
    /// Сработал штатный `SetWindowPos(HWND_TOP)` + `BringWindowToTop` + `SetForegroundWindow`.
    Direct,
    /// Потребовалась кратковременная привязка очереди ввода (`AttachThreadInput`).
    AttachThreadInput,
    /// Сработал кратковременный подъём `HWND_TOPMOST` → `HWND_NOTOPMOST` + активация.
    TopmostPulse,
    /// Сработал резервный `tao::Window::set_focus()` (Alt-сигнал).
    TaoFallback,
    /// Windows отказала в передаче foreground или окно осталось под чужими (напр., UIPI).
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

/// Единственное нативное действие `ShowWindow` для вывода окна из трея/свёрнутости (#1977).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RevealShowAction {
    /// Окно уже видимо и не свёрнуто — вызов `ShowWindow` не нужен.
    None,
    /// Показать в текущем состоянии (`SW_SHOW`, включая скрытое `IsZoomed`-окно).
    Show,
    /// Развернуть на весь экран (`SW_SHOWMAXIMIZED`).
    ShowMaximized,
    /// Восстановить из свёрнутого состояния в обычный размер (`SW_RESTORE`).
    Restore,
}

/// Решение однократной пост-проверки через `POST_CHECK_DELAY_MS` (#1977).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PostCheckAction {
    /// Ничего не делать (окно наверху, либо скрыто/свёрнуто, либо пользователь ушёл сам).
    Skip,
    /// Окно уже foreground, но зажато под чужими в Z-порядке — поднять Z-order.
    RaiseZOrderOnly,
    /// Foreground слетел без пользовательского ввода — однократно повторить каскад.
    RetryActivation,
}

/// Подробный снимок состояния окна при выводе из трея/свёрнутости (для диагностики).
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

/// Чистое правило выбора единственной команды `ShowWindow` по канону Chromium (#1977):
/// для уже максимизированного (`was_zoomed`) скрытого окна выбираем `SW_SHOW`,
/// чтобы не вызывать повторный `SW_MAXIMIZE` и не дёргать геометрию/DWM.
pub(crate) fn select_reveal_show_action(
    was_visible: bool,
    was_iconic: bool,
    was_zoomed: bool,
    restore_max: bool,
) -> RevealShowAction {
    if was_iconic {
        if restore_max {
            RevealShowAction::ShowMaximized
        } else {
            RevealShowAction::Restore
        }
    } else if !was_visible {
        if restore_max && !was_zoomed {
            RevealShowAction::ShowMaximized
        } else {
            RevealShowAction::Show
        }
    } else {
        RevealShowAction::None
    }
}

/// Чистая политика пост-проверки через 80 мс (#1977): не вмешиваемся, если окно
/// уже наверху, скрыто/свёрнуто или пользователь сам совершил ввод после показа.
pub(crate) fn decide_post_check_action(
    visible: bool,
    iconic: bool,
    fg_is_main: bool,
    z_at_top: bool,
    input_ms_at_show: u64,
    input_ms_now: u64,
) -> PostCheckAction {
    if !visible || iconic || (fg_is_main && z_at_top) {
        return PostCheckAction::Skip;
    }
    if fg_is_main {
        return PostCheckAction::RaiseZOrderOnly;
    }
    if input_ms_now <= input_ms_at_show {
        PostCheckAction::RetryActivation
    } else {
        PostCheckAction::Skip
    }
}

/// Колбэк, выполняемый на главном потоке сразу после подъёма и активации `main` (#1844).
pub(crate) type AfterShowMain = Box<dyn FnOnce(&AppHandle) + Send>;

/// Скрыть главное окно в системный трей нативным `ShowWindow(SW_HIDE)` (#1977).
///
/// Не вызывает `tao::Window::set_visible(false)`, чтобы `WindowFlags::VISIBLE`
/// оставался `true` и при следующем показе не срабатывал баг `tao 0.38.0` в
/// `apply_diff` (снятие `WS_VISIBLE` через `SetWindowLongW` + двойной показ).
/// `win.is_visible()` в `tao 0.38.0` читает нативный `IsWindowVisible(hwnd)`.
pub(crate) fn hide_main_to_tray(win: &tauri::Window) {
    ACTIVATION_EPOCH.fetch_add(1, Ordering::AcqRel);
    match win.hwnd() {
        Ok(raw) => unsafe {
            let _ = ShowWindow(HWND(raw.0), SW_HIDE);
        },
        Err(_) => {
            let _ = win.hide();
        }
    }
}

/// Показать главное окно (из попапа, трея, deep link, плашки таймера или второго инстанса),
/// развернуть без потери `MAXIMIZED`, перевести в foreground на верх Z-полосы и уведомить портал.
pub(crate) fn show_main(app: &AppHandle, reason: &'static str) {
    show_main_then(app, reason, None);
}

/// Атомарно на главном потоке поднимает и активирует `main`, доставляет `shell-focus`
/// и `shell-visibility`, а затем выполняет `after` (например, `open-conversation` при
/// клике по попапу, чтобы навигация приходила в уже сфокусированное окно, #1844).
pub(crate) fn show_main_then(app: &AppHandle, reason: &'static str, after: Option<AfterShowMain>) {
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
    let epoch = ACTIVATION_EPOCH.fetch_add(1, Ordering::AcqRel) + 1;
    let input_ms_at_show = crate::activity::last_input_ms();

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
        schedule_post_activation_check(app.clone(), reason, epoch, input_ms_at_show);
    } else {
        log::warn!("show_main ({reason}): главное окно main не найдено");
    }
    crate::bridge::push_to_portal(
        app,
        "shell-visibility",
        &serde_json::json!({ "visible": true }),
    );
}

/// Выводит главное окно из скрытого (трей) и/или свёрнутого состояния одним чистым
/// нативным `ShowWindow` без `tao::win.show()` и синхронизирует `MINIMIZED` (#1977).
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

    match select_reveal_show_action(was_visible, was_iconic, was_zoomed, restore_max) {
        RevealShowAction::None => {}
        RevealShowAction::Show => unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
        },
        RevealShowAction::ShowMaximized => unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        },
        RevealShowAction::Restore => unsafe {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        },
    }

    // Страховка на аномальный случай, если окно осталось скрытым или потеряло `MAXIMIZED`.
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        log::warn!(
            "reveal_main_window_now: окно осталось невидимым после ShowWindow — повтор SW_SHOW"
        );
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
    }
    if restore_max && !unsafe { IsZoomed(hwnd) }.as_bool() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
        }
    }

    // Когда `IsIconic == false`, `tao::Window::set_minimized(false)` сбрасывает
    // возможный залипший `WindowFlags::MINIMIZED` in-place и сразу выходит по
    // `diff == empty` без вызова `ShowWindow` или `SetWindowLongW`.
    if !unsafe { IsIconic(hwnd) }.as_bool() {
        let _ = win.unminimize();
    }

    RevealDiagnostics {
        was_visible,
        was_iconic,
        was_zoomed,
        wp_show_cmd,
        wp_flags,
        restore_max,
    }
}

/// Гасит оранжевое мигание кнопки окна на панели задач.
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

/// Истинный критерий успешного подъёма окна (#1977): окно видимо, не свёрнуто,
/// владеет системным foreground И находится на самом верху своей Z-полосы (`above == 0`).
fn is_activated_on_top(main_hwnd: HWND) -> (bool, ZOrderSnapshot) {
    let visible = unsafe { IsWindowVisible(main_hwnd) }.as_bool();
    let iconic = unsafe { IsIconic(main_hwnd) }.as_bool();
    let fg_ok = unsafe { GetForegroundWindow() } == main_hwnd;
    let z = window_zorder::inspect_above_main(main_hwnd);
    (visible && !iconic && fg_ok && z.is_at_top(), z)
}

/// Каскадно переводит главное окно в системный foreground, поднимает его на верх
/// Z-полосы и возвращает клавиатурный фокус в главный webview. ТОЛЬКО главный поток.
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
    let (already_ok, initial_z) = is_activated_on_top(main_hwnd);

    let (method, final_z) = if already_ok && fg_before == main_id {
        unsafe {
            let _ = SetFocus(Some(main_hwnd));
        }
        (ActivationMethod::AlreadyForeground, initial_z)
    } else if already_ok {
        unsafe {
            let _ = SetFocus(Some(main_hwnd));
        }
        (ActivationMethod::Direct, initial_z)
    } else {
        try_escalated_activation(win, main_hwnd, initial_z)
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
    let cloaked = window_zorder::dwm_cloaked_flags(main_hwnd);
    let snap = crate::focus::snapshot(main_id);
    let snap_line = snap
        .as_ref()
        .map(|s| s.log_line())
        .unwrap_or_else(|| "snap=none".into());
    let fg_before_class = crate::focus::window_class(fg_before);
    let fg_after_class = snap
        .as_ref()
        .map(|s| crate::focus::window_class(s.foreground))
        .unwrap_or_default();
    let fg_before_hung = fg_before != 0
        && unsafe { IsHungAppWindow(HWND(fg_before as *mut std::ffi::c_void)) }.as_bool();
    let details = format!(
        "method={} visible={}->{} iconic={}->{} zoomed={}->{} wp=({},0x{:x},max={}) \
         {} cloak={} fg_before=0x{:x}({fg_before_class},hung={fg_before_hung}) \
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
        final_z.log_fragment(),
        cloaked,
        fg_before,
        main_id,
    );
    if method == ActivationMethod::Failed {
        log::warn!("show_main ({reason}): не удалось поднять main на верх Z-order ({details})");
    } else {
        log::info!("show_main ({reason}): {details}");
    }

    method
}

/// Подъём окна на вершину обычной Z-полосы через кратковременный пульс
/// `HWND_TOPMOST → HWND_NOTOPMOST` с сохранением исходного флага topmost и
/// проверкой, что `WS_EX_TOPMOST` гарантированно снят (#1977).
fn pulse_topmost_to_front(main_hwnd: HWND) {
    let was_topmost = window_zorder::is_window_topmost(main_hwnd);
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
        if !was_topmost {
            let _ = SetWindowPos(
                main_hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            // Гарантия: обычное окно никогда не должно залипнуть в `WS_EX_TOPMOST`.
            if window_zorder::is_window_topmost(main_hwnd) {
                let _ = SetWindowPos(
                    main_hwnd,
                    Some(HWND_NOTOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                if window_zorder::is_window_topmost(main_hwnd) {
                    log::warn!("pulse_topmost_to_front: не удалось снять WS_EX_TOPMOST с main");
                }
            }
        }
        let _ = BringWindowToTop(main_hwnd);
        let _ = SetForegroundWindow(main_hwnd);
        let _ = SetFocus(Some(main_hwnd));
    }
}

/// Четырёхступенчатая эскалация активации с проверкой foreground И Z-order на каждом шаге (#1977):
/// 1) штатный `SetWindowPos(HWND_TOP)` + `BringWindowToTop` + `SetForegroundWindow` + `SetFocus`;
/// 2) `AttachThreadInput` к потоку чужого foreground ИЛИ верхнего перекрывающего окна;
/// 3) кратковременный пульс `HWND_TOPMOST → HWND_NOTOPMOST` + активация;
/// 4) резервный `tao::Window::set_focus()` + `SetWindowPos(HWND_TOP)`.
fn try_escalated_activation(
    win: &WebviewWindow,
    main_hwnd: HWND,
    initial_z: ZOrderSnapshot,
) -> (ActivationMethod, ZOrderSnapshot) {
    // Шаг 1: чистый штатный подъём по канону Chromium.
    unsafe {
        let _ = SetWindowPos(
            main_hwnd,
            Some(HWND_TOP),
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
    let (ok, z_after_direct) = is_activated_on_top(main_hwnd);
    if ok {
        return (ActivationMethod::Direct, z_after_direct);
    }

    // Шаг 2: временная привязка очереди ввода к потоку чужого foreground или к потоку
    // самого верхнего перекрывающего окна (если `fg == main`, но `above > 0`).
    let peer_hwnd = {
        let fg = unsafe { GetForegroundWindow() };
        if !fg.0.is_null() && fg != main_hwnd {
            fg
        } else {
            let candidate = if z_after_direct.top_obscuring_hwnd != 0 {
                z_after_direct.top_obscuring_hwnd
            } else {
                initial_z.top_obscuring_hwnd
            };
            HWND(candidate as *mut std::ffi::c_void)
        }
    };
    unsafe {
        if !peer_hwnd.0.is_null() && peer_hwnd != main_hwnd && !IsHungAppWindow(peer_hwnd).as_bool()
        {
            let peer_tid = GetWindowThreadProcessId(peer_hwnd, None);
            let cur_tid = GetCurrentThreadId();
            if peer_tid != 0
                && peer_tid != cur_tid
                && AttachThreadInput(cur_tid, peer_tid, true).as_bool()
            {
                let _ = SetWindowPos(
                    main_hwnd,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
                let _ = BringWindowToTop(main_hwnd);
                let _ = SetForegroundWindow(main_hwnd);
                let _ = SetFocus(Some(main_hwnd));
                let _ = AttachThreadInput(cur_tid, peer_tid, false);
            }
        }
    }
    let (ok, z_after_attach) = is_activated_on_top(main_hwnd);
    if ok {
        return (ActivationMethod::AttachThreadInput, z_after_attach);
    }

    // Шаг 3: подъём Z-полосы через кратковременный TOPMOST → NOTOPMOST.
    pulse_topmost_to_front(main_hwnd);
    let (ok, z_after_pulse) = is_activated_on_top(main_hwnd);
    if ok {
        return (ActivationMethod::TopmostPulse, z_after_pulse);
    }

    // Шаг 4: резервный `tao::set_focus()` (`SendInput(VK_LMENU)` + `SetForegroundWindow`).
    let _ = win.set_focus();
    unsafe {
        let _ = SetWindowPos(
            main_hwnd,
            Some(HWND_TOP),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        );
        let _ = SetFocus(Some(main_hwnd));
    }
    let (ok, z_after_tao) = is_activated_on_top(main_hwnd);
    if ok {
        (ActivationMethod::TaoFallback, z_after_tao)
    } else {
        (ActivationMethod::Failed, z_after_tao)
    }
}

/// Однократная безопасная пост-проверка через `POST_CHECK_DELAY_MS` (#1977):
/// перехватывает отложенный откат Z-order/foreground со стороны DWM или при
/// завершении второго процесса `single_instance`, не мешая пользователю.
fn schedule_post_activation_check(
    app: AppHandle,
    reason: &'static str,
    epoch: u64,
    input_ms_at_show: u64,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(POST_CHECK_DELAY_MS)).await;
        if ACTIVATION_EPOCH.load(Ordering::Acquire) != epoch {
            return;
        }
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if ACTIVATION_EPOCH.load(Ordering::Acquire) != epoch {
                return;
            }
            let Some(win) = app_for_main.get_webview_window("main") else {
                return;
            };
            let Ok(raw) = win.hwnd() else {
                return;
            };
            let main_hwnd = HWND(raw.0);
            let visible = unsafe { IsWindowVisible(main_hwnd) }.as_bool();
            let iconic = unsafe { IsIconic(main_hwnd) }.as_bool();
            let fg_is_main = unsafe { GetForegroundWindow() } == main_hwnd;
            let z = window_zorder::inspect_above_main(main_hwnd);
            let input_ms_now = crate::activity::last_input_ms();

            match decide_post_check_action(
                visible,
                iconic,
                fg_is_main,
                z.is_at_top(),
                input_ms_at_show,
                input_ms_now,
            ) {
                PostCheckAction::Skip => {}
                PostCheckAction::RaiseZOrderOnly => {
                    log::warn!(
                        "show_main post-check ({reason}): fg=main, но {} — поднимаем Z-order",
                        z.log_fragment()
                    );
                    pulse_topmost_to_front(main_hwnd);
                    let (ok, after_z) = is_activated_on_top(main_hwnd);
                    log::info!(
                        "show_main post-check ({reason}): итог raise_zorder ok={ok} {}",
                        after_z.log_fragment()
                    );
                }
                PostCheckAction::RetryActivation => {
                    log::warn!(
                        "show_main post-check ({reason}): откат без ввода пользователя ({}) — повтор каскада",
                        z.log_fragment()
                    );
                    let (method, after_z) = try_escalated_activation(&win, main_hwnd, z);
                    if method != ActivationMethod::Failed {
                        stop_taskbar_flash(main_hwnd);
                        crate::emit_shell_focus(&app_for_main, true);
                    }
                    log::info!(
                        "show_main post-check ({reason}): итог retry method={} {}",
                        method.as_str(),
                        after_z.log_fragment()
                    );
                }
            }
        });
    });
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

    /// Выбор единственной команды `ShowWindow` по канону Chromium (#1977).
    #[test]
    fn выбор_команды_показа_не_делает_лишний_maximize() {
        // Скрытое уже максимизированное окно — чистый SW_SHOW.
        assert_eq!(
            select_reveal_show_action(false, false, true, true),
            RevealShowAction::Show
        );
        // Скрытое окно с флагом restore_max, но без WS_MAXIMIZE — SW_SHOWMAXIMIZED.
        assert_eq!(
            select_reveal_show_action(false, false, false, true),
            RevealShowAction::ShowMaximized
        );
        // Скрытое обычное окно — SW_SHOW.
        assert_eq!(
            select_reveal_show_action(false, false, false, false),
            RevealShowAction::Show
        );
        // Свёрнутое окно, которое было максимизировано — SW_SHOWMAXIMIZED.
        assert_eq!(
            select_reveal_show_action(true, true, false, true),
            RevealShowAction::ShowMaximized
        );
        assert_eq!(
            select_reveal_show_action(false, true, false, true),
            RevealShowAction::ShowMaximized
        );
        // Свёрнутое обычное окно — SW_RESTORE.
        assert_eq!(
            select_reveal_show_action(true, true, false, false),
            RevealShowAction::Restore
        );
        // Уже видимое не-свёрнутое окно — ShowWindow не вызываем.
        assert_eq!(
            select_reveal_show_action(true, false, true, false),
            RevealShowAction::None
        );
    }

    /// Политика пост-проверки +80 мс (#1977): дотягиваем откаты DWM, не мешаем пользователю.
    #[test]
    fn пост_проверка_уважает_ввод_пользователя_и_ловит_zorder_баг() {
        // Всё хорошо — пропускаем.
        assert_eq!(
            decide_post_check_action(true, false, true, true, 100, 100),
            PostCheckAction::Skip
        );
        // Окно скрыли в трей или свернули — пропускаем.
        assert_eq!(
            decide_post_check_action(false, false, false, false, 100, 100),
            PostCheckAction::Skip
        );
        assert_eq!(
            decide_post_check_action(true, true, false, false, 100, 100),
            PostCheckAction::Skip
        );
        // Главный баг 19:03:51: fg == main, но чужие окна выше — поднимаем Z-order.
        assert_eq!(
            decide_post_check_action(true, false, true, false, 100, 150),
            PostCheckAction::RaiseZOrderOnly
        );
        // Foreground слетел без ввода пользователя — повторяем каскад.
        assert_eq!(
            decide_post_check_action(true, false, false, false, 100, 100),
            PostCheckAction::RetryActivation
        );
        // Пользователь сам кликнул в другое окно — не трогаем.
        assert_eq!(
            decide_post_check_action(true, false, false, false, 100, 101),
            PostCheckAction::Skip
        );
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
