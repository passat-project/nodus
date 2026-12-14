//! Плавный пакетный сдвиг столбика десктопных попапов (#1502).
//!
//! Двигает все живые окна стека (`popup-*` и «Скрыть все») синхронно за один
//! кадр DWM (`BeginDeferWindowPos` → `DeferWindowPos` → `EndDeferWindowPos`) с
//! флагом `SWP_NOSIZE` (размеры окон НЕ меняются — WebView2 не перерисовывает
//! контент, поэтому мерцания краёв при ресайзе не возникает).
//!
//! Тактирование — `DwmFlush()` (частота обновления монитора 60/120/144 Гц);
//! при отсутствии DWM (RDP) — фолбэк 16 мс. При отключённых в Windows
//! анимациях (`SPI_GETCLIENTAREAANIMATION == 0`) окна ставятся мгновенно.
//! В покое фоновый поток спит на `Condvar` (0% CPU).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::UI::WindowsAndMessaging::{
    BeginDeferWindowPos, DeferWindowPos, EndDeferWindowPos, GetWindowRect, IsWindow, SetWindowPos,
    SystemParametersInfoW, SPI_GETCLIENTAREAANIMATION, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
};

/// Длительность плавного подъёма/опускания столбика (мс, модель Telegram Desktop).
pub(crate) const SLIDE_DURATION_MS: u64 = 160;
/// Таймаут ожидания главного потока на один кадр (защита от зависания при выходе).
const FRAME_APPLY_TIMEOUT_MS: u64 = 100;
/// Минимальный интервал шага анимации (мс): защита от busy-loop в RDP/VM,
/// где `DwmFlush()` может возвращать `S_OK` мгновенно (< 0.1 мс).
const MIN_FRAME_MS: u64 = 6;

/// Поколение анимации: инкрементируется при каждом `cancel()` и `animate_to()`,
/// чтобы отменённый кадр в очереди главного потока не перетёр свежий `reposition_all`.
static ANIM_GEN: AtomicU64 = AtomicU64::new(0);

/// Целевая позиция одного окна столбика (физические px; размер не меняется).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SlideTarget {
    pub(crate) hwnd: isize,
    pub(crate) x: i32,
    pub(crate) y: i32,
}

#[derive(Clone, Copy, Debug)]
struct SlideItem {
    hwnd: isize,
    from: (i32, i32),
    to: (i32, i32),
}

struct ActiveSlide {
    generation: u64,
    started: Instant,
    items: Vec<SlideItem>,
}

struct Animator {
    state: Mutex<Option<ActiveSlide>>,
    wake: Condvar,
}

static ANIMATOR: OnceLock<Animator> = OnceLock::new();
static THREAD_STARTED: OnceLock<()> = OnceLock::new();

fn animator() -> &'static Animator {
    ANIMATOR.get_or_init(|| Animator {
        state: Mutex::new(None),
        wake: Condvar::new(),
    })
}

/// Кривая плавного торможения (`ease-out-cubic`): быстрый старт и мягкая посадка.
pub(crate) fn ease_out_cubic(t: f64) -> f64 {
    let clamped = t.clamp(0.0, 1.0);
    1.0 - (1.0 - clamped).powi(3)
}

/// Интерполяция позиции окна по нормализованному прогрессу `0.0..=1.0`.
/// При `progress >= 1.0` гарантирует точное попадание в целевой пиксель.
pub(crate) fn interpolate_pos(from: (i32, i32), to: (i32, i32), progress: f64) -> (i32, i32) {
    if progress >= 1.0 {
        return to;
    }
    let k = ease_out_cubic(progress);
    let x = f64::from(from.0) + f64::from(to.0 - from.0) * k;
    let y = f64::from(from.1) + f64::from(to.1 - from.1) * k;
    (x.round() as i32, y.round() as i32)
}

/// Проверяет системную настройку Windows «Анимация элементов управления внутри окон».
fn animations_enabled() -> bool {
    let mut enabled: i32 = 1;
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&mut enabled as *mut i32).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    ok.is_err() || enabled != 0
}

fn current_window_pos(hwnd: isize) -> Option<(i32, i32)> {
    if hwnd == 0 {
        return None;
    }
    let mut rect = RECT::default();
    let ok = unsafe { GetWindowRect(HWND(hwnd as *mut std::ffi::c_void), &mut rect) };
    ok.ok().map(|()| (rect.left, rect.top))
}

/// Синхронно сдвигает все живые окна батча за один цикл композитора.
/// Вызывается ТОЛЬКО на главном потоке.
fn apply_batch_now(batch: &[SlideTarget]) {
    let live: Vec<SlideTarget> = batch
        .iter()
        .copied()
        .filter(|t| {
            t.hwnd != 0
                && unsafe { IsWindow(Some(HWND(t.hwnd as *mut std::ffi::c_void))).as_bool() }
        })
        .collect();
    if live.is_empty() {
        return;
    }
    let flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
    let applied = unsafe {
        match BeginDeferWindowPos(live.len() as i32) {
            Ok(mut hdwp) => {
                let mut ok = true;
                for item in &live {
                    match DeferWindowPos(
                        hdwp,
                        HWND(item.hwnd as *mut std::ffi::c_void),
                        None,
                        item.x,
                        item.y,
                        0,
                        0,
                        flags,
                    ) {
                        Ok(next) => hdwp = next,
                        Err(_) => {
                            ok = false;
                            break;
                        }
                    }
                }
                ok && EndDeferWindowPos(hdwp).is_ok()
            }
            Err(_) => false,
        }
    };
    if !applied {
        // Фолбэк на поштучный сдвиг, если DeferWindowPos отклонил пакет.
        for item in &live {
            unsafe {
                let _ = SetWindowPos(
                    HWND(item.hwnd as *mut std::ffi::c_void),
                    None,
                    item.x,
                    item.y,
                    0,
                    0,
                    flags,
                );
            }
        }
    }
}

fn apply_batch_on_main_async(app: &AppHandle, batch: Vec<SlideTarget>, generation: u64) {
    let _ = app.run_on_main_thread(move || {
        if ANIM_GEN.load(Ordering::Acquire) != generation {
            return;
        }
        apply_batch_now(&batch);
    });
}

fn apply_batch_on_main_sync(app: &AppHandle, batch: Vec<SlideTarget>, generation: u64) {
    let (tx, rx) = mpsc::sync_channel::<()>(1);
    if app
        .run_on_main_thread(move || {
            if ANIM_GEN.load(Ordering::Acquire) == generation {
                apply_batch_now(&batch);
            }
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.recv_timeout(Duration::from_millis(FRAME_APPLY_TIMEOUT_MS));
    }
}

fn ensure_thread(app: &AppHandle) {
    THREAD_STARTED.get_or_init(|| {
        let app = app.clone();
        std::thread::spawn(move || animator_loop(app));
    });
}

fn animator_loop(app: AppHandle) {
    let anim = animator();
    loop {
        let step: Option<(Vec<SlideTarget>, u64, bool)> = {
            let mut guard = anim
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            while guard.is_none() {
                guard = anim
                    .wake
                    .wait(guard)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            if let Some(active) = guard.as_ref() {
                let elapsed_ms = active.started.elapsed().as_secs_f64() * 1000.0;
                let progress = (elapsed_ms / SLIDE_DURATION_MS as f64).clamp(0.0, 1.0);
                let done = progress >= 1.0;
                let generation = active.generation;
                let batch = active
                    .items
                    .iter()
                    .map(|item| {
                        let (x, y) = interpolate_pos(item.from, item.to, progress);
                        SlideTarget {
                            hwnd: item.hwnd,
                            x,
                            y,
                        }
                    })
                    .collect();
                if done {
                    *guard = None;
                }
                Some((batch, generation, done))
            } else {
                None
            }
        };

        let Some((batch, generation, done)) = step else {
            continue;
        };
        apply_batch_on_main_sync(&app, batch, generation);
        if !done {
            // Синхронизация шага с реальным обновлением экрана (60/120/144 Гц)
            // + минимальный порог кадра против busy-loop в RDP/VM.
            let frame_start = Instant::now();
            let flushed = unsafe { DwmFlush() };
            if flushed.is_err() {
                std::thread::sleep(Duration::from_millis(16));
            } else {
                let min_step = Duration::from_millis(MIN_FRAME_MS);
                let elapsed = frame_start.elapsed();
                if elapsed < min_step {
                    std::thread::sleep(min_step - elapsed);
                }
            }
        }
    }
}

/// Отменяет текущую анимацию сдвига (вызывается перед мгновенной раскладкой).
/// Инкремент `ANIM_GEN` выполняется строго внутри `anim.state.lock()`, чтобы
/// конкурентные вызовы `cancel()`/`animate_to()` не оставляли устаревшее поколение.
pub(crate) fn cancel() {
    let anim = animator();
    let mut guard = anim
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ANIM_GEN.fetch_add(1, Ordering::Release);
    *guard = None;
}

/// Запускает плавный сдвиг столбика к новым позициям (с перехватом на лету).
/// Если сдвиг ≤ 1 px или системные анимации отключены — применяет мгновенно.
pub(crate) fn animate_to(app: &AppHandle, targets: Vec<SlideTarget>) {
    if targets.is_empty() {
        cancel();
        return;
    }
    if !animations_enabled() {
        let generation = {
            let anim = animator();
            let mut guard = anim
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let next_gen = ANIM_GEN.fetch_add(1, Ordering::Release) + 1;
            *guard = None;
            next_gen
        };
        apply_batch_on_main_async(app, targets, generation);
        return;
    }
    let mut items = Vec::with_capacity(targets.len());
    let mut needs_motion = false;
    for target in &targets {
        let from = current_window_pos(target.hwnd).unwrap_or((target.x, target.y));
        if (from.0 - target.x).abs() > 1 || (from.1 - target.y).abs() > 1 {
            needs_motion = true;
        }
        items.push(SlideItem {
            hwnd: target.hwnd,
            from,
            to: (target.x, target.y),
        });
    }
    if !needs_motion {
        let generation = {
            let anim = animator();
            let mut guard = anim
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let next_gen = ANIM_GEN.fetch_add(1, Ordering::Release) + 1;
            *guard = None;
            next_gen
        };
        apply_batch_on_main_async(app, targets, generation);
        return;
    }
    ensure_thread(app);
    let anim = animator();
    let mut guard = anim
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let generation = ANIM_GEN.fetch_add(1, Ordering::Release) + 1;
    *guard = Some(ActiveSlide {
        generation,
        started: Instant::now(),
        items,
    });
    anim.wake.notify_one();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ease_out_cubic_монотонен_и_клампится() {
        assert!((ease_out_cubic(-0.5) - 0.0).abs() < 1e-9);
        assert!((ease_out_cubic(0.0) - 0.0).abs() < 1e-9);
        assert!(ease_out_cubic(0.5) > 0.8); // быстрый старт, мягкое торможение
        assert!((ease_out_cubic(1.0) - 1.0).abs() < 1e-9);
        assert!((ease_out_cubic(2.0) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn интерполяция_гарантирует_точное_попадание_в_цель() {
        assert_eq!(interpolate_pos((100, 900), (100, 800), 0.0), (100, 900));
        let mid = interpolate_pos((100, 900), (100, 800), 0.5);
        assert_eq!(mid.0, 100);
        assert!(mid.1 < 850 && mid.1 > 800);
        assert_eq!(interpolate_pos((100, 900), (100, 800), 1.0), (100, 800));
        assert_eq!(interpolate_pos((100, 900), (100, 800), 1.5), (100, 800));
    }
}
