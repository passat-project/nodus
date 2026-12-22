//! Единый раскладчик стека попапов (#254, #1502): один проход решает всё —
//! порядок по счёту показа (новейший у ПОЛА), позиции КУМУЛЯТИВНО по
//! ФАКТИЧЕСКИМ высотам окон (`popup_set_height` от мини-UI, #406): разросшееся
//! поле ответа приподнимает верхние — дыр и наездов не бывает. Окно «Скрыть
//! все» стоит строго над ПОЛНЫМ столбиком с тем же зазором, что между
//! карточками (фидбек владельца 08.10).
//!
//! Зона обхода поля ввода `ChatComposer` (#1502): когда главное окно Nodus
//! активно (или фокус в одном из его попапов) и видимый компоузер пересекается
//! со столбиком попапов по горизонтали, «пол» столбика поднимается над верхней
//! границей компоузера на `AVOID_GAP = 14 px` (с защитой по верхнему краю
//! монитора). Смена зоны обхода двигает столбик плавно через `popup_animator`
//! (`SWP_NOSIZE` + `DwmFlush`); при `hover`/`replying` сдвиг откладывается до
//! ухода курсора / закрытия быстрого ответа.
//!
//! Монитор раскладки выбирает `anchor` (#588): курсор → главное окно →
//! первичный монитор; попап рождается сразу на своём месте (позиция билдера),
//! поэтому системный каскад в левом верхнем углу не показывается никогда.

use std::sync::{mpsc, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::anchor::{resolve_anchor, Anchor};
use crate::popup_animator::{self, SlideTarget};
use crate::popups::{
    build_popup_window, is_own_popup_hwnd, show_without_activation, spawn_ready_fallback, stack,
    ActivePopup, GAP, HIDE_ALL_H, HIDE_ALL_LABEL, MARGIN, MAX_STACK, POPUP_H, POPUP_MAX_H,
    POPUP_MIN_H, POPUP_W,
};
use crate::reanchor::note_layout;
use crate::state::ShellState;

/// Зазор между верхней кромкой островка `ChatComposer` и нижним краем попапа
/// (логические px, #1502): совпадает с `MARGIN`, давая симметричный «воздух»
/// справа от края монитора и снизу до поля ввода.
pub(crate) const AVOID_GAP: f64 = 14.0;
/// Задержка после серии `Moved`/`Resized` главного окна перед перестановкой стека (мс).
const WINDOW_MOVE_DEBOUNCE_MS: u64 = 120;

/// Единственный долгоживущий сторож дебаунса `Moved`/`Resized` главного окна
/// (эталон `timer_widget.rs:922-946`): на шлейф событий не плодит OS-потоки.
static MOVE_DEBOUNCE_TX: OnceLock<mpsc::Sender<AppHandle>> = OnceLock::new();

fn move_debounce_sender() -> &'static mpsc::Sender<AppHandle> {
    MOVE_DEBOUNCE_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<AppHandle>();
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut app = first;
                loop {
                    match rx.recv_timeout(Duration::from_millis(WINDOW_MOVE_DEBOUNCE_MS)) {
                        Ok(next) => app = next,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            reposition_for_avoid_change(&app);
                            break;
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }
            }
        });
        tx
    })
}

/// Прямоугольник в физических координатах виртуального рабочего стола.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PhysRect {
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) right: i32,
    pub(crate) bottom: i32,
}

/// Готовая раскладка одного окна: координаты и размер — физические px.
struct Placement {
    label: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    /// Масштаб монитора — для логической позиции билдера окна.
    scale: f64,
}

impl Placement {
    /// Позиция для билдера `WebviewWindow` (логические px, tao переведёт её
    /// обратно по DPI монитора).
    fn logical_position(&self) -> (f64, f64) {
        (
            f64::from(self.x) / self.scale,
            f64::from(self.y) / self.scale,
        )
    }
}

/// Вертикальная раскладка столбика: `heights` — в порядке «новейший первым»
/// (он у пола). Возвращает (y, физическая высота) для каждого окна.
/// Чистая функция — юнит-тесты на кумулятивный подъём и клампы.
fn column(bottom: i32, heights: &[f64], scale: f64, gap: f64) -> Vec<(i32, i32)> {
    let px = |v: f64| (v * scale).round() as i32;
    let mut cursor = bottom;
    heights
        .iter()
        .map(|h| {
            let height = px(h.clamp(POPUP_MIN_H, POPUP_MAX_H));
            let y = cursor - height;
            cursor = y - px(gap);
            (y, height)
        })
        .collect()
}

/// Полная физическая высота столбика попапов (включая зазоры и плашку «Скрыть все»).
fn stack_total_height(heights: &[f64], scale: f64, include_hide_all: bool) -> i32 {
    if heights.is_empty() {
        return 0;
    }
    let px = |v: f64| (v * scale).round() as i32;
    let gap_px = px(GAP);
    let mut total: i32 = heights
        .iter()
        .map(|h| px(h.clamp(POPUP_MIN_H, POPUP_MAX_H)))
        .sum();
    total += gap_px * (heights.len().saturating_sub(1) as i32);
    if include_hide_all {
        total += gap_px + px(HIDE_ALL_H);
    }
    total
}

/// Вычисляет фактический «пол» столбика попапов с учётом зоны обхода `ChatComposer` (#1502).
/// Поднимает пол только при реальном пересечении прямоугольника компоузера со
/// столбиком по горизонтали на том же мониторе, с защитой от вылета за верхний край экрана.
pub(crate) fn effective_bottom(anchor: &Anchor, avoid: Option<PhysRect>, stack_height: i32) -> i32 {
    let base_bottom = anchor.bottom();
    let Some(rect) = avoid else {
        return base_bottom;
    };
    let popup_left = anchor.right();
    let popup_right = popup_left + anchor.px(POPUP_W);
    let horiz_overlap = rect.right > popup_left && rect.left < popup_right;
    let vert_on_monitor = rect.bottom > anchor.y && rect.top < anchor.y + anchor.height;
    if !horiz_overlap || !vert_on_monitor {
        return base_bottom;
    }
    let lifted = rect.top - anchor.px(AVOID_GAP);
    let candidate = lifted.min(base_bottom);
    // Страховка потолка: верхняя граница всего столбика (вместе с «Скрыть все»)
    // не уходит выше верхнего края рабочей области монитора + MARGIN.
    let min_bottom = (anchor.y + anchor.px(MARGIN) + stack_height).min(base_bottom);
    candidate.max(min_bottom)
}

/// Возвращает физический прямоугольник видимого `ChatComposer` на экране,
/// если главное окно Nodus видимо, не свёрнуто и активно (или пользователь
/// отвечает в одном из его попапов поверх окна).
fn resolve_avoid_phys(app: &AppHandle) -> Option<PhysRect> {
    let rect = app
        .state::<ShellState>()
        .inner
        .lock()
        .unwrap()
        .popup_avoid_rect?;
    let main = app.get_webview_window("main")?;
    if !main.is_visible().unwrap_or(false) || main.is_minimized().unwrap_or(false) {
        return None;
    }
    let active = main.is_focused().unwrap_or(false) || foreground_is_own_popup(app);
    if !active {
        return None;
    }
    let pos = main.inner_position().ok()?;
    Some(PhysRect {
        left: pos.x + (rect.left * rect.dpr).round() as i32,
        top: pos.y + (rect.top * rect.dpr).round() as i32,
        right: pos.x + (rect.right * rect.dpr).round() as i32,
        bottom: pos.y + (rect.bottom * rect.dpr).round() as i32,
    })
}

fn foreground_is_own_popup(app: &AppHandle) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let fg = unsafe { GetForegroundWindow().0 as isize };
    is_own_popup_hwnd(app, fg)
}

/// Стартовый «пол» для рождения нового попапа (`anchor::initial_position`, #1502).
pub(crate) fn initial_bottom(app: &AppHandle, anchor: &Anchor) -> i32 {
    let avoid = resolve_avoid_phys(app);
    effective_bottom(anchor, avoid, anchor.px(POPUP_H))
}

/// ЕДИНЫЙ раскладчик стека (фидбек 08.10): один проход решает всё —
/// порядок по счёту показа (новейший у ПОЛА), позиции кумулятивно по
/// фактическим высотам, «Скрыть все» только над ПОЛНЫМ столбиком
/// (смысл — быстро убрать 3 попапа; фидбек 08.10 п.4).
/// Единый порядок карточек в столбике снизу вверх (#1624):
/// у пола всегда `Urgent`, выше `High`, сверху `Medium`; внутри уровня — новейший ниже.
fn sort_popup_order(order: &mut [&mut ActivePopup]) {
    order.sort_by_key(|p| (std::cmp::Reverse(p.priority), std::cmp::Reverse(p.counter)));
}

pub(crate) fn reposition_all(app: &AppHandle) {
    popup_animator::cancel();
    let Some(anchor) = resolve_anchor(app) else {
        return;
    };
    let avoid = resolve_avoid_phys(app);
    note_layout(app, &anchor);
    let (plan, bottom): (Vec<Placement>, i32) = {
        let x = anchor.right();
        let mut s = stack(app);
        s.avoid_reposition_deferred = false;
        let full = s.active.len() >= MAX_STACK as usize || !s.pending.is_empty();
        let mut order: Vec<&mut ActivePopup> = s.active.iter_mut().collect();
        sort_popup_order(&mut order);
        let heights: Vec<f64> = order.iter().map(|p| p.height).collect();
        let total_h = stack_total_height(&heights, anchor.scale, full);
        let bottom = effective_bottom(&anchor, avoid, total_h);
        let placed = column(bottom, &heights, anchor.scale, GAP);
        let mut plan = Vec::with_capacity(order.len());
        for (index, (p, (y, height))) in order.iter_mut().zip(placed).enumerate() {
            p.slot = index as u32;
            plan.push(Placement {
                label: p.label.clone(),
                x,
                y,
                width: anchor.px(POPUP_W),
                height,
                scale: anchor.scale,
            });
        }
        (plan, bottom)
    };
    for p in &plan {
        if let Some(w) = app.get_webview_window(&p.label) {
            place_window(&w, p);
        }
    }
    place_hide_all(app, &anchor, bottom);
}

/// Плавная перестановка столбика при изменении зоны обхода `ChatComposer` или
/// фокуса/позиции главного окна (#1502). Пока курсор на любом попапе (`hover`)
/// или открыт быстрый ответ (`replying`), столбик заморожен и довыровняется
/// сразу после ухода мыши (`flush_deferred_avoid_reposition`).
///
/// Работает строго в координатах УЖЕ применённого якоря стека (`applied_anchor`),
/// чтобы не перетягивать попапы на монитор курсора при `Alt+Tab` на второй дисплей
/// и не нарушать геометрию при разном DPI (`SWP_NOSIZE`). Вызовы `w.hwnd()`
/// выполняются ВНЕ мьютекса `stack(app)` (защита от AB-BA дедлока с event loop).
pub(crate) fn reposition_for_avoid_change(app: &AppHandle) {
    // Быстрый выход без Win32-вызовов, когда стек пуст (99% времени работы).
    {
        let mut s = stack(app);
        if s.active.is_empty() {
            s.avoid_reposition_deferred = false;
            return;
        }
    }
    let Some(anchor) = crate::reanchor::applied_anchor().or_else(|| resolve_anchor(app)) else {
        return;
    };
    let avoid = resolve_avoid_phys(app);
    // Под мьютексом собираем только `(label, cached_hwnd, x, y)` — никаких обращений
    // к Tauri/Win32 окнам внутри блокировки (`w.hwnd()` с фонового потока ждёт main thread).
    let pending: Option<Vec<(String, isize, i32, i32)>> = {
        let mut s = stack(app);
        if s.active.is_empty() {
            s.avoid_reposition_deferred = false;
            return;
        }
        if s.active.iter().any(|p| p.hover || p.replying) {
            s.avoid_reposition_deferred = true;
            return;
        }
        s.avoid_reposition_deferred = false;
        let full = s.active.len() >= MAX_STACK as usize || !s.pending.is_empty();
        let x = anchor.right();
        let mut order: Vec<&mut ActivePopup> = s.active.iter_mut().collect();
        sort_popup_order(&mut order);
        let heights: Vec<f64> = order.iter().map(|p| p.height).collect();
        let total_h = stack_total_height(&heights, anchor.scale, full);
        let bottom = effective_bottom(&anchor, avoid, total_h);
        let placed = column(bottom, &heights, anchor.scale, GAP);
        let top_y = placed.last().map(|(y, _)| *y);
        let mut items = Vec::with_capacity(order.len() + 1);
        for (p, (y, _)) in order.iter().zip(placed) {
            items.push((p.label.clone(), p.hwnd, x, y));
        }
        if full {
            if let Some(top) = top_y {
                items.push((
                    HIDE_ALL_LABEL.to_string(),
                    s.hide_all_hwnd,
                    x,
                    top - anchor.px(GAP) - anchor.px(HIDE_ALL_H),
                ));
            }
        }
        Some(items)
    };
    let Some(items) = pending else {
        return;
    };
    let mut targets = Vec::with_capacity(items.len());
    for (label, cached_hwnd, x, y) in items {
        let hwnd = if cached_hwnd != 0 {
            cached_hwnd
        } else {
            app.get_webview_window(&label)
                .and_then(|w| w.hwnd().ok())
                .map(|h| h.0 as isize)
                .unwrap_or(0)
        };
        if hwnd != 0 {
            targets.push(SlideTarget { hwnd, x, y });
        }
    }
    popup_animator::animate_to(app, targets);
}

/// Применяет отложенную перестановку после ухода курсора с попапа (`hover=false`),
/// если в стеке больше нет попапов под курсором или в режиме ответа (#1502).
pub(crate) fn flush_deferred_avoid_reposition(app: &AppHandle) {
    let should = {
        let s = stack(app);
        s.avoid_reposition_deferred
            && !s.active.is_empty()
            && !s.active.iter().any(|p| p.hover || p.replying)
    };
    if should {
        reposition_for_avoid_change(app);
    }
}

/// Дебаунс перестановки при перетаскивании/ресайзе главного окна `main` (#1502):
/// отправляет сигнал единственному потоку-сторожу, не плодя OS-потоки на шлейфе `WM_MOVE`.
pub(crate) fn schedule_window_moved_reposition(app: &AppHandle) {
    if stack(app).active.is_empty() {
        return;
    }
    let _ = move_debounce_sender().send(app.clone());
}

/// Атомарно переставить и изменить размер окна: позиция+размер одним
/// `SetWindowPos`. `SWP_ASYNCWINDOWPOS` — команда может прийти не с потока
/// окна (tao делает так же); `NOZORDER|NOACTIVATE` — стек попапов не
/// переупорядочиваем и фокус не крадём.
fn place_window(win: &tauri::WebviewWindow, p: &Placement) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER,
    };
    let Ok(hwnd) = win.hwnd() else { return };
    unsafe {
        let _ = SetWindowPos(
            HWND(hwnd.0),
            None,
            p.x,
            p.y,
            p.width,
            p.height,
            SWP_ASYNCWINDOWPOS | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

/// Single-flight создания плашки «Скрыть все» (#408): async-билд WebView2
/// идёт вне мьютекса, поэтому серия `reposition_all` успевала запустить
/// несколько билдов до появления окна в реестре Tauri. Флаг ставится под
/// мьютексом; снимает его только завершившийся билд.
fn begin_hide_all_create(creating: &mut bool, full: bool, window_absent: bool) -> bool {
    if !full || !window_absent || *creating {
        return false;
    }
    *creating = true;
    true
}

/// Действие для плашки «Скрыть все» (W15-14): явное разделение состояний
/// исключает TOCTOU-закрытие окна во время сборки и залипание `hide_all_creating`.
enum HideAllAction {
    Close,
    InFlightNoop,
    Create(Placement),
    Reposition(Placement),
}

/// Окно «Скрыть все»: РОВНО межпопапный зазор (та же арифметика кумутива),
/// живёт ТОЛЬКО при непустом полном столбике (W15-14).
fn place_hide_all(app: &AppHandle, anchor: &Anchor, bottom: i32) {
    let action: HideAllAction = {
        let width = anchor.px(POPUP_W);
        let height = anchor.px(HIDE_ALL_H);
        let mut s = stack(app);
        let mut order: Vec<&mut ActivePopup> = s.active.iter_mut().collect();
        sort_popup_order(&mut order);
        let heights: Vec<f64> = order.iter().map(|p| p.height).collect();
        let top = column(bottom, &heights, anchor.scale, GAP)
            .last()
            .map(|(y, _)| *y);
        // Требуем непустой `active` и известную верхнюю координату до старта билда (W15-14).
        let full =
            !s.active.is_empty() && (s.active.len() >= MAX_STACK as usize || !s.pending.is_empty());
        s.hide_all_live = full && top.is_some();
        if let Some(top_y) = top.filter(|_| s.hide_all_live) {
            let placement = Placement {
                label: HIDE_ALL_LABEL.to_string(),
                x: anchor.right(),
                y: top_y - anchor.px(GAP) - height,
                width,
                height,
                scale: anchor.scale,
            };
            let window_absent = app.get_webview_window(HIDE_ALL_LABEL).is_none();
            if !window_absent {
                HideAllAction::Reposition(placement)
            } else if begin_hide_all_create(&mut s.hide_all_creating, true, true) {
                // Сбрасываем `hide_all_shown` ДО асинхронного билда, чтобы не затереть ранний `popup_ready`.
                s.hide_all_shown = false;
                HideAllAction::Create(placement)
            } else {
                // Билд уже в полёте — не закрываем окно по TOCTOU.
                HideAllAction::InFlightNoop
            }
        } else {
            HideAllAction::Close
        }
    };
    match action {
        HideAllAction::InFlightNoop => {}
        HideAllAction::Close => {
            if let Some(w) = app.get_webview_window(HIDE_ALL_LABEL) {
                let _ = w.close();
            }
        }
        HideAllAction::Create(placement) => {
            let app = app.clone();
            let position = placement.logical_position();
            tauri::async_runtime::spawn(async move {
                let _permit = crate::popups::acquire_build_permit().await;
                let still_wanted = stack(&app).hide_all_live;
                if !still_wanted {
                    stack(&app).hide_all_creating = false;
                    return;
                }
                let created = build_popup_window(&app, HIDE_ALL_LABEL, HIDE_ALL_H, Some(position));
                let still_full = {
                    let mut s = stack(&app);
                    s.hide_all_creating = false;
                    if created.is_none() {
                        s.hide_all_live = false;
                    }
                    s.hide_all_live
                };
                if !still_full {
                    if let Some(win) = created.or_else(|| app.get_webview_window(HIDE_ALL_LABEL)) {
                        let _ = win.close();
                    }
                    return;
                }
                if let Some(win) = created {
                    spawn_ready_fallback(&app, HIDE_ALL_LABEL);
                    place_window(&win, &placement);
                }
            });
        }
        HideAllAction::Reposition(placement) => {
            if let Some(win) = app.get_webview_window(HIDE_ALL_LABEL) {
                place_window(&win, &placement);
                if stack(app).mark_shown(HIDE_ALL_LABEL) {
                    show_without_activation(&win, HIDE_ALL_LABEL);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_anchor(x: i32, y: i32, width: i32, height: i32, scale: f64) -> Anchor {
        Anchor {
            x,
            y,
            width,
            height,
            scale,
            from_cursor: true,
        }
    }

    #[test]
    fn колонка_поднимает_верхние_при_росте_нижнего() {
        let column = column(1000, &[139.0, 91.0, 91.0], 1.0, GAP);
        assert_eq!(column[0], (861, 139), "нижний прижат к полу");
        assert_eq!(column[1], (765, 91), "средний поднялся над выросшим нижним");
        assert_eq!(column[2], (669, 91), "верхний поднялся кумулятивно");
        assert_eq!(column[1].0 + column[1].1 + GAP as i32, column[0].0);
        assert_eq!(column[2].0 + column[2].1 + GAP as i32, column[1].0);
    }

    #[test]
    fn раскрытие_нижнего_поднимает_весь_столбик() {
        let idle = column(1000, &[91.0, 91.0, 91.0], 1.0, GAP);
        let expanded = column(1000, &[139.0, 91.0, 91.0], 1.0, GAP);
        assert_eq!(idle[0].0 - expanded[0].0, 48);
        assert_eq!(idle[1].0 - expanded[1].0, 48);
        assert_eq!(idle[2].0 - expanded[2].0, 48);
    }

    #[test]
    fn высоты_клампятся_и_масштабируются() {
        let column = column(1000, &[10.0, 1000.0], 1.25, GAP);
        assert_eq!(column[0].1, (POPUP_MIN_H * 1.25).round() as i32);
        assert_eq!(column[1].1, (POPUP_MAX_H * 1.25).round() as i32);
    }

    #[test]
    fn создание_плашки_single_flight() {
        let mut creating = false;
        let mut creates = 0;
        for _ in 0..2 {
            if begin_hide_all_create(&mut creating, true, true) {
                creates += 1;
            }
        }
        assert_eq!(creates, 1);

        creating = false;
        assert!(begin_hide_all_create(&mut creating, true, true));
        creating = false;
        assert!(!begin_hide_all_create(&mut creating, false, true));
        assert!(!begin_hide_all_create(&mut creating, true, false));
    }

    #[test]
    fn логическая_позиция_делится_на_масштаб() {
        let placement = Placement {
            label: "popup-1".into(),
            x: 1452,
            y: 952,
            width: 450,
            height: 110,
            scale: 1.25,
        };
        let (x, y) = placement.logical_position();
        assert!((x - 1161.6).abs() < 1e-9);
        assert!((y - 761.6).abs() < 1e-9);
    }

    #[test]
    fn зона_обхода_поднимает_пол_с_отступом_14px_над_компоузером() {
        let a = test_anchor(0, 0, 1920, 1040, 1.0);
        // Правый компоузер: x 1500..1900, y 960..1026.
        let composer = PhysRect {
            left: 1500,
            top: 960,
            right: 1900,
            bottom: 1026,
        };
        assert_eq!(effective_bottom(&a, Some(composer), 320), 960 - 14);
    }

    #[test]
    fn окно_слева_или_на_другом_мониторе_не_поднимает_попапы() {
        let a = test_anchor(0, 0, 1920, 1040, 1.0);
        // Окно Nodus прижато к левой половине экрана: right = 960 < popup_left = 1546.
        let left_half = PhysRect {
            left: 100,
            top: 940,
            right: 960,
            bottom: 1020,
        };
        assert_eq!(effective_bottom(&a, Some(left_half), 320), a.bottom());

        // Компоузер на левом мониторе (отрицательные координаты X).
        let other_monitor = PhysRect {
            left: -400,
            top: 940,
            right: -10,
            bottom: 1020,
        };
        assert_eq!(effective_bottom(&a, Some(other_monitor), 320), a.bottom());
    }

    #[test]
    fn потолок_монитора_не_выпускает_столбик_за_верхний_край() {
        // Маленький экран ноутбука (1080p @ 150% → логическая высота ~688 px, 1:1 тест 688 px).
        let a = test_anchor(0, 0, 1280, 688, 1.0);
        // Компоузер вырос до 380 px от низа (top = 308), а 3 попапа + «Скрыть все» = 340 px.
        let huge_composer = PhysRect {
            left: 800,
            top: 308,
            right: 1260,
            bottom: 676,
        };
        let bottom = effective_bottom(&a, Some(huge_composer), 340);
        // Верх столбика: bottom - 340 >= anchor.y + MARGIN (14).
        assert_eq!(bottom, 14 + 340);
    }

    #[test]
    fn масштабирование_dpi_корректно_применяется_к_отступу() {
        let a = test_anchor(0, 0, 1920, 1040, 1.25);
        // popup_left = 1920 - 450 - 18 = 1452.
        let composer = PhysRect {
            left: 1400,
            top: 900,
            right: 1900,
            bottom: 1000,
        };
        assert_eq!(effective_bottom(&a, Some(composer), 380), 900 - 18);
    }
}
