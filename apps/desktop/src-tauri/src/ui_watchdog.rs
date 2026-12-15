//! Сверхлёгкий сторож зависаний главного UI-потока оболочки (#1577).
//!
//! Фоновый поток `ui-watchdog` раз в 5 с ставит в очередь главного потока
//! пустое замыкание с одной атомарной записью. При зависании новый пинг в
//! очередь не добавляется (`pending_seq`), скачки времени после сна/гибернации
//! ОС отфильтровываются, а повторные записи идут с антиспамом
//! (10 с → 30 с → 60 с → каждые 5 мин) до фиксации момента отвисания.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use tauri::AppHandle;

/// Интервал одного тика сторожа главного UI-потока в секундах.
const WATCHDOG_TICK_SECS: u64 = 5;

/// Порог скачка реального времени между тиками (в секундах), трактуемый как
/// сон или гибернация ОС, чтобы не давать ложных предупреждений при пробуждении.
const SLEEP_GAP_THRESHOLD_SECS: u64 = WATCHDOG_TICK_SECS * 3;

/// Последний номер пинга, успешно обработанный главным UI-потоком.
static LAST_PONG_SEQ: AtomicU64 = AtomicU64::new(0);

/// Признак остановки сторожа при штатном выходе из приложения (`RunEvent::Exit`).
static WATCHDOG_STOP: AtomicBool = AtomicBool::new(false);

/// Признак однократного запуска фонового потока сторожа.
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);

/// Действие, которое сторож главного потока должен выполнить на очередном тике.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WatchdogAction {
    /// Главный поток здоров — отправить очередной атомарный пинг.
    SendPing(u64),
    /// Главный поток отвис после зафиксированного зависания — залогировать
    /// восстановление и отправить новый пинг.
    RecoveredAndPing { elapsed_secs: u64, next_seq: u64 },
    /// Главный поток не отвечает дольше очередного порога — записать предупреждение.
    ReportHang { elapsed_secs: u64 },
    /// Пинг уже в полёте, порог отчёта ещё не достигнут (новый пинг не шлём).
    Wait,
}

/// Чистая конечная машина сторожа зависаний главного UI-потока.
/// Покрыта детерминированными юнит-тестами без потоков и таймеров.
#[derive(Debug, Clone)]
pub(crate) struct WatchdogTracker {
    /// Следующий монотонный номер пинга.
    next_seq: u64,
    /// Номер пинга, отправленного в главный поток и ещё не получившего ответ.
    pending_seq: Option<u64>,
    /// Число последовательных тиков без ответа на текущий пинг.
    missed_ticks: u32,
    /// Флаг: по текущему зависанию уже было записано хотя бы одно предупреждение.
    reported_hang: bool,
    /// Порог в тиках для следующего предупреждения (антиспам: 2 → 6 → 12 → +60).
    next_report_ticks: u32,
}

impl WatchdogTracker {
    /// Создаёт новый трекер в исходном состоянии (первый порог — 2 тика = 10 с).
    pub(crate) fn new() -> Self {
        Self {
            next_seq: 1,
            pending_seq: None,
            missed_ticks: 0,
            reported_hang: false,
            next_report_ticks: 2,
        }
    }

    /// Обрабатывает один тик сторожа по последнему подтверждённому номеру пинга
    /// и фактической длительности интервала с прошлого тика.
    pub(crate) fn on_tick(&mut self, last_pong_seq: u64, wall_elapsed_secs: u64) -> WatchdogAction {
        match self.pending_seq {
            None => {
                let seq = self.allocate_seq();
                self.pending_seq = Some(seq);
                WatchdogAction::SendPing(seq)
            }
            Some(pending) if last_pong_seq >= pending => {
                let recovered_secs = self
                    .reported_hang
                    .then(|| u64::from(self.missed_ticks) * WATCHDOG_TICK_SECS);
                self.missed_ticks = 0;
                self.reported_hang = false;
                self.next_report_ticks = 2;
                let seq = self.allocate_seq();
                self.pending_seq = Some(seq);
                match recovered_secs {
                    Some(elapsed_secs) => WatchdogAction::RecoveredAndPing {
                        elapsed_secs,
                        next_seq: seq,
                    },
                    None => WatchdogAction::SendPing(seq),
                }
            }
            Some(_) => {
                // После сна или гибернации ОС даём главному потоку шанс проснуться,
                // не накапливая ложные пропуски и не дублируя пинг в очередь.
                // Если зависание уже было зафиксировано до сна (`reported_hang`),
                // накопленную длительность не обнуляем, чтобы не выдать `~0 с`.
                if wall_elapsed_secs > SLEEP_GAP_THRESHOLD_SECS {
                    if !self.reported_hang {
                        self.missed_ticks = 0;
                    }
                    return WatchdogAction::Wait;
                }
                self.missed_ticks = self.missed_ticks.saturating_add(1);
                if self.missed_ticks >= self.next_report_ticks {
                    self.reported_hang = true;
                    let elapsed_secs = u64::from(self.missed_ticks) * WATCHDOG_TICK_SECS;
                    self.next_report_ticks = next_hang_report_threshold(self.next_report_ticks);
                    WatchdogAction::ReportHang { elapsed_secs }
                } else {
                    WatchdogAction::Wait
                }
            }
        }
    }

    /// Выделяет очередной монотонный номер пинга.
    fn allocate_seq(&mut self) -> u64 {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        seq
    }
}

/// Ступеньки антиспама для повторных предупреждений о длительном зависании:
/// 10 с (2 тика) → 30 с (6) → 60 с (12) → далее каждые 5 минут (+60 тиков).
fn next_hang_report_threshold(current_ticks: u32) -> u32 {
    match current_ticks {
        0..=2 => 6,
        3..=6 => 12,
        _ => current_ticks.saturating_add(60),
    }
}

/// Запускает фоновый поток сторожа зависаний главного UI-потока (однократно).
pub(crate) fn start(app: AppHandle) {
    if WATCHDOG_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    WATCHDOG_STOP.store(false, Ordering::Release);
    if let Err(err) = std::thread::Builder::new()
        .name("ui-watchdog".into())
        .spawn(move || run_loop(app))
    {
        WATCHDOG_STARTED.store(false, Ordering::Release);
        log::warn!("диагностика: не удалось запустить сторож UI-потока: {err}");
    }
}

/// Останавливает фоновый поток сторожа зависаний (вызывается в `RunEvent::Exit`).
pub(crate) fn stop() {
    WATCHDOG_STOP.store(true, Ordering::Release);
}

/// Цикл сторожа главного UI-потока: спит по 1 с для быстрого завершения на выходе,
/// раз в 5 с выполняет один шаг конечной машины `WatchdogTracker`.
fn run_loop(app: AppHandle) {
    let mut tracker = WatchdogTracker::new();
    let mut last_tick_at = Instant::now();
    let mut sub_ticks: u64 = 0;

    while !WATCHDOG_STOP.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_secs(1));
        if WATCHDOG_STOP.load(Ordering::Acquire) {
            break;
        }
        sub_ticks += 1;
        if sub_ticks < WATCHDOG_TICK_SECS {
            continue;
        }
        sub_ticks = 0;

        let now = Instant::now();
        let wall_elapsed = now.saturating_duration_since(last_tick_at).as_secs();
        last_tick_at = now;

        let pong = LAST_PONG_SEQ.load(Ordering::Acquire);
        match tracker.on_tick(pong, wall_elapsed) {
            WatchdogAction::SendPing(seq) => {
                if !dispatch_main_ping(&app, seq) {
                    break;
                }
            }
            WatchdogAction::RecoveredAndPing {
                elapsed_secs,
                next_seq,
            } => {
                log::warn!("диагностика: главный UI-поток отвис через ~{elapsed_secs} с");
                log::logger().flush();
                if !dispatch_main_ping(&app, next_seq) {
                    break;
                }
            }
            WatchdogAction::ReportHang { elapsed_secs } => {
                log::warn!(
                    "диагностика: главный UI-поток не отвечает ~{elapsed_secs} с \
                     (зависание или длительный модальный цикл Win32)"
                );
                log::logger().flush();
            }
            WatchdogAction::Wait => {}
        }
    }
}

/// Ставит в очередь главного потока минимальное замыкание (одна атомарная запись).
/// Возвращает `false`, если event loop уже остановлен.
fn dispatch_main_ping(app: &AppHandle, seq: u64) -> bool {
    app.run_on_main_thread(move || {
        LAST_PONG_SEQ.store(seq, Ordering::Release);
    })
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn штатные_тики_шлют_пинги_без_предупреждений() {
        let mut tracker = WatchdogTracker::new();
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::SendPing(1));
        assert_eq!(tracker.on_tick(1, 5), WatchdogAction::SendPing(2));
        assert_eq!(tracker.on_tick(2, 5), WatchdogAction::SendPing(3));
    }

    #[test]
    fn зависание_фиксируется_с_антиспамом_и_отвисанием() {
        let mut tracker = WatchdogTracker::new();
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::SendPing(1));
        // 5 с — ещё не шумим и новый пинг в очередь не добавляем.
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::Wait);
        // 10 с (2 тика) — первое предупреждение.
        assert_eq!(
            tracker.on_tick(0, 5),
            WatchdogAction::ReportHang { elapsed_secs: 10 }
        );
        for _ in 0..3 {
            assert_eq!(tracker.on_tick(0, 5), WatchdogAction::Wait);
        }
        // 30 с (6 тиков) — второе предупреждение.
        assert_eq!(
            tracker.on_tick(0, 5),
            WatchdogAction::ReportHang { elapsed_secs: 30 }
        );
        // Главный поток обработал seq = 1 → отвисание и свежий пинг seq = 2.
        assert_eq!(
            tracker.on_tick(1, 5),
            WatchdogAction::RecoveredAndPing {
                elapsed_secs: 30,
                next_seq: 2
            }
        );
        assert_eq!(tracker.on_tick(2, 5), WatchdogAction::SendPing(3));
    }

    #[test]
    fn игнорирует_скачок_времени_после_сна_ос() {
        let mut tracker = WatchdogTracker::new();
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::SendPing(1));
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::Wait);
        // Сон ОС (3600 с) сбрасывает счётчик пропусков без ложного отчёта.
        assert_eq!(tracker.on_tick(0, 3600), WatchdogAction::Wait);
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::Wait);
        assert_eq!(
            tracker.on_tick(0, 5),
            WatchdogAction::ReportHang { elapsed_secs: 10 }
        );
    }

    #[test]
    fn сон_во_время_уже_зафиксированного_зависания_не_обнуляет_длительность() {
        let mut tracker = WatchdogTracker::new();
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::SendPing(1));
        assert_eq!(tracker.on_tick(0, 5), WatchdogAction::Wait);
        assert_eq!(
            tracker.on_tick(0, 5),
            WatchdogAction::ReportHang { elapsed_secs: 10 }
        );
        // ОС ушла в сон уже после фиксации зависания — длительность 10 с сохраняется.
        assert_eq!(tracker.on_tick(0, 3600), WatchdogAction::Wait);
        // После пробуждения главный поток ответил — отчёт не деградирует в `~0 с`.
        assert_eq!(
            tracker.on_tick(1, 5),
            WatchdogAction::RecoveredAndPing {
                elapsed_secs: 10,
                next_seq: 2
            }
        );
    }
}
