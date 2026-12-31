//! Бейдж непрочитанных на панели задач Windows и в системном трее (#1425, #2081).
//!
//! Поддерживает три действенных уровня приоритета в крупном размере `L` со сглаженными цифрами:
//! - `Urgent` — крупная чистая красная молния (`#E5484D`) без фоновой плашки и без цифр;
//! - `Important` — крупный красный скруглённый квадрат/прямоугольник (`#E5484D`) с белыми цифрами;
//! - `Normal` — крупный светло-серый скруглённый квадрат/прямоугольник (`#E0E6EE` с тонким
//!   кантом `#94A3B8`) и тёмными цифрами (`#0F172A`) для обычных рабочих сообщений,
//!   когда срочных и важных `0`.
//!
//! Тихие (`quiet`) события бейдж не зажигают.
//! Последнее состояние кэшируется в `ShellState.inner.badge`, чтобы гарантированно
//! восстанавливать оверлей после скрытия/показа из трея, фокуса, `shell_ready` и
//! перезапуска `explorer.exe` (`TaskbarCreated`).

use tauri::image::Image;
use tauri::{AppHandle, Manager};

use crate::badge_font::{GlyphSet, GLYPHS_13, GLYPHS_15, GLYPHS_16, GLYPHS_20, GLYPHS_24};
use crate::state::ShellState;
use crate::{tray_menu, updates};

/// Красный тон `destructive` для важных событий (`important`) и срочной молнии (`urgent`).
const BADGE_RED: [u8; 4] = [229, 72, 77, 255];
/// Светло-серый фон (`#E0E6EE`) для обычных рабочих событий (`normal`, #2081):
/// остаётся нейтральным серым, но даёт высокий контраст на тёмно-синей плитке Nodus.
const BADGE_NORMAL_BG: [u8; 4] = [224, 230, 238, 255];
/// Аккуратный серый кант (`#94A3B8`) вокруг светло-серого оверлея для чёткой границы на светлой Windows.
const BADGE_NORMAL_BORDER: [u8; 4] = [148, 163, 184, 255];
/// Тёмно-графитовый цвет цифр (`#0F172A`) поверх светло-серого фона (`normal`).
const BADGE_NORMAL_INK: [u8; 4] = [15, 23, 42, 255];
/// Чистый белый для цифр поверх красного фона (`important`).
const BADGE_WHITE: [u8; 4] = [255, 255, 255, 255];
/// Тонкая тёмно-синяя отсечка вокруг бейджа/молнии, отделяющая знак от плитки логотипа.
const TRAY_CUTOUT: [u8; 4] = [14, 22, 38, 240];

/// Приоритет бейджа оболочки (#1425, #2081): три действенных уровня.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadgePriority {
    /// Срочное уведомление — молния без цифр.
    Urgent,
    /// Важное уведомление — красный счётчик.
    Important,
    /// Обычное рабочее сообщение/уведомление — спокойный серый счётчик.
    Normal,
}

/// Кэшируемое состояние бейджа для переприменения при восстановлении окна/таскбара.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BadgeState {
    pub count: u32,
    pub priority: BadgePriority,
}

/// Разбор IPC-аргументов `set_unread_badge(count, priority)` на границе моста.
/// `None`/`Some(0)` снимают бейдж; отсутствие `priority` трактуется как `Important`
/// ради обратной совместимости со старым веб-клиентом.
pub fn parse_badge(
    count: Option<u32>,
    priority: Option<&str>,
) -> Result<Option<BadgeState>, &'static str> {
    let Some(n) = count.filter(|c| *c > 0) else {
        return Ok(None);
    };
    let parsed_priority = match priority {
        Some("urgent") => BadgePriority::Urgent,
        Some("important") | None => BadgePriority::Important,
        Some("normal") => BadgePriority::Normal,
        Some(_) => return Err("invalid_priority"),
    };
    Ok(Some(BadgeState {
        count: n,
        priority: parsed_priority,
    }))
}

/// Индекс символа `+` в таблице `GlyphSet` (`0..=9` — цифры, `10` — `+`).
const PLUS_INDEX: usize = 10;

/// Буфер RGBA для программного рендера иконок панели задач и трея.
struct Rgba {
    data: Vec<u8>,
    width: u32,
    height: u32,
}

impl Rgba {
    fn new(width: u32, height: u32) -> Self {
        Self {
            data: vec![0; (width * height * 4) as usize],
            width,
            height,
        }
    }

    fn from_image(img: Image<'static>) -> Self {
        Self {
            width: img.width(),
            height: img.height(),
            data: img.rgba().to_vec(),
        }
    }

    fn put(&mut self, x: i32, y: i32, color: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = ((y as u32 * self.width + x as u32) * 4) as usize;
        let alpha = color[3] as u32;
        if alpha == 0 {
            return;
        }
        let old_r = self.data[idx] as u32;
        let old_g = self.data[idx + 1] as u32;
        let old_b = self.data[idx + 2] as u32;
        let old_a = self.data[idx + 3] as u32;
        // u32 предотвращает переполнение: 255 * 255 * 255 не влезает в u16.
        let out_a = alpha + (old_a * (255 - alpha) / 255);
        if out_a == 0 {
            return;
        }
        for (c, old_c) in [old_r, old_g, old_b].into_iter().enumerate() {
            let src = color[c] as u32 * alpha;
            let dst = old_c * old_a * (255 - alpha) / 255;
            self.data[idx + c] = ((src + dst) / out_a) as u8;
        }
        self.data[idx + 3] = out_a as u8;
    }

    fn into_image(self) -> Image<'static> {
        Image::new_owned(self.data, self.width, self.height)
    }
}

/// Сглаженный скруглённый прямоугольник/квадрат через знаковое расстояние (SDF).
fn fill_rounded_rect(
    buf: &mut Rgba,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    radius: f32,
    color: [u8; 4],
) {
    let cx = (x0 + x1) * 0.5;
    let cy = (y0 + y1) * 0.5;
    let hx = ((x1 - x0) * 0.5 - radius).max(0.0);
    let hy = ((y1 - y0) * 0.5 - radius).max(0.0);
    let min_x = (x0 - 1.0).floor() as i32;
    let max_x = (x1 + 1.0).ceil() as i32;
    let min_y = (y0 - 1.0).floor() as i32;
    let max_y = (y1 + 1.0).ceil() as i32;
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let px = (x as f32 + 0.5 - cx).abs() - hx;
            let py = (y as f32 + 0.5 - cy).abs() - hy;
            let outside = (px.max(0.0).powi(2) + py.max(0.0).powi(2)).sqrt();
            let inside = px.max(py).min(0.0);
            let dist = outside + inside - radius;
            let coverage = (0.5 - dist).clamp(0.0, 1.0);
            if coverage > 0.0 {
                let mut c = color;
                c[3] = (coverage * color[3] as f32).round() as u8;
                buf.put(x, y, c);
            }
        }
    }
}

/// Проверка попадания точки в простой полигон (алгоритм чётности луча).
fn point_in_polygon(px: f32, py: f32, poly: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let n = poly.len();
    for i in 0..n {
        let (x1, y1) = poly[i];
        let (x2, y2) = poly[(i + 1) % n];
        let crosses = (y1 > py) != (y2 > py);
        if crosses {
            let x_intersect = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
            if px < x_intersect {
                inside = !inside;
            }
        }
    }
    inside
}

/// Чёткий плотный глиф молнии (нормализованный силуэт Zap L) с 4×4 суперсэмплингом.
fn draw_lightning(buf: &mut Rgba, cx: f32, cy: f32, height: f32, color: [u8; 4]) {
    const ZAP_POLY: [(f32, f32); 6] = [
        (0.17, -0.50),
        (-0.44, 0.08),
        (-0.01, 0.08),
        (-0.17, 0.50),
        (0.44, -0.08),
        (0.01, -0.08),
    ];
    let scaled: Vec<(f32, f32)> = ZAP_POLY
        .iter()
        .map(|&(nx, ny)| (cx + nx * height, cy + ny * height))
        .collect();
    let half = height * 0.62;
    let min_x = (cx - half).floor() as i32;
    let max_x = (cx + half).ceil() as i32;
    let min_y = (cy - half).floor() as i32;
    let max_y = (cy + half).ceil() as i32;
    for y in min_y..=max_y {
        for x in min_x..=max_x {
            let mut hits = 0u32;
            for sy in 0..4 {
                for sx in 0..4 {
                    let sample_x = x as f32 + (sx as f32 + 0.5) * 0.25;
                    let sample_y = y as f32 + (sy as f32 + 0.5) * 0.25;
                    if point_in_polygon(sample_x, sample_y, &scaled) {
                        hits += 1;
                    }
                }
            }
            if hits > 0 {
                let mut c = color;
                c[3] = ((hits as f32 / 16.0) * color[3] as f32).round() as u8;
                buf.put(x, y, c);
            }
        }
    }
}

/// Отрисовка сглаженных глифов ровно по центру `(cx, cy)` заданным цветом `ink` (#2081).
fn draw_smooth_glyphs(
    buf: &mut Rgba,
    cx: f32,
    cy: f32,
    indices: &[usize],
    font: &GlyphSet,
    gap: i32,
    ink: [u8; 4],
) {
    let glyphs: Vec<_> = indices.iter().map(|&idx| font[idx]).collect();
    let total_w: i32 =
        glyphs.iter().map(|g| g.width as i32).sum::<i32>() + (glyphs.len() as i32 - 1).max(0) * gap;
    let max_h = glyphs.iter().map(|g| g.height as i32).max().unwrap_or(0);
    let mut cursor_x = (cx - total_w as f32 * 0.5).round() as i32;
    let start_y = (cy - max_h as f32 * 0.5).round() as i32;
    for glyph in glyphs {
        for row in 0..glyph.height {
            for col in 0..glyph.width {
                let a = glyph.alpha[(row * glyph.width + col) as usize];
                if a == 0 {
                    continue;
                }
                let scaled_a = ((a as u32 * ink[3] as u32) / 255) as u8;
                buf.put(
                    cursor_x + col as i32,
                    start_y + row as i32,
                    [ink[0], ink[1], ink[2], scaled_a],
                );
            }
        }
        cursor_x += glyph.width as i32 + gap;
    }
}

/// Подбор индексов глифов для числа с ограничением `9+` (трей) или `99+` (панель задач).
fn counter_glyph_indices(count: u32, compact_overflow: bool) -> Vec<usize> {
    if count >= 100 {
        if compact_overflow {
            vec![9, PLUS_INDEX]
        } else {
            vec![9, 9, PLUS_INDEX]
        }
    } else if count >= 10 {
        vec![(count / 10) as usize, (count % 10) as usize]
    } else {
        vec![count as usize]
    }
}

/// Значок-оверлей панели задач Windows (32×32 → Win11/10 вписывает в 16×16 DIP слот, #2081):
/// крупный размер `L` во весь доступный слот, гладкие сглаженные цифры и крупная красная молния.
pub fn overlay_icon(state: BadgeState) -> Image<'static> {
    let size = 32u32;
    let mut buf = Rgba::new(size, size);
    let cx = 16.0;
    let cy = 16.0;
    match state.priority {
        BadgePriority::Urgent => {
            // Максимальная плотная красная молния во весь слот оверлея (вариант 8, #2081).
            draw_lightning(&mut buf, cx, cy, 33.5, TRAY_CUTOUT);
            draw_lightning(&mut buf, cx, cy, 30.5, BADGE_RED);
        }
        BadgePriority::Important | BadgePriority::Normal => {
            let is_important = state.priority == BadgePriority::Important;
            let fill = if is_important {
                BADGE_RED
            } else {
                BADGE_NORMAL_BG
            };
            let ink = if is_important {
                BADGE_WHITE
            } else {
                BADGE_NORMAL_INK
            };
            let indices = counter_glyph_indices(state.count, false);
            let (x0, y0, x1, y1, r, font, gap) = if indices.len() == 1 {
                (0.5, 0.5, 31.5, 31.5, 8.5, &GLYPHS_24, 1)
            } else if indices.len() == 2 {
                (0.0, 1.0, 32.0, 31.0, 8.0, &GLYPHS_20, 1)
            } else {
                (0.0, 2.0, 32.0, 30.0, 7.5, &GLYPHS_15, 0)
            };
            if is_important {
                fill_rounded_rect(&mut buf, x0, y0, x1, y1, r, fill);
            } else {
                // Светло-серый бейдж несёт тонкую рамку `#94A3B8`, чтобы не сливаться со светлой Windows.
                fill_rounded_rect(
                    &mut buf,
                    0.0,
                    y0.max(0.0),
                    32.0,
                    y1.min(32.0),
                    r,
                    BADGE_NORMAL_BORDER,
                );
                fill_rounded_rect(
                    &mut buf,
                    (x0 + 1.0).max(1.0),
                    (y0 + 1.0).max(1.0),
                    (x1 - 1.0).min(31.0),
                    (y1 - 1.0).min(31.0),
                    (r - 1.0).max(2.0),
                    fill,
                );
            }
            draw_smooth_glyphs(&mut buf, cx, cy, &indices, font, gap, ink);
        }
    }
    buf.into_image()
}

/// Иконка системного трея (32×32) с крупным бейджем размера `L` в правом-нижнем углу (#1425, #2081):
/// высота 20.5 px (~65% иконки), гладкие сглаженные цифры и тёмная отсечка `TRAY_CUTOUT`.
pub fn tray_icon_with_badge(state: BadgeState) -> Image<'static> {
    let mut buf = Rgba::from_image(base_icon());
    match state.priority {
        BadgePriority::Urgent => {
            // Крупная чистая красная молния в правом-нижнем углу без фоновой плашки (размер L, #2081).
            draw_lightning(&mut buf, 22.5, 21.5, 25.5, TRAY_CUTOUT);
            draw_lightning(&mut buf, 22.5, 21.5, 22.5, BADGE_RED);
        }
        BadgePriority::Important | BadgePriority::Normal => {
            let is_important = state.priority == BadgePriority::Important;
            let fill = if is_important {
                BADGE_RED
            } else {
                BADGE_NORMAL_BG
            };
            let ink = if is_important {
                BADGE_WHITE
            } else {
                BADGE_NORMAL_INK
            };
            let indices = counter_glyph_indices(state.count, true);
            let y0 = 11.5;
            let y1 = 32.0;
            let cy = (y0 + y1) * 0.5;
            let radius = 5.0;
            let (x0, font, gap) = if indices.len() == 1 {
                (12.0, &GLYPHS_16, 1)
            } else {
                (7.5, &GLYPHS_13, 0)
            };
            let x1 = 32.0;
            fill_rounded_rect(
                &mut buf,
                x0 - 1.5,
                y0 - 1.5,
                x1,
                y1,
                radius + 1.2,
                TRAY_CUTOUT,
            );
            fill_rounded_rect(&mut buf, x0, y0, x1, y1, radius, fill);
            draw_smooth_glyphs(&mut buf, (x0 + x1) * 0.5, cy, &indices, font, gap, ink);
        }
    }
    buf.into_image()
}

/// Русское склонение подписи числа важных уведомлений для тултипа трея.
fn plural_important(n: u32) -> &'static str {
    let mod100 = n % 100;
    let mod10 = n % 10;
    if (11..=14).contains(&mod100) {
        "важных"
    } else if mod10 == 1 {
        "важное"
    } else {
        "важных"
    }
}

/// Русское склонение подписи числа обычных непрочитанных уведомлений для тултипа трея (#2081).
fn plural_normal(n: u32) -> &'static str {
    let mod100 = n % 100;
    let mod10 = n % 10;
    if (11..=14).contains(&mod100) {
        "непрочитанных"
    } else if mod10 == 1 {
        "непрочитанное"
    } else {
        "непрочитанных"
    }
}

/// Форматирует тултип системного трея с учётом приоритета, числа и доступного обновления.
pub fn format_tooltip(
    app_name: &str,
    state: Option<BadgeState>,
    pending_update: Option<&str>,
) -> String {
    let base = match state {
        None => app_name.to_string(),
        Some(BadgeState {
            priority: BadgePriority::Urgent,
            count,
        }) => {
            if count > 1 {
                format!("{app_name} — срочные уведомления ({count})")
            } else {
                format!("{app_name} — срочное уведомление")
            }
        }
        Some(BadgeState {
            priority: BadgePriority::Important,
            count,
        }) => format!("{app_name} — {count} {}", plural_important(count)),
        Some(BadgeState {
            priority: BadgePriority::Normal,
            count,
        }) => format!("{app_name} — {count} {}", plural_normal(count)),
    };
    match pending_update {
        Some(ver) => format!("{base} · {ver} доступна"),
        None => base,
    }
}

/// Непосредственно применяет состояние бейджа к трею и оверлею панели задач.
fn render_and_apply(app: &AppHandle, state: Option<BadgeState>) {
    let name = crate::display_name(app);
    let pending_ver = updates::pending_version();
    let tooltip = format_tooltip(&name, state, pending_ver.as_deref());
    let tray_img = match state {
        Some(s) => tray_icon_with_badge(s),
        None => base_icon(),
    };
    tray_menu::set_tray_icon(app, tray_img);
    tray_menu::set_tray_tooltip(app, &tooltip);

    if let Some(win) = app.get_webview_window("main") {
        let overlay = state.map(overlay_icon);
        if let Err(e) = win.set_overlay_icon(overlay) {
            log::warn!("оверлей панели задач не обновлён: {e}");
        }
    }
}

/// Сохранить новое состояние бейджа в `ShellState` и применить к панели задач и трею.
pub fn apply(app: &AppHandle, state: Option<BadgeState>) {
    {
        let shell = app.state::<ShellState>();
        let mut inner = shell.inner.lock().unwrap();
        inner.badge = state;
    }
    render_and_apply(app, state);
}

/// Переприменить кэшированное состояние бейджа из `ShellState` (#1425):
/// зовётся после `show_main` (выход из трея), получения фокуса, выхода из
/// минимизации, `shell_ready` и системного сообщения `TaskbarCreated`.
pub fn reapply(app: &AppHandle) {
    let state = {
        let shell = app.state::<ShellState>();
        let inner = shell.inner.lock().unwrap();
        inner.badge
    };
    render_and_apply(app, state);
}

fn decode_png(bytes: &'static [u8]) -> Image<'static> {
    let img = image::load_from_memory(bytes).expect("иконка встроена в сборку");
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    Image::new_owned(rgba.into_raw(), w, h)
}

/// Единый значок приложения (#263, вердикт владельца 09.10): тёмно-синяя
/// скруглённая плитка с белым знаком — одинаков на тёмной и светлой теме
/// Windows; отсюда трей, окно и панель задач берут одну картинку.
pub fn base_icon() -> Image<'static> {
    static UNIFIED: &[u8] = include_bytes!("../icons/32x32.png");
    decode_png(UNIFIED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_badge_validates_priority_and_zero() {
        assert_eq!(parse_badge(None, None), Ok(None));
        assert_eq!(parse_badge(Some(0), Some("urgent")), Ok(None));
        assert_eq!(
            parse_badge(Some(3), None),
            Ok(Some(BadgeState {
                count: 3,
                priority: BadgePriority::Important,
            }))
        );
        assert_eq!(
            parse_badge(Some(1), Some("urgent")),
            Ok(Some(BadgeState {
                count: 1,
                priority: BadgePriority::Urgent,
            }))
        );
        assert_eq!(
            parse_badge(Some(7), Some("important")),
            Ok(Some(BadgeState {
                count: 7,
                priority: BadgePriority::Important,
            }))
        );
        assert_eq!(
            parse_badge(Some(5), Some("normal")),
            Ok(Some(BadgeState {
                count: 5,
                priority: BadgePriority::Normal,
            }))
        );
        assert_eq!(parse_badge(Some(5), Some("quiet")), Err("invalid_priority"));
    }

    #[test]
    fn format_tooltip_handles_priorities_and_pluralization() {
        assert_eq!(format_tooltip("Nodus", None, None), "Nodus");
        assert_eq!(
            format_tooltip("Nodus", None, Some("1.0.35")),
            "Nodus · 1.0.35 доступна"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Urgent,
                }),
                None
            ),
            "Nodus — срочное уведомление"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 3,
                    priority: BadgePriority::Urgent,
                }),
                None
            ),
            "Nodus — срочные уведомления (3)"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Important,
                }),
                None
            ),
            "Nodus — 1 важное"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 11,
                    priority: BadgePriority::Important,
                }),
                None
            ),
            "Nodus — 11 важных"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 21,
                    priority: BadgePriority::Important,
                }),
                None
            ),
            "Nodus — 21 важное"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Normal,
                }),
                None
            ),
            "Nodus — 1 непрочитанное"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 11,
                    priority: BadgePriority::Normal,
                }),
                None
            ),
            "Nodus — 11 непрочитанных"
        );
        assert_eq!(
            format_tooltip(
                "Nodus",
                Some(BadgeState {
                    count: 21,
                    priority: BadgePriority::Normal,
                }),
                None
            ),
            "Nodus — 21 непрочитанное"
        );
    }

    /// Композитный PNG-лист для визуальной самопроверки глазами (#1425):
    /// показывает панель задач и компактный трей в 3× масштабе + реальном 1×
    /// размере трея Windows (20×20) на светлом и тёмном фоне, а также сравнение
    /// вариантов молнии (квадратик с заливкой vs чистая молния без заливки).
    #[test]
    fn пишем_png_превью_в_target() {
        let target = std::env::var("CARGO_TARGET_DIR").unwrap_or_else(|_| "target".into());
        let dir = std::path::Path::new(&target).join("badge-preview");
        std::fs::create_dir_all(&dir).unwrap();

        let cases: [(&str, Option<BadgeState>); 9] = [
            ("clean", None),
            (
                "urgent",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Urgent,
                }),
            ),
            (
                "imp-1",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Important,
                }),
            ),
            (
                "imp-7",
                Some(BadgeState {
                    count: 7,
                    priority: BadgePriority::Important,
                }),
            ),
            (
                "imp-27",
                Some(BadgeState {
                    count: 27,
                    priority: BadgePriority::Important,
                }),
            ),
            (
                "imp-120",
                Some(BadgeState {
                    count: 120,
                    priority: BadgePriority::Important,
                }),
            ),
            (
                "norm-1",
                Some(BadgeState {
                    count: 1,
                    priority: BadgePriority::Normal,
                }),
            ),
            (
                "norm-14",
                Some(BadgeState {
                    count: 14,
                    priority: BadgePriority::Normal,
                }),
            ),
            (
                "norm-120",
                Some(BadgeState {
                    count: 120,
                    priority: BadgePriority::Normal,
                }),
            ),
        ];

        for (name, st) in cases {
            if let Some(s) = st {
                let ov = overlay_icon(s);
                image::RgbaImage::from_raw(ov.width(), ov.height(), ov.rgba().to_vec())
                    .unwrap()
                    .save(dir.join(format!("taskbar-{name}.png")))
                    .unwrap();
                let tr = tray_icon_with_badge(s);
                image::RgbaImage::from_raw(tr.width(), tr.height(), tr.rgba().to_vec())
                    .unwrap()
                    .save(dir.join(format!("tray-{name}.png")))
                    .unwrap();
            }
        }

        let blit_scaled = |dst: &mut Rgba, src: &Image<'static>, ox: i32, oy: i32, mult: u32| {
            let w = src.width();
            let h = src.height();
            let raw = src.rgba();
            for y in 0..h {
                for x in 0..w {
                    let i = ((y * w + x) * 4) as usize;
                    let c = [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]];
                    for sy in 0..mult {
                        for sx in 0..mult {
                            dst.put(ox + (x * mult + sx) as i32, oy + (y * mult + sy) as i32, c);
                        }
                    }
                }
            }
        };

        let scale = 3u32;
        let cell = 32 * scale + 24;
        let cols = cases.len() as u32;
        let rows = 4u32;
        let mut sheet = Rgba::new(cols * cell + 24, rows * cell + 24);
        let light_bg = [243, 243, 243, 255];
        let dark_bg = [32, 32, 32, 255];

        for row in 0..rows {
            let bg = if row % 2 == 0 { light_bg } else { dark_bg };
            let y_start = (row * cell + 12) as i32;
            for y in y_start..(y_start + cell as i32) {
                for x in 0..sheet.width as i32 {
                    sheet.put(x, y, bg);
                }
            }
            let is_tray = row >= 2;
            for (col, &(_, st)) in cases.iter().enumerate() {
                let ox = (col as u32 * cell + 24) as i32;
                let oy = y_start + 12;
                if is_tray {
                    let img = st.map(tray_icon_with_badge).unwrap_or_else(base_icon);
                    blit_scaled(&mut sheet, &img, ox, oy, scale);
                } else {
                    let base = base_icon();
                    blit_scaled(&mut sheet, &base, ox, oy, scale);
                    if let Some(s) = st {
                        let ov = overlay_icon(s);
                        let ov_img =
                            image::RgbaImage::from_raw(ov.width(), ov.height(), ov.rgba().to_vec())
                                .unwrap();
                        let resized = image::imageops::resize(
                            &ov_img,
                            16,
                            16,
                            image::imageops::FilterType::Lanczos3,
                        );
                        let ov16 = Image::new_owned(resized.into_raw(), 16, 16);
                        // Windows 11 рисует оверлей в правом-верхнем углу кнопки панели задач.
                        blit_scaled(&mut sheet, &ov16, ox + (16 * scale) as i32, oy, scale);
                    }
                }
            }
        }

        let sheet_path = dir.join("preview-sheet.png");
        image::RgbaImage::from_raw(sheet.width, sheet.height, sheet.data)
            .unwrap()
            .save(&sheet_path)
            .unwrap();
        assert!(sheet_path.exists());
    }
}
