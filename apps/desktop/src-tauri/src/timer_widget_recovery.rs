//! Чистые политики автовосстановления плашки таймера (#2014):
//! - оценка реального состояния Win32-окна (существование, видимость, topmost,
//!   совпадение фактического `RECT` с целевой геометрией на живом мониторе);
//! - классификация сбоев дочерних процессов WebView2 (`ProcessFailed`);
//! - ограничение частоты автопересоздания при повторяющихся крашах WebView2
//!   (защита от бесконечной петли рестартов);
//! - разбор системных событий питания Windows (`WM_POWERBROADCAST`: классический
//!   сон S3/гибернация и Modern Standby S0ix `GUID_CONSOLE_DISPLAY_STATE`).
//!
//! Модуль не держит глобального состояния и не вызывает Win32 API напрямую —
//! вся логика детерминированно покрыта unit-тестами.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};

/// Фактическое состояние окна плашки в Windows (снятое напрямую из Win32 API,
/// а не из кэша в памяти Rust).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WindowHealthSnapshot {
    /// `IsWindow(hwnd)` — существует ли системный дескриптор окна.
    pub(crate) window_exists: bool,
    /// `IsWindowVisible(hwnd)` — видимо ли окно в ОС.
    pub(crate) is_visible: bool,
    /// Есть ли бит `WS_EX_TOPMOST` в `GWL_EXSTYLE`.
    pub(crate) is_topmost: bool,
    /// Фактический прямоугольник окна `(x, y, w, h)` в физических пикселях (`GetWindowRect`).
    pub(crate) actual_rect: Option<(i32, i32, i32, i32)>,
}

/// Диагностические отклонения, найденные при сверке реального окна с ожидаемым.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct HealthDrift {
    /// Окно скрыто ОС при активном таймере.
    pub(crate) hidden: bool,
    /// У окна потерян флаг `WS_EX_TOPMOST`.
    pub(crate) lost_topmost: bool,
    /// Реальные координаты или размер отличаются от целевой геометрии на живом мониторе.
    pub(crate) moved_or_resized: bool,
}

impl HealthDrift {
    /// Есть ли хотя бы одно фактическое отклонение состояния окна.
    pub(crate) fn any(self) -> bool {
        self.hidden || self.lost_topmost || self.moved_or_resized
    }
}

/// Действие, которое нужно выполнить для восстановления окна плашки.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RecoveryDecision {
    /// Окно живо, находится на месте и переутверждение не требуется.
    Healthy,
    /// Принудительно вернуть окно в композицию DWM (`SetWindowPos(HWND_TOPMOST, ...)`)
    /// и при необходимости показать/переставить на целевые координаты.
    Reassert {
        /// Обнаруженные фактические отклонения (нужны для логирования без спама).
        drift: HealthDrift,
    },
    /// Окно умерло в ОС (`!IsWindow`) — требуется пересоздание с текущим состоянием таймера.
    Recreate,
}

/// Решает, нужно ли восстанавливать или пересоздавать окно плашки по его
/// реальному снимку Win32 и целевой геометрии `(x, y, w, h)`.
///
/// При `force_reassert = true` (сон/пробуждение, включение экрана, разблокировка,
/// смена дисплеев, перезапуск `explorer.exe`, периодический keep-alive) возвращает
/// `Reassert` даже при пустом `drift`: у прозрачных `WS_EX_LAYERED | WS_EX_TOPMOST`
/// окон DWM может прекратить present кадра при формально нормальных флагах Win32,
/// и только явный `SetWindowPos(HWND_TOPMOST, ...)` возвращает окно на экран.
pub(crate) fn evaluate_window_health(
    snapshot: WindowHealthSnapshot,
    target_place: (i32, i32, i32, i32),
    force_reassert: bool,
) -> RecoveryDecision {
    if !snapshot.window_exists {
        return RecoveryDecision::Recreate;
    }
    let drift = HealthDrift {
        hidden: !snapshot.is_visible,
        lost_topmost: !snapshot.is_topmost,
        moved_or_resized: snapshot.actual_rect != Some(target_place),
    };
    if force_reassert || drift.any() {
        RecoveryDecision::Reassert { drift }
    } else {
        RecoveryDecision::Healthy
    }
}

/// Реакция на событие `ICoreWebView2::ProcessFailed` в окне плашки таймера.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WebViewFailureAction {
    /// Вспомогательный процесс (utility/sandbox/ppapi) — не влияет на отрисовку пилюли.
    Ignore,
    /// Упал GPU-процесс: WebView2 перезапускает его сам, но прозрачная DWM-поверхность
    /// после потери GPU-контекста может остаться пустой — переутверждаем композицию.
    Reassert,
    /// Упал или завис browser/renderer-процесс: контроллер WebView2 мёртв или показывает
    /// пустой кадр — окно плашки нужно пересоздать.
    Recreate,
}

/// Определяет стратегию восстановления плашки по типу сбоя WebView2.
pub(crate) fn classify_process_failure(
    kind: COREWEBVIEW2_PROCESS_FAILED_KIND,
) -> WebViewFailureAction {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
        | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
        | COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
        | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
            WebViewFailureAction::Recreate
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => WebViewFailureAction::Reassert,
        _ => WebViewFailureAction::Ignore,
    }
}

/// Защита от бесконечной петли автопересоздания плашки при системном сбое WebView2:
/// допускает не более `max_restarts` пересозданий в скользящем окне `window`.
pub(crate) struct RestartLimiter {
    /// Максимум разрешённых пересозданий в окне.
    max_restarts: usize,
    /// Длительность скользящего окна.
    window: Duration,
    /// Временные метки последних разрешённых пересозданий.
    timestamps: VecDeque<Instant>,
}

impl RestartLimiter {
    /// Создаёт новый ограничитель с заданным лимитом и окном.
    pub(crate) fn new(max_restarts: usize, window: Duration) -> Self {
        Self {
            max_restarts,
            window,
            timestamps: VecDeque::new(),
        }
    }

    /// Проверяет, разрешено ли очередное пересоздание в момент `now`, и фиксирует его.
    pub(crate) fn allow(&mut self, now: Instant) -> bool {
        while let Some(&oldest) = self.timestamps.front() {
            if now.saturating_duration_since(oldest) >= self.window {
                self.timestamps.pop_front();
            } else {
                break;
            }
        }
        if self.timestamps.len() >= self.max_restarts {
            return false;
        }
        self.timestamps.push_back(now);
        true
    }

    /// Сбрасывает историю ограничений (например, при новом старте таймера от пользователя).
    pub(crate) fn reset(&mut self) {
        self.timestamps.clear();
    }
}

/// Значимое событие питания Windows, требующее восстановления плашки таймера.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PowerRecoveryTrigger {
    /// Выход из классического сна S3 / гибернации (`PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND`).
    Resume,
    /// Включение экрана после гашения или Modern Standby S0ix (`GUID_CONSOLE_DISPLAY_STATE == 1`).
    DisplayOn,
}

/// Константа `PBT_APMRESUMESUSPEND` из Win32 API.
pub(crate) const PBT_APMRESUMESUSPEND_U32: u32 = 0x0007;
/// Константа `PBT_APMRESUMEAUTOMATIC` из Win32 API.
pub(crate) const PBT_APMRESUMEAUTOMATIC_U32: u32 = 0x0012;
/// Константа `PBT_POWERSETTINGCHANGE` из Win32 API.
pub(crate) const PBT_POWERSETTINGCHANGE_U32: u32 = 0x8013;
/// Значение `PowerMonitorOn` для `GUID_CONSOLE_DISPLAY_STATE` (0 = Off, 1 = On, 2 = Dimmed).
pub(crate) const CONSOLE_DISPLAY_ON: u32 = 1;

/// Классифицирует `wparam` сообщения `WM_POWERBROADCAST` и опциональное значение
/// состояния дисплея `GUID_CONSOLE_DISPLAY_STATE`.
pub(crate) fn classify_power_broadcast(
    wparam: usize,
    console_display_state: Option<u32>,
) -> Option<PowerRecoveryTrigger> {
    match wparam as u32 {
        PBT_APMRESUMEAUTOMATIC_U32 | PBT_APMRESUMESUSPEND_U32 => Some(PowerRecoveryTrigger::Resume),
        PBT_POWERSETTINGCHANGE_U32 if console_display_state == Some(CONSOLE_DISPLAY_ON) => {
            Some(PowerRecoveryTrigger::DisplayOn)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED;

    #[test]
    fn умершее_окно_всегда_требует_пересоздания() {
        let dead = WindowHealthSnapshot {
            window_exists: false,
            is_visible: false,
            is_topmost: false,
            actual_rect: None,
        };
        assert_eq!(
            evaluate_window_health(dead, (885, 0, 400, 40), false),
            RecoveryDecision::Recreate
        );
        assert_eq!(
            evaluate_window_health(dead, (885, 0, 400, 40), true),
            RecoveryDecision::Recreate
        );
    }

    #[test]
    fn здоровое_окно_без_форса_не_дёргается_а_с_форсом_переутверждается() {
        let target = (885, 0, 400, 40);
        let healthy = WindowHealthSnapshot {
            window_exists: true,
            is_visible: true,
            is_topmost: true,
            actual_rect: Some(target),
        };
        assert_eq!(
            evaluate_window_health(healthy, target, false),
            RecoveryDecision::Healthy
        );
        assert_eq!(
            evaluate_window_health(healthy, target, true),
            RecoveryDecision::Reassert {
                drift: HealthDrift::default()
            }
        );
    }

    #[test]
    fn сдвиг_скрытие_и_потеря_topmost_детектируются_точно() {
        let target = (885, 0, 400, 40);
        let drifted = WindowHealthSnapshot {
            window_exists: true,
            is_visible: false,
            is_topmost: false,
            actual_rect: Some((-32000, -32000, 400, 40)),
        };
        assert_eq!(
            evaluate_window_health(drifted, target, false),
            RecoveryDecision::Reassert {
                drift: HealthDrift {
                    hidden: true,
                    lost_topmost: true,
                    moved_or_resized: true,
                }
            }
        );
    }

    #[test]
    fn классификация_сбоев_webview2_разделяет_пересоздание_и_переутверждение() {
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED),
            WebViewFailureAction::Recreate
        );
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED),
            WebViewFailureAction::Recreate
        );
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED),
            WebViewFailureAction::Recreate
        );
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE),
            WebViewFailureAction::Recreate
        );
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED),
            WebViewFailureAction::Reassert
        );
        assert_eq!(
            classify_process_failure(COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED),
            WebViewFailureAction::Ignore
        );
    }

    #[test]
    fn лимитер_пересозданий_останавливает_петлю_и_отпускает_после_окна() {
        let mut limiter = RestartLimiter::new(3, Duration::from_secs(60));
        let t0 = Instant::now();
        assert!(limiter.allow(t0));
        assert!(limiter.allow(t0 + Duration::from_secs(5)));
        assert!(limiter.allow(t0 + Duration::from_secs(10)));
        // Четвёртый краш за 15 секунд — стоп-кран.
        assert!(!limiter.allow(t0 + Duration::from_secs(15)));
        // Через 60 секунд после первого слот освобождается.
        assert!(limiter.allow(t0 + Duration::from_secs(60)));
        limiter.reset();
        assert!(limiter.allow(t0 + Duration::from_secs(61)));
    }

    #[test]
    fn разбор_событий_питания_ловит_сон_и_включение_экрана_modern_standby() {
        assert_eq!(
            classify_power_broadcast(PBT_APMRESUMEAUTOMATIC_U32 as usize, None),
            Some(PowerRecoveryTrigger::Resume)
        );
        assert_eq!(
            classify_power_broadcast(PBT_APMRESUMESUSPEND_U32 as usize, None),
            Some(PowerRecoveryTrigger::Resume)
        );
        assert_eq!(
            classify_power_broadcast(
                PBT_POWERSETTINGCHANGE_U32 as usize,
                Some(CONSOLE_DISPLAY_ON)
            ),
            Some(PowerRecoveryTrigger::DisplayOn)
        );
        // Погасший или притушенный экран не должен дёргать восстановление.
        assert_eq!(
            classify_power_broadcast(PBT_POWERSETTINGCHANGE_U32 as usize, Some(0)),
            None
        );
        assert_eq!(
            classify_power_broadcast(PBT_POWERSETTINGCHANGE_U32 as usize, Some(2)),
            None
        );
        // Уход в сон (PBT_APMSUSPEND = 0x0004) игнорируется.
        assert_eq!(classify_power_broadcast(0x0004, None), None);
    }
}
