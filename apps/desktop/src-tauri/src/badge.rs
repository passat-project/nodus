//! Бейдж непрочитанных на панели задач Windows и в системном трее (#1425).
//!
//! Поддерживает ровно два старших уровня (решение владельца 14.12.2026):
//! - `Urgent` — фирменный индиго (`--primary`) + белая молния без цифр;
//! - `Important` — красный счётчик (`1..99`, `9+` в трее / `99+` на панели задач).
//!
//! Серые (`normal`) и тихие (`quiet`) события бейдж не зажигают.
//!
//! Последнее состояние кэшируется в `ShellState.inner.badge`, чтобы гарантированно
//! восстанавливать оверлей после скрытия/показа из трея, фокуса, `shell_ready` и
//! перезапуска `explorer.exe` (`TaskbarCreated`).

use tauri::image::Image;
use tauri::{AppHandle, Manager};

use crate::state::ShellState;
use crate::{tray_menu, updates};

/// Красный тон `destructive` для важных событий (`important`).
const BADGE_RED: [u8; 4] = [229, 72, 77, 255];
/// Фирменный индиго `--primary` (чуть ярче для контраста поверх тёмной плитки Nodus).
const BADGE_PRIMARY: [u8; 4] = [94, 106, 210, 255];
/// Чистый белый для глифов цифр и молнии.
const BADGE_WHITE: [u8; 4] = [255, 255, 255, 255];
/// Тонкая тёмно-синяя отсечка вокруг бейджа в трее, отделяющая заливку от плитки логотипа.
const TRAY_CUTOUT: [u8; 4] = [14, 22, 38, 235];

/// Приоритет бейджа оболочки (#1425): только два старших уровня.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadgePriority {
    /// Срочное уведомление — молния без цифр.
    Urgent,
    /// Важное уведомление — красный счётчик.
    Important,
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
        Some(_) => return Err("invalid_priority"),
    };
    Ok(Some(BadgeState {
        count: n,
        priority: parsed_priority,
    }))
}

/// 3×5 пиксельный шрифт цифр (row-major, первый символ — левый верх).
const DIGITS: [&str; 10] = [
    "111101101101111", // 0
    "010110010010111", // 1
    "111001111100111", // 2
    "111001111001111", // 3
    "101101111001001", // 4
    "111100111001111", // 5
    "111100111101111", // 6
    "111001001001001", // 7
    "111101111101111", // 8
    "111101111001111", // 9
];

/// Компактный плюс 3×5 для `9+` и `99+`.
const PLUS_GLYPH: &str = "000010111010000";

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

/// Сглаженный скруглённый прямоугольник (капсула/круг) через знаковое расстояние (SDF).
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

/// Проверка попадания точки в выпуклый/простой полигон (алгоритм чётности луча).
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

/// Чёткий белый глиф молнии (нормализованный силуэт Zap) с 4×4 суперсэмплингом.
fn draw_lightning(buf: &mut Rgba, cx: f32, cy: f32, height: f32, color: [u8; 4]) {
    // Нормализованные координаты молнии в квадрате [-0.5..0.5] × [-0.5..0.5].
    const ZAP_POLY: [(f32, f32); 6] = [
        (0.14, -0.50),  // верхний острый пик
        (-0.38, 0.06),  // левый уступ
        (-0.02, 0.06),  // внутренний левый излом
        (-0.14, 0.50),  // нижний острый пик
        (0.38, -0.06),  // правый уступ
        (0.02, -0.06),  // внутренний правый излом
    ];
    let scaled: Vec<(f32, f32)> = ZAP_POLY
        .iter()
        .map(|&(nx, ny)| (cx + nx * height, cy + ny * height))
        .collect();
    let half = height * 0.55;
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

/// Отрисовка пиксельных цифр (и знака `+`) ровно по центру `(cx, cy)`.
fn draw_glyphs(buf: &mut Rgba, cx: f32, cy: f32, glyphs: &[&str], scale: i32, gap: i32) {
    let glyph_w = 3 * scale;
    let glyph_h = 5 * scale;
    let count = glyphs.len() as i32;
    let total_w = count * glyph_w + (count - 1).max(0) * gap;
    let start_x = (cx - total_w as f32 * 0.5).round() as i32;
    let start_y = (cy - glyph_h as f32 * 0.5).round() as i32;
    for (idx, glyph) in glyphs.iter().enumerate() {
        let gx = start_x + idx as i32 * (glyph_w + gap);
        for row in 0..5usize {
            for col in 0..3usize {
                if glyph.as_bytes()[row * 3 + col] == b'1' {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            buf.put(
                                gx + col as i32 * scale + sx,
                                start_y + row as i32 * scale + sy,
                                BADGE_WHITE,
                            );
                        }
                    }
                }
            }
        }
    }
}

/// Подбор списка глифов для числа с опциональным ограничением `9+` (трей) или `99+` (таскбар).
fn counter_glyphs(count: u32, compact_overflow: bool) -> Vec<&'static str> {
    if count >= 100 {
        if compact_overflow {
            vec![DIGITS[9], PLUS_GLYPH]
        } else {
            vec![DIGITS[9], DIGITS[9], PLUS_GLYPH]
        }
    } else if count >= 10 {
        vec![DIGITS[(count / 10) as usize], DIGITS[(count % 10) as usize]]
    } else {
        vec![DIGITS[count as usize]]
    }
}

/// Значок-оверлей панели задач Windows (24×24): Windows уменьшает его до 16×16
/// в правом-нижнем углу кнопки окна, поэтому занимаем почти всю площадь холста
/// ради максимальной читаемости цифр и молнии.
pub fn overlay_icon(state: BadgeState) -> Image<'static> {
    let size = 24u32;
    let mut buf = Rgba::new(size, size);
    let cx = 12.0;
    let cy = 12.0;
    match state.priority {
        BadgePriority::Urgent => {
            fill_rounded_rect(&mut buf, 1.0, 1.0, 23.0, 23.0, 11.0, BADGE_PRIMARY);
            draw_lightning(&mut buf, cx, cy, 15.0, BADGE_WHITE);
        }
        BadgePriority::Important => {
            let glyphs = counter_glyphs(state.count, false);
            if glyphs.len() == 1 {
                fill_rounded_rect(&mut buf, 2.0, 2.0, 22.0, 22.0, 10.0, BADGE_RED);
                draw_glyphs(&mut buf, cx, cy, &glyphs, 2, 2);
            } else if glyphs.len() == 2 {
                fill_rounded_rect(&mut buf, 1.0, 3.0, 23.0, 21.0, 9.0, BADGE_RED);
                draw_glyphs(&mut buf, cx, cy, &glyphs, 2, 2);
            } else {
                // `99+`: компактный межзнаковый зазор 1px в широкой капсуле.
                fill_rounded_rect(&mut buf, 0.5, 3.5, 23.5, 20.5, 8.5, BADGE_RED);
                draw_glyphs(&mut buf, cx, cy, &glyphs, 2, 1);
            }
        }
    }
    buf.into_image()
}

/// Иконка системного трея (32×32) с компактным бейджем в правом-нижнем углу
/// (паттерн Битрикс24, #1425): высота бейджа ~17 px (половина иконки трея),
/// тонкая тёмная отсечка отделяет заливку от плитки логотипа, верх и левая часть
/// гексагонального знака Nodus остаются полностью узнаваемыми.
pub fn tray_icon_with_badge(state: BadgeState) -> Image<'static> {
    let mut buf = Rgba::from_image(base_icon());
    let y0 = 14.0;
    let y1 = 31.5;
    let cy = (y0 + y1) * 0.5;
    match state.priority {
        BadgePriority::Urgent => {
            let x0 = 14.0;
            let x1 = 31.5;
            let r = (y1 - y0) * 0.5;
            fill_rounded_rect(&mut buf, x0 - 1.0, y0 - 1.0, x1 + 0.5, y1 + 0.5, r + 1.0, TRAY_CUTOUT);
            fill_rounded_rect(&mut buf, x0, y0, x1, y1, r, BADGE_PRIMARY);
            draw_lightning(&mut buf, (x0 + x1) * 0.5, cy, 12.5, BADGE_WHITE);
        }
        BadgePriority::Important => {
            let glyphs = counter_glyphs(state.count, true);
            let r = (y1 - y0) * 0.5;
            if glyphs.len() == 1 {
                let x0 = 14.0;
                let x1 = 31.5;
                fill_rounded_rect(&mut buf, x0 - 1.0, y0 - 1.0, x1 + 0.5, y1 + 0.5, r + 1.0, TRAY_CUTOUT);
                fill_rounded_rect(&mut buf, x0, y0, x1, y1, r, BADGE_RED);
                draw_glyphs(&mut buf, (x0 + x1) * 0.5, cy, &glyphs, 2, 1);
            } else {
                // Двузначное число (`10..99`) или `9+`: компактная капсула высотой 17.5px.
                let x0 = 10.5;
                let x1 = 31.5;
                fill_rounded_rect(&mut buf, x0 - 1.0, y0 - 1.0, x1 + 0.5, y1 + 0.5, r + 1.0, TRAY_CUTOUT);
                fill_rounded_rect(&mut buf, x0, y0, x1, y1, r, BADGE_RED);
                draw_glyphs(&mut buf, (x0 + x1) * 0.5, cy, &glyphs, 2, 1);
            }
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
        assert_eq!(parse_badge(Some(5), Some("normal")), Err("invalid_priority"));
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
    }

    /// Композитный PNG-лист для визуальной самопроверки глазами (#1425):
    /// показывает панель задач (плитка 32×32 + оверлей 16×16 как в Windows) и
    /// системный трей (32×32) в 4× масштабе на светлом (`#F3F3F3`) и тёмном
    /// (`#1C1C1C`) фоне панели задач Windows.
    #[test]
    fn пишем_png_превью_в_target() {
        let target = std::env::var("CARGO_TARGET_DIR").unwrap_or_else(|_| "target".into());
        let dir = std::path::Path::new(&target).join("badge-preview");
        std::fs::create_dir_all(&dir).unwrap();

        let cases: [(&str, Option<BadgeState>); 6] = [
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
        ];

        // Сохраняем одиночные PNG (оверлей + трей) для быстрой инспекции.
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

        // Композитный лист: 4 строки (Light Taskbar, Dark Taskbar, Light Tray, Dark Tray) × 6 кейсов в 3×.
        let scale = 3u32;
        let cell = 32 * scale + 24;
        let cols = cases.len() as u32;
        let rows = 4u32;
        let mut sheet = Rgba::new(cols * cell + 24, rows * cell + 24);
        let light_bg = [243, 243, 243, 255];
        let dark_bg = [28, 28, 28, 255];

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
                        // Windows рисует 24×24 оверлей уменьшенным до ~16×16 в правом-нижнем углу 32×32 кнопки.
                        let ov = overlay_icon(s);
                        let ov_img = image::RgbaImage::from_raw(
                            ov.width(),
                            ov.height(),
                            ov.rgba().to_vec(),
                        )
                        .unwrap();
                        let resized = image::imageops::resize(
                            &ov_img,
                            18,
                            18,
                            image::imageops::FilterType::Lanczos3,
                        );
                        let ov18 = Image::new_owned(resized.into_raw(), 18, 18);
                        blit_scaled(
                            &mut sheet,
                            &ov18,
                            ox + (16 * scale) as i32,
                            oy + (16 * scale) as i32,
                            scale,
                        );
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
