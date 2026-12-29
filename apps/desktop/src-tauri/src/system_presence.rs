//! Детектор активности пользователя на уровне всего ПК для статуса присутствия
//! («В сети» / «Отошёл», #1316).
//!
//! В отличие от `activity.rs` (который намеренно игнорирует движение мыши ради
//! угасания попапов), здесь используется штатный таймер бездействия Windows
//! (`GetLastInputInfo` + `GetTickCount` с безопасным 32-битным переполнением)
//! и состояние текущей сессии (`WTSQuerySessionInformationW` / `WTSSessionInfoEx`):
//! - работа в любых программах (AutoCAD/Revit/Excel) при Nodus в трее держит
//!   статус «В сети»;
//! - 5 минут без ввода (мышь, колесо, клики, клавиши) → «Отошёл»;
//! - блокировка экрана (`Win+L`) или отключение RDP → «Отошёл» мгновенно (≤ 2 с).
//!
//! Никакие клавиши, названия окон и история активности не логируются и не
//! сохраняются — в портал уходит только булевый переход `system-activity`.

use std::ffi::c_void;
use std::mem::size_of;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::AppHandle;
use windows::core::PWSTR;
use windows::Win32::System::RemoteDesktop::{
    WTSActive, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_CONNECTSTATE_CLASS, WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

use crate::{bridge, portal};

/// Порог бездействия всего ПК, после которого статус переходит в «Отошёл»
/// (5 минут — зеркало `PRESENCE_AWAY_AFTER_MS` на gateway, #772 / #1316).
pub const IDLE_AWAY_MS: u32 = 5 * 60 * 1_000;

/// Интервал опроса состояния сессии и простоя ПК (2 секунды — блокировка
/// `Win+L` и возврат к ПК доставляются почти мгновенно без нагрузки на CPU).
const POLL_INTERVAL_MS: u64 = 2_000;
/// Сколько подряд сбоев WTS нужно для перевода присутствия в `locked: true` (#1844):
/// одиночный транзиентный сбой `WTSQuerySessionInformationW` не сбрасывает статус в «Отошёл».
const WTS_FAILURES_TO_LOCK: u32 = 2;

/// Состояние фонового поллера присутствия: последний снимок и счётчик подряд идущих сбоев WTS.
struct PollState {
    last: Option<PresenceSample>,
    wts_failures: u32,
}

/// Состояние поллера активности/блокировки ПК (дедуп событий в портал + защита от одиночного сбоя WTS).
static POLL_STATE: Mutex<PollState> = Mutex::new(PollState {
    last: None,
    wts_failures: 0,
});
/// Флаг однократного логирования сбоя WTS, чтобы не засорять журнал каждые 2 с.
static WTS_ERR_LOGGED: AtomicBool = AtomicBool::new(false);
/// Флаг однократного логирования сбоя `SHQueryUserNotificationState`.
static QUNS_ERR_LOGGED: AtomicBool = AtomicBool::new(false);
/// Настройка пользователя из «Мессенджер → Настройка» (#1844): скрывать ли попапы
/// во время презентаций, полноэкранных окон и записи экрана (по умолчанию `true`).
static SUPPRESS_POPUPS_ON_BUSY: AtomicBool = AtomicBool::new(true);

/// Снимок текущей системной активности ПК.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PresenceSample {
    /// Истина, если сотрудник сейчас за ПК (сессия не заблокирована и простой < 5 мин).
    active: bool,
    /// Истина, если экран заблокирован (`Win+L`) или RDP-сессия отключена.
    locked: bool,
}

/// RAII-обёртка над буфером памяти, выделенным `WTSQuerySessionInformationW`:
/// гарантирует вызов `WTSFreeMemory` при любом пути выхода из функции.
struct WtsBufferGuard(*mut c_void);

impl Drop for WtsBufferGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                WTSFreeMemory(self.0);
            }
        }
    }
}

/// Разница 32-битных тиков Windows с корректным переполнением (~49.7 суток).
pub(crate) fn elapsed_ticks_ms(now_tick: u32, last_input_tick: u32) -> u32 {
    now_tick.wrapping_sub(last_input_tick)
}

/// Определяет по полям `WTSINFOEX_LEVEL1_W`, заблокирована ли или отключена сессия.
///
/// На Windows 10/11 (целевые ОС оболочки): `WTS_SESSIONSTATE_LOCK` (0) = экран
/// заблокирован (`Win+L`), `WTS_SESSIONSTATE_UNLOCK` (1) = разблокирован.
/// Любое состояние подключения кроме `WTSActive` (например, `WTSDisconnected`
/// при закрытии окна RDP) также означает отсутствие пользователя за экраном.
pub(crate) fn session_flags_locked(state: WTS_CONNECTSTATE_CLASS, session_flags: i32) -> bool {
    if state != WTSActive {
        return true;
    }
    session_flags as u32 == WTS_SESSIONSTATE_LOCK
}

/// Чистая функция расчёта активности ПК по флагу блокировки и времени простоя.
pub(crate) fn evaluate_active(
    session_locked: bool,
    idle_ms: Option<u32>,
    away_after_ms: u32,
) -> bool {
    if session_locked {
        return false;
    }
    // Если ОС временно не отдала время ввода, но сессия открыта — не ломаем
    // статус ложным «Отошёл».
    idle_ms.is_none_or(|ms| ms < away_after_ms)
}

/// Время простоя текущей пользовательской сессии (мс) по `GetLastInputInfo`.
fn system_idle_ms() -> Option<u32> {
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let ok = unsafe { GetLastInputInfo(&mut info) }.as_bool();
    if !ok {
        return None;
    }
    let now_tick = unsafe { GetTickCount() };
    Some(elapsed_ticks_ms(now_tick, info.dwTime))
}

/// Запрос состояния текущей сессии Windows (локальной или RDP) через WTS.
/// Возвращает `Some(true)` при блокировке экрана или отключении RDP.
fn is_session_locked() -> Option<bool> {
    let mut raw_ptr = PWSTR(null_mut());
    let mut bytes_returned: u32 = 0;
    let res = unsafe {
        WTSQuerySessionInformationW(
            Some(WTS_CURRENT_SERVER_HANDLE),
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut raw_ptr,
            &mut bytes_returned,
        )
    };
    if let Err(e) = res {
        if !WTS_ERR_LOGGED.swap(true, Ordering::Relaxed) {
            log::warn!("системная активность: WTSQuerySessionInformationW не ответил: {e}");
        }
        return None;
    }
    let _guard = WtsBufferGuard(raw_ptr.0 as *mut c_void);
    if raw_ptr.0.is_null() || (bytes_returned as usize) < size_of::<WTSINFOEXW>() {
        return None;
    }
    // SAFETY: Windows гарантирует выровненный буфер `WTSINFOEXW` длиной >= `size_of::<WTSINFOEXW>()`,
    // а при `Level == 1` активен вариант union `WTSInfoExLevel1`.
    let (state, flags) = unsafe {
        let info = &*(raw_ptr.0 as *const WTSINFOEXW);
        if info.Level != 1 {
            return None;
        }
        let level1 = &info.Data.WTSInfoExLevel1;
        (level1.SessionState, level1.SessionFlags)
    };
    Some(session_flags_locked(state, flags))
}

/// Интерпретирует результат Win32-пробы блокировки: при ошибке WTS (`None`)
/// возвращает `true` (fail-closed, W15-11), чтобы не снимать защиту приватности попапов.
fn resolve_locked_from_probe(probe: Option<bool>) -> bool {
    probe.unwrap_or(true)
}

/// Интерпретация пробы WTS для поллинга присутствия (#1844):
/// одиночный транзиентный сбой `None` сохраняет предыдущее состояние `prev_locked`,
/// чтобы не мигать статусом «Отошёл» и не сбрасывать `lastInputAt`; перевод в
/// `locked: true` происходит после `WTS_FAILURES_TO_LOCK` (2) сбоев подряд.
pub(crate) fn resolve_polled_locked(
    probe: Option<bool>,
    prev_locked: bool,
    consecutive_failures: &mut u32,
) -> bool {
    match probe {
        Some(locked) => {
            *consecutive_failures = 0;
            locked
        }
        None => {
            *consecutive_failures = consecutive_failures.saturating_add(1);
            if *consecutive_failures >= WTS_FAILURES_TO_LOCK {
                true
            } else {
                prev_locked
            }
        }
    }
}

/// Снимает актуальное состояние активности ПК (сессия + таймер простоя) с учётом
/// защиты от одиночного сбоя WTS при поллинге присутствия (#1844).
/// Возвращает `(снимок, изменился_ли, разблокировался_ли_экран)`.
fn sample_presence_polled() -> (PresenceSample, bool, bool) {
    let wts_probe = is_session_locked();
    let idle_raw = system_idle_ms();
    let mut state = POLL_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let prev = state.last;
    let prev_locked = prev.is_some_and(|s| s.locked);
    let locked = resolve_polled_locked(wts_probe, prev_locked, &mut state.wts_failures);
    let idle = if locked { None } else { idle_raw };
    let active = evaluate_active(locked, idle, IDLE_AWAY_MS);
    let sample = PresenceSample { active, locked };
    state.last = Some(sample);
    (sample, prev != Some(sample), prev_locked && !locked)
}

/// Отправляет событие `system-activity` (включая признак блокировки экрана/RDP, #1516) в портал.
fn push_state(app: &AppHandle, sample: PresenceSample) {
    bridge::push_to_portal(
        app,
        "system-activity",
        &serde_json::json!({ "active": sample.active, "locked": sample.locked }),
    );
}

/// Возвращает `true`, если пользовательская сессия Windows сейчас заблокирована (`Win+L` / RDP).
/// Опрашивает Win32 напрямую без кэша и работает fail-closed при ошибке WTS (W15-11).
pub(crate) fn is_locked() -> bool {
    resolve_locked_from_probe(is_session_locked())
}

/// Возвращает текущее значение настройки скрытия попапов при занятости экрана (#1844).
pub(crate) fn is_suppress_popups_on_busy() -> bool {
    SUPPRESS_POPUPS_ON_BUSY.load(Ordering::Relaxed)
}

/// Сбрасывает настройку скрытия попапов обратно в безопасный дефолт (`true`)
/// при выходе из аккаунта / смене пользователя на общем ПК (`clear_session_ui`, #1844).
pub(crate) fn reset_suppress_popups_on_busy() {
    SUPPRESS_POPUPS_ON_BUSY.store(true, Ordering::Relaxed);
}

/// Обновляет настройку скрытия попапов при демонстрации/записи экрана из портала (#1844).
/// При отключении немедленно выгружает отложенную очередь `pending`, если экран не заблокирован.
pub(crate) fn set_suppress_popups_on_busy(app: &AppHandle, enabled: bool) {
    let prev = SUPPRESS_POPUPS_ON_BUSY.swap(enabled, Ordering::Relaxed);
    if prev != enabled {
        log::info!("настройка скрытия попапов при демонстрации/записи экрана: enabled={enabled}");
    }
    if !enabled && !is_locked() {
        crate::popups::flush_pending_if_allowed(app);
    }
}

/// Чистая политика интерпретации `QUERY_USER_NOTIFICATION_STATE` (#1844, модель Telegram Desktop):
/// - `QUNS_NOT_PRESENT` (блокировка/скринсейвер) — запрещено всегда;
/// - `QUNS_QUIET_TIME` (Windows «Не беспокоить» / Focus Assist) — разрешено всегда
///   (попапы Nodus намеренно пробивают системный DND, для тишины есть DND портала);
/// - `QUNS_BUSY` / `QUNS_RUNNING_D3D_FULL_SCREEN` / `QUNS_PRESENTATION_MODE` — запрещено,
///   только пока включён тумблер `suppress_on_busy`;
/// - `QUNS_ACCEPTS_NOTIFICATIONS` / `QUNS_APP` — разрешено.
#[cfg(windows)]
pub(crate) fn accepts_quns_state(
    state: windows::Win32::UI::Shell::QUERY_USER_NOTIFICATION_STATE,
    suppress_on_busy: bool,
) -> bool {
    use windows::Win32::UI::Shell::{
        QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_BUSY, QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE,
        QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    if state == QUNS_NOT_PRESENT {
        return false;
    }
    if state == QUNS_ACCEPTS_NOTIFICATIONS || state == QUNS_APP || state == QUNS_QUIET_TIME {
        return true;
    }
    if state == QUNS_BUSY
        || state == QUNS_RUNNING_D3D_FULL_SCREEN
        || state == QUNS_PRESENTATION_MODE
    {
        return !suppress_on_busy;
    }
    !suppress_on_busy
}

/// Проверяет через Win32 `SHQueryUserNotificationState`, допускает ли состояние экрана
/// показ всплывающей карточки (с учётом настройки `suppress_popups_on_busy`, #1844).
#[cfg(windows)]
fn os_accepts_notifications() -> bool {
    use windows::Win32::UI::Shell::SHQueryUserNotificationState;
    let suppress_on_busy = is_suppress_popups_on_busy();
    match unsafe { SHQueryUserNotificationState() } {
        Ok(state) => accepts_quns_state(state, suppress_on_busy),
        Err(e) => {
            if !QUNS_ERR_LOGGED.swap(true, Ordering::Relaxed) {
                log::warn!("SHQueryUserNotificationState не ответил: {e}");
            }
            // Блокировка экрана (Win+L/RDP) отдельно проверяется через `is_locked()`;
            // сбой QUNS не должен навечно отключать все уведомления портала.
            true
        }
    }
}

#[cfg(not(windows))]
fn os_accepts_notifications() -> bool {
    true
}

/// Можно ли прямо сейчас показывать `always-on-top` попап поверх экрана (W15-11, #1844):
/// запрещено всегда при блокировке ОС (`Win+L`/RDP) и при демонстрации/записи экрана,
/// если включена пользовательская настройка «Скрывать карточки при демонстрации и записи экрана».
pub(crate) fn can_show_popups() -> bool {
    !is_locked() && os_accepts_notifications()
}

/// Один шаг фонового опроса: пушит событие в портал только при фактической смене
/// активности или статуса блокировки сессии; при разблокировке экрана запускает
/// восстановление плашки таймера (#2014).
fn poll_once(app: &AppHandle) {
    let (sample, changed, unlocked) = sample_presence_polled();
    if changed {
        log::info!(
            "системная активность: active={} locked={}",
            sample.active,
            sample.locked
        );
        if portal::is_ready(app) {
            push_state(app, sample);
        }
    }
    if unlocked {
        crate::timer_widget::schedule_recovery(app, "session_unlock");
    }
    if !sample.locked && can_show_popups() {
        crate::popups::flush_pending_if_allowed(app);
    }
}

/// Запускает фоновый поток опроса системной активности ПК (один раз на старте).
pub fn start(app: AppHandle) {
    // Инициализируем начальное значение сразу, чтобы первый тик не шумел лишним переходом.
    let _ = sample_presence_polled();
    let spawned = std::thread::Builder::new()
        .name("system-presence".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
            poll_once(&app);
        });
    if let Err(e) = spawned {
        log::warn!("поток системной активности не запущен: {e}");
    }
}

/// Вызывается на `shell_ready` (старт или F5 портала): снимает свежий статус
/// ПК и безусловно доставляет его порталу, переключая веб-модель в системный режим.
pub fn on_portal_ready(app: &AppHandle) {
    let (sample, _, _) = sample_presence_polled();
    push_state(app, sample);
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::RemoteDesktop::{
        WTSDisconnected, WTS_SESSIONSTATE_UNKNOWN, WTS_SESSIONSTATE_UNLOCK,
    };

    /// Переполнение 32-битного GetTickCount (~49.7 суток) не должно ломать расчёт простоя.
    #[test]
    fn elapsed_ticks_handles_u32_wraparound() {
        assert_eq!(elapsed_ticks_ms(10_500, 10_000), 500);
        assert_eq!(elapsed_ticks_ms(10_000, 10_000), 0);
        // Переход через u32::MAX: 1000 мс до границы + 1 тик переполнения + 500 мс после = 1501 мс.
        assert_eq!(elapsed_ticks_ms(500, u32::MAX - 1_000), 1_501);
    }

    /// Порог 5 минут, блокировка экрана и fallback при отсутствии данных ОС.
    #[test]
    fn evaluate_active_respects_lock_and_threshold() {
        assert!(evaluate_active(false, Some(0), IDLE_AWAY_MS));
        assert!(evaluate_active(false, Some(IDLE_AWAY_MS - 1), IDLE_AWAY_MS));
        assert!(!evaluate_active(false, Some(IDLE_AWAY_MS), IDLE_AWAY_MS));
        assert!(!evaluate_active(
            false,
            Some(IDLE_AWAY_MS + 60_000),
            IDLE_AWAY_MS
        ));
        // Блокировка экрана (Win+L) мгновенно переводит в неактивность даже при 0 мс простоя.
        assert!(!evaluate_active(true, Some(0), IDLE_AWAY_MS));
        assert!(!evaluate_active(true, None, IDLE_AWAY_MS));
        // Если ОС не вернула время ввода, но сессия открыта — безопасный дефолт true.
        assert!(evaluate_active(false, None, IDLE_AWAY_MS));
    }

    /// Флаги сессии Windows 10/11: LOCK и отключение RDP считаются блокировкой.
    #[test]
    fn session_flags_detect_lock_and_rdp_disconnect() {
        assert!(!session_flags_locked(
            WTSActive,
            WTS_SESSIONSTATE_UNLOCK as i32
        ));
        assert!(!session_flags_locked(
            WTSActive,
            WTS_SESSIONSTATE_UNKNOWN as i32
        ));
        assert!(session_flags_locked(
            WTSActive,
            WTS_SESSIONSTATE_LOCK as i32
        ));
        assert!(session_flags_locked(
            WTSDisconnected,
            WTS_SESSIONSTATE_UNLOCK as i32
        ));
    }

    /// Ошибка опроса WTS (`None`) в `is_locked()` трактуется fail-closed (W15-11),
    /// а в поллинге присутствия одиночный сбой не сбрасывает статус — нужен второй подряд (#1844).
    #[test]
    fn probe_error_defaults_to_locked_fail_closed() {
        assert!(resolve_locked_from_probe(None));
        assert!(resolve_locked_from_probe(Some(true)));
        assert!(!resolve_locked_from_probe(Some(false)));

        let mut failures = 0;
        // Одиночный сбой сохраняет предыдущее `false` (не мигает «Отошёл»).
        assert!(!resolve_polled_locked(None, false, &mut failures));
        assert_eq!(failures, 1);
        // Успешный ответ сбрасывает счётчик.
        assert!(!resolve_polled_locked(Some(false), false, &mut failures));
        assert_eq!(failures, 0);
        // Два сбоя подряд переводят поллер в `locked: true`.
        assert!(!resolve_polled_locked(None, false, &mut failures));
        assert!(resolve_polled_locked(None, false, &mut failures));
        assert_eq!(failures, 2);
    }

    /// Политика QUNS (#1844): Windows «Не беспокоить» не блокирует Nodus,
    /// `Win+L`/`QUNS_NOT_PRESENT` блокирует всегда, а `BUSY`/`PRESENTATION`/`D3D`
    /// управляются настройкой `suppress_on_busy`.
    #[test]
    fn quns_policy_respects_toggle_and_allows_quiet_time() {
        use windows::Win32::UI::Shell::{
            QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, QUNS_BUSY, QUNS_NOT_PRESENT,
            QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN,
        };
        assert!(accepts_quns_state(QUNS_ACCEPTS_NOTIFICATIONS, true));
        assert!(accepts_quns_state(QUNS_APP, true));
        assert!(accepts_quns_state(QUNS_QUIET_TIME, true));
        assert!(accepts_quns_state(QUNS_QUIET_TIME, false));
        assert!(!accepts_quns_state(QUNS_NOT_PRESENT, true));
        assert!(!accepts_quns_state(QUNS_NOT_PRESENT, false));

        // При включённом тумблере демонстрация/запись/полноэкранный режим скрывают попапы.
        assert!(!accepts_quns_state(QUNS_BUSY, true));
        assert!(!accepts_quns_state(QUNS_PRESENTATION_MODE, true));
        assert!(!accepts_quns_state(QUNS_RUNNING_D3D_FULL_SCREEN, true));

        // При выключенном тумблере попапы показываются поверх записи экрана и полноэкранных окон.
        assert!(accepts_quns_state(QUNS_BUSY, false));
        assert!(accepts_quns_state(QUNS_PRESENTATION_MODE, false));
        assert!(accepts_quns_state(QUNS_RUNNING_D3D_FULL_SCREEN, false));
    }

    /// Живой вызов Win32 API на Windows-хосте: не падает и возвращает валидный простой.
    #[test]
    fn win32_probes_succeed_on_windows() {
        assert!(system_idle_ms().is_some());
        let _ = is_session_locked();
    }
}
