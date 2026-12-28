//! Инспекция Z-порядка главного окна на Windows 10/11 по канону Chromium
//! `IsAtTopOfZOrderBand` (`ui/views/win/hwnd_message_handler.cc`, #1977).
//!
//! Зачем отдельный модуль: одного `GetForegroundWindow() == main` недостаточно —
//! Windows 11/DWM после выхода скрытого развёрнутого окна из трея может отдать
//! ему системный foreground, оставив физически **позади** чужих окон (`above > 0`).
//! Тогда первый клик по панели задач или пушу не показывает окно, а второй клик
//! по панели задач сворачивает его.
//!
//! Инспекция обходит `GetWindow(cur, GW_HWNDPREV)` вверх от `main` в пределах
//! своей Z-полосы (до первого `WS_EX_TOPMOST`-окна, если `main` сам не topmost)
//! и игнорирует служебные, скрытые, свёрнутые, DWM-cloaked (виртуальные столы /
//! UWP в suspend), принадлежащие `main` (`GW_OWNER`), `WS_EX_TOOLWINDOW`,
//! `WS_EX_NOACTIVATE` (оверлеи вроде NVIDIA Overlay) и click-through окна.

use std::ffi::c_void;
use std::mem::size_of;

use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic, IsWindowVisible, GWL_EXSTYLE,
    GW_HWNDPREV, GW_OWNER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT,
};

/// Верхний предел шагов обхода `GW_HWNDPREV`: защита от зацикливания при
/// конкурентной перестройке списка окон в USER32.
const MAX_Z_ORDER_WALK: usize = 128;
/// Предел глубины цепочки владельцев `GW_OWNER` (`is_owned_by`).
const MAX_OWNER_DEPTH: usize = 32;
/// Минимальная сторона окна (физические px), ниже которой оно считается
/// служебным невидимым/однопиксельным окном и не перекрывает `main`.
const MIN_OBSCURING_EXTENT_PX: i32 = 20;
/// Максимум имён классов перекрывающих окон в диагностической строке лога.
const MAX_LOGGED_ABOVE_CLASSES: usize = 3;

/// Чистые метаданные кандидата при обходе Z-порядка (вынесены ради юнит-тестов без HWND).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct WindowCandidateMeta {
    pub(crate) is_visible: bool,
    pub(crate) is_iconic: bool,
    pub(crate) is_topmost: bool,
    pub(crate) is_owned_by_target: bool,
    pub(crate) cloaked_flags: u32,
    pub(crate) ex_style: u32,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

/// Вердикт классификации окна, встреченного выше `main` по `GW_HWNDPREV`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CandidateVerdict {
    /// Достигнута граница topmost-полосы — выше обычных окон нет, обход завершаем.
    StopBand,
    /// Служебное/скрытое/свёрнутое/своё окно — не перекрывает `main`, идём дальше.
    Ignore,
    /// Реальное чужое окно, находящееся поверх `main` в его Z-полосе.
    Obscuring,
}

/// Итоговый снимок окон, находящихся выше `main` в его Z-полосе.
#[derive(Debug, Clone, Default)]
pub(crate) struct ZOrderSnapshot {
    /// Сколько реальных чужих окон находится выше `main`.
    pub(crate) obscuring_count: usize,
    /// HWND самого верхнего перекрывающего окна в нашей Z-полосе (цель для
    /// `AttachThreadInput`, если `fg == main`, но окно зажато под чужими).
    pub(crate) top_obscuring_hwnd: isize,
    /// До `MAX_LOGGED_ABOVE_CLASSES` Win32-классов перекрывающих окон (без PII).
    pub(crate) above_classes: Vec<String>,
    /// Обход упёрся в лимит `MAX_Z_ORDER_WALK` (достоверно считать «наверху» нельзя).
    pub(crate) walk_exhausted: bool,
}

impl ZOrderSnapshot {
    /// `true`, если в Z-полосе над `main` нет ни одного реального чужого окна.
    pub(crate) fn is_at_top(&self) -> bool {
        self.obscuring_count == 0 && !self.walk_exhausted
    }

    /// Компактный диагностический фрагмент для `nodus-desktop.log` без заголовков и PII.
    pub(crate) fn log_fragment(&self) -> String {
        let joined = self.above_classes.join(",");
        if self.walk_exhausted {
            format!("above={}[{joined}]+walk_exhausted", self.obscuring_count)
        } else {
            format!("above={}[{joined}]", self.obscuring_count)
        }
    }
}

/// Чистое правило классификации кандидата выше `main` по канону Chromium
/// `IsAtTopOfZOrderBand`. Не обращается к Win32, покрыто юнит-тестами.
pub(crate) fn classify_zorder_candidate(
    target_is_topmost: bool,
    meta: WindowCandidateMeta,
) -> CandidateVerdict {
    // Обычные и topmost-окна в Windows лежат в строго разделённых Z-полосах:
    // для обычного `main` первое `WS_EX_TOPMOST`-окно означает конец обычной полосы.
    if !target_is_topmost && meta.is_topmost {
        return CandidateVerdict::StopBand;
    }
    if !meta.is_visible
        || meta.is_iconic
        || meta.is_owned_by_target
        || meta.cloaked_flags != 0
        || meta.width <= MIN_OBSCURING_EXTENT_PX
        || meta.height <= MIN_OBSCURING_EXTENT_PX
    {
        return CandidateVerdict::Ignore;
    }
    if (meta.ex_style & WS_EX_TOOLWINDOW.0) != 0 || (meta.ex_style & WS_EX_NOACTIVATE.0) != 0 {
        return CandidateVerdict::Ignore;
    }
    // Прозрачные click-through оверлеи (запись экрана, рамки демонстрации, системные
    // оверлеи) не перехватывают клики и не считаются перекрывающим приложением.
    let is_click_through =
        (meta.ex_style & WS_EX_LAYERED.0) != 0 && (meta.ex_style & WS_EX_TRANSPARENT.0) != 0;
    if is_click_through {
        return CandidateVerdict::Ignore;
    }
    CandidateVerdict::Obscuring
}

/// Проверяет наличие флага `WS_EX_TOPMOST` на окне.
pub(crate) fn is_window_topmost(hwnd: HWND) -> bool {
    let ex_style = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) } as u32;
    (ex_style & WS_EX_TOPMOST.0) != 0
}

/// Возвращает битовую маску `DWMWA_CLOAKED` (0 — окно не скрыто DWM; ненулевое
/// значение бывает у свёрнутых UWP-приложений и окон других виртуальных столов).
pub(crate) fn dwm_cloaked_flags(hwnd: HWND) -> u32 {
    let mut cloaked: u32 = 0;
    let ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            size_of::<u32>() as u32,
        )
    }
    .is_ok();
    if ok {
        cloaked
    } else {
        0
    }
}

/// Проверяет, принадлежит ли окно `candidate` окну `potential_owner` по цепочке
/// `GW_OWNER` (системные диалоги «Открыть/Сохранить», дочерние всплывающие окна).
fn is_owned_by(candidate: HWND, potential_owner: HWND) -> bool {
    let mut cur = candidate;
    for _ in 0..MAX_OWNER_DEPTH {
        let Ok(owner) = (unsafe { GetWindow(cur, GW_OWNER) }) else {
            return false;
        };
        if owner.0.is_null() {
            return false;
        }
        if owner == potential_owner {
            return true;
        }
        cur = owner;
    }
    false
}

/// Снимает актуальный снимок окон, находящихся выше `main_hwnd` в его Z-полосе.
/// Вызывать с главного потока (или синхронно на одном кадре диагностики).
pub(crate) fn inspect_above_main(main_hwnd: HWND) -> ZOrderSnapshot {
    let mut snap = ZOrderSnapshot::default();
    if main_hwnd.0.is_null() {
        return snap;
    }
    let target_is_topmost = is_window_topmost(main_hwnd);
    let mut cur = main_hwnd;

    for _ in 0..MAX_Z_ORDER_WALK {
        let Ok(prev) = (unsafe { GetWindow(cur, GW_HWNDPREV) }) else {
            return snap;
        };
        if prev.0.is_null() || prev == main_hwnd {
            return snap;
        }
        cur = prev;

        let ex_style = unsafe { GetWindowLongPtrW(cur, GWL_EXSTYLE) } as u32;
        let is_topmost = (ex_style & WS_EX_TOPMOST.0) != 0;
        // Быстрый выход на границе Z-полосы без лишних вызовов DWM/GetWindowRect.
        if !target_is_topmost && is_topmost {
            return snap;
        }

        let is_visible = unsafe { IsWindowVisible(cur) }.as_bool();
        let is_iconic = unsafe { IsIconic(cur) }.as_bool();
        if !is_visible || is_iconic {
            continue;
        }

        let mut rect = RECT::default();
        let has_rect = unsafe { GetWindowRect(cur, &mut rect) }.is_ok();
        let width = if has_rect { rect.right - rect.left } else { 0 };
        let height = if has_rect { rect.bottom - rect.top } else { 0 };

        let meta = WindowCandidateMeta {
            is_visible,
            is_iconic,
            is_topmost,
            is_owned_by_target: is_owned_by(cur, main_hwnd),
            cloaked_flags: dwm_cloaked_flags(cur),
            ex_style,
            width,
            height,
        };

        match classify_zorder_candidate(target_is_topmost, meta) {
            CandidateVerdict::StopBand => return snap,
            CandidateVerdict::Ignore => {}
            CandidateVerdict::Obscuring => {
                snap.obscuring_count += 1;
                // При обходе `GW_HWNDPREV` от `main` вверх последнее найденное окно —
                // самое верхнее в обычной полосе (цель для `AttachThreadInput`).
                snap.top_obscuring_hwnd = cur.0 as isize;
                if snap.above_classes.len() < MAX_LOGGED_ABOVE_CLASSES {
                    let cls = crate::focus::window_class(cur.0 as isize);
                    snap.above_classes.push(if cls.is_empty() {
                        "unknown".into()
                    } else {
                        cls
                    });
                }
            }
        }
    }

    // Все штатные завершения (`Err`/`null`/`prev == main_hwnd`/`StopBand`) выходят
    // через `return snap;` выше; достижение конца цикла означает исчерпание лимита.
    snap.walk_exhausted = true;
    snap
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normal_window() -> WindowCandidateMeta {
        WindowCandidateMeta {
            is_visible: true,
            is_iconic: false,
            is_topmost: false,
            is_owned_by_target: false,
            cloaked_flags: 0,
            ex_style: 0,
            width: 1280,
            height: 800,
        }
    }

    /// Базовая классификация окон выше `main` по канону Chromium (#1977).
    #[test]
    fn классификация_отсекает_служебные_и_ловит_чужие_окна() {
        assert_eq!(
            classify_zorder_candidate(false, normal_window()),
            CandidateVerdict::Obscuring
        );

        // Встретили topmost-полосу, когда `main` обычный — стоп обхода.
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    is_topmost: true,
                    ..normal_window()
                }
            ),
            CandidateVerdict::StopBand
        );

        // Если сам `main` topmost (например, PowerToys Always On Top),
        // чужое topmost-окно выше него считается перекрывающим.
        assert_eq!(
            classify_zorder_candidate(
                true,
                WindowCandidateMeta {
                    is_topmost: true,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Obscuring
        );

        // Невидимые, свёрнутые, DWM-cloaked и принадлежащие `main` окна игнорируются.
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    is_visible: false,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    is_iconic: true,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    cloaked_flags: 2,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    is_owned_by_target: true,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );

        // Служебные мелкие окна, toolwindow, noactivate (NVIDIA Overlay) и click-through.
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    width: 16,
                    height: 16,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    ex_style: WS_EX_TOOLWINDOW.0,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    ex_style: WS_EX_NOACTIVATE.0,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    ex_style: WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Ignore
        );
        // Обычное layered-окно (например, с полупрозрачностью без click-through) перекрывает.
        assert_eq!(
            classify_zorder_candidate(
                false,
                WindowCandidateMeta {
                    ex_style: WS_EX_LAYERED.0,
                    ..normal_window()
                }
            ),
            CandidateVerdict::Obscuring
        );
    }

    #[test]
    fn снимок_zorder_корректно_оценивает_верх_и_формат_лога() {
        let top = ZOrderSnapshot::default();
        assert!(top.is_at_top());
        assert_eq!(top.log_fragment(), "above=0[]");

        let buried = ZOrderSnapshot {
            obscuring_count: 2,
            top_obscuring_hwnd: 0x1234,
            above_classes: vec!["Chrome_WidgetWin_1".into(), "MozillaWindowClass".into()],
            walk_exhausted: false,
        };
        assert!(!buried.is_at_top());
        assert_eq!(
            buried.log_fragment(),
            "above=2[Chrome_WidgetWin_1,MozillaWindowClass]"
        );

        let exhausted = ZOrderSnapshot {
            obscuring_count: 0,
            top_obscuring_hwnd: 0,
            above_classes: Vec::new(),
            walk_exhausted: true,
        };
        assert!(!exhausted.is_at_top());
        assert_eq!(exhausted.log_fragment(), "above=0[]+walk_exhausted");
    }
}
