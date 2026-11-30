//! Плашка таймера (#1049): always-on-top frameless окно на периметре монитора
//! — живёт поверх CAD и других программ, пока идёт (или стоит на паузе)
//! таймер учёта времени. НЕ часть личного стека попапов и НЕ слот скачивания:
//! одиночное окно без угасания и автоскрытия — висит, пока портал не пришлёт
//! `set_timer_widget_state(null)` (таймера нет — плашки на экране нет).
//!
//! Метка `popup-timer` — осознанно в пространстве `popup-*`: статическая
//! capability `shell-ui` (windows: `popup-*`) и цикл темы `set_ui_theme`
//! покрывают окно без правок ACL; маршрутизация `popup_ready`/`popup_get_data`
//! — по метке, как у слота скачивания (#1038). В стек попапов окно НЕ
//! входит: своя ветка Destroyed в lib.rs — раньше общей `popup-*`.
//!
//! Геометрия (канон концепта 25.11): пилюля всегда ГОРИЗОНТАЛЬНА и висит
//! заподлицо на периметре рабочей области — верх/лево/право (низ занят
//! панелью задач); углы tl/tr/bl/br — крайние точки боковых рёбер и верхнего,
//! нижние углы садятся ровно на панель задач. Позиция = ребро + доля вдоль
//! него (ratio 0..1) — переживает смену монитора/DPI; хранится локально в
//! `timer-widget.json` конфиг-каталога (без токенов и кредов, ADR-0019).
//! Перетаскивание — нативное `start_dragging` (свободное за пилюлю), после
//! затихания Moved-шлейфа (debounce) окно примагничивается к ближайшему
//! разрешённому ребру/углу — свободного парения нет.
//!
//! Фокус (#709): окно неактивируемое (`.focusable(false)` — tao держит
//! `WS_EX_NOACTIVATE`), клики по кнопкам при этом работают, а клавиатуру
//! плашка не крадёт ни при показе, ни при перетаскивании. Webview-ребёнок
//! всё равно способен забрать фокус программно — HWND регистрируется в
//! `popups::focus_targets`, гвард focus.rs возвращает каретку сам.
//!
//! Файл осознанно >500 строк: состояние окна (payload/готовность/геометрия/
//! док), чистые функции геометрии и их inline-тесты держат один мьютекс и
//! общие инварианты — по образцу download_slot.rs.

use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use serde::Deserialize;
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};
use windows::Win32::UI::WindowsAndMessaging::{
    SetWindowPos, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOZORDER,
};

use crate::bridge;
use crate::popups::show_without_activation;

/// Метка окна плашки таймера. В пространстве `popup-*` — ради capability и
/// темы (см. шапку), но маршруты стека её не знают.
pub(crate) const LABEL: &str = "popup-timer";

/// Геометрия пилюли (логические px): ширина — по факту контента (мини-UI
/// измеряет и сообщает `timer_widget_set_size`, по образцу #406), константы —
/// стартовые до первого измерения и границы валидации IPC. Узкая плашка:
/// компактная пилюля ~120 px, развёрнутая с именем — до 300 (длинные имена
/// обрезаются многоточием в самом UI).
pub(crate) const START_W: f64 = 120.0;
pub(crate) const START_H: f64 = 40.0;
pub(crate) const MIN_W: f64 = 48.0;
pub(crate) const MAX_W: f64 = 400.0;
pub(crate) const MIN_H: f64 = 24.0;
pub(crate) const MAX_H: f64 = 96.0;

/// Ширина ОКНА плашки — фиксированная и максимальная (вердикт 30.11):
/// окно никогда не ресайзится и не двигается при раскрытии/сужении —
/// анимируется только плашка внутри, поэтому мерцания WebView2 нет ни на
/// правом краю, ни сверху. Видимая/кликабельная площадь обрезается
/// оконным регионом до границ плашки (пустота не ловит клики).
pub(crate) const FIXED_W: f64 = MAX_W;

/// Затихание Moved-шлейфа перетаскивания: спустя столько тишины считаем
/// хват завершённым и примагничиваем окно к ближайшему ребру/углу.
const SNAP_IDLE_MS: u64 = 220;

/// Магнит углов (концепт #1049): смещение вдоль ребра ближе этого порога
/// к концу защёлкивается ровно в угол — «примагнитка в любой угол».
const CORNER_MAGNET_PX: i32 = 48;

/// Готовность мини-UI (#305): показ только после применения темы и первого
/// кадра; не прогрелся за таймаут — показываем как есть (таймер важнее кадра).
const READY_FALLBACK_MS: u64 = 1200;

/// Ребро периметра рабочей области, к которому примагничена пилюля.
/// Низа нет — там панель задач; нижние углы достижимы как концы боковых рёбер.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Edge {
    Top,
    Left,
    Right,
}

/// Док позиции: ребро + доля вдоль него (0 — начало, 1 — конец). Доля, а не
/// пиксели: переживает смену разрешения/DPI/монитора без съезда в угол.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Dock {
    pub(crate) edge: Edge,
    pub(crate) ratio: f64,
}

impl Default for Dock {
    /// Первый запуск: верхнее ребро по центру — герой-кадр концепта; не
    /// накрывает ни кнопки окна (справа), ни заголовок (слева) целиком.
    fn default() -> Self {
        Dock {
            edge: Edge::Top,
            ratio: 0.5,
        }
    }
}

/// Рабочая область монитора в физических px + масштаб (DPI) для перевода
/// логических размеров пилюли.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct WorkArea {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) w: i32,
    pub(crate) h: i32,
    pub(crate) scale: f64,
}

/// Куда ставить окно для дока: чистая функция (юнит-тесты). `w`/`h` —
/// размер пилюли в физических px. Координаты — левый верх окна.
pub(crate) fn dock_to_xy(dock: Dock, area: WorkArea, w: i32, h: i32) -> (i32, i32) {
    let ratio = dock.ratio.clamp(0.0, 1.0);
    match dock.edge {
        Edge::Top => {
            let span = (area.w - w).max(0);
            (area.x + (ratio * f64::from(span)).round() as i32, area.y)
        }
        Edge::Left => {
            let span = (area.h - h).max(0);
            (area.x, area.y + (ratio * f64::from(span)).round() as i32)
        }
        Edge::Right => {
            let span = (area.h - h).max(0);
            (
                area.x + area.w - w,
                area.y + (ratio * f64::from(span)).round() as i32,
            )
        }
    }
}

/// Ближайший разрешённый док к точке (cx, cy) — центру окна после хвата.
/// Проецируем центр на центральные линии трёх рёбер (точка-отрезок), берём
/// ближайшую проекцию. Чистая функция — юнит-тесты на все рёбра и углы.
pub(crate) fn snap_to_edge(cx: i32, cy: i32, area: WorkArea, w: i32, h: i32) -> Dock {
    // Центральные линии рёбер в координатах центра окна.
    let x_lo = area.x + w / 2;
    let x_hi = area.x + area.w - w / 2;
    let y_lo = area.y + h / 2;
    let y_hi = area.y + area.h - h / 2;
    let clamp = |v: i32, lo: i32, hi: i32| v.max(lo).min(hi.max(lo));
    // (квадрат расстояния, edge, ratio)
    let mut best: Option<(i64, Edge, f64)> = None;
    let mut consider = |edge: Edge, px: i32, py: i32, span: i32, along: i32| {
        let dx = i64::from(cx - px);
        let dy = i64::from(cy - py);
        let dist = dx * dx + dy * dy;
        let ratio = if span <= 0 {
            0.0
        } else {
            // Магнит углов (концепт #1049): вблизи конца ребра доля защёлкивается
            // ровно в 0/1 — пилюля встаёт в угол заподлицо, а не в 10 px от него.
            let along_px = along.clamp(0, span);
            let snapped = if along_px < CORNER_MAGNET_PX {
                0
            } else if span - along_px < CORNER_MAGNET_PX {
                span
            } else {
                along_px
            };
            f64::from(snapped) / f64::from(span)
        };
        if best.is_none_or(|(d, _, _)| dist < d) {
            best = Some((dist, edge, ratio));
        }
    };
    // Верх: центр-линия y = y_lo, ближайшая точка — clamp cx в её пролёт.
    consider(Edge::Top, clamp(cx, x_lo, x_hi), y_lo, area.w - w, cx - x_lo);
    // Лево/право: x = x_lo / x_hi (правое — линия центра у правой рамки).
    consider(Edge::Left, x_lo, clamp(cy, y_lo, y_hi), area.h - h, cy - y_lo);
    consider(
        Edge::Right,
        area.x + area.w - w / 2,
        clamp(cy, y_lo, y_hi),
        area.h - h,
        cy - y_lo,
    );
    let (_, edge, ratio) = best.expect("три ребра всегда дают кандидата");
    Dock { edge, ratio }
}

/// Каких рамок монитора касается пилюля при финальной геометрии — мини-UI
/// строит скругления: угол у рамки прямой, скруглён только внутренний
/// (концепт #1049). Чистая функция — юнит-тесты на углы и середины рёбер.
pub(crate) fn frame_touches(x: i32, y: i32, w: i32, h: i32, area: WorkArea) -> (bool, bool, bool, bool) {
    (
        y <= area.y,                 // top
        x + w >= area.x + area.w,    // right
        y + h >= area.y + area.h,    // bottom (углы bl/br — на панели задач)
        x <= area.x,                 // left
    )
}

/// Направление расширения пилюли (для стрелки, НЕ для flip раскладки —
/// раскладка не зеркалится нигде, вердикт владельца 30.11: стрелка не должна
/// прыгать с конца на конец). True — раскрытие идёт влево (правое ребро и
/// правая половина верхнего): рост ширины там уводит левый край к центру.
fn mirrored(dock: Dock) -> bool {
    dock.edge == Edge::Right || (dock.edge == Edge::Top && dock.ratio > 0.5)
}

/// Состояние плашки. Мьютекс-статика (как download_slot): команды и события
/// приходят с разных потоков, лок не держится через вызовы окон.
struct WidgetState {
    /// Последний payload портала (валидированный JSON контракта) — источник
    /// pull-модели и live-push. None — таймера нет, окна быть не должно.
    payload: Option<serde_json::Value>,
    window_live: bool,
    /// Создание окна в полёте (async-билд): повторный state-push не плодит
    /// дубли (гонка как у плашки «Скрыть все», #408).
    creating: bool,
    /// `popup_ready` пришёл (или fallback): показывать можно.
    ready: bool,
    /// Окно сейчас видимо.
    shown: bool,
    /// Фактические размеры от мини-UI (логические px).
    width: f64,
    height: f64,
    /// HWND — гварду клавиатурного фокуса (#709).
    hwnd: isize,
    /// Текущий док (последний применённый/восстановленный).
    dock: Dock,
    /// Последняя применённая геометрия (физические px) — дедуп перестановок.
    placed: Option<(i32, i32, i32, i32)>,
    /// Сигнатура последнего push геометрии в мини-UI: ребро + направление
    /// стрелки + касания рамок — скругления не отстают от drag (30.11).
    dock_sig: (Edge, bool, (bool, bool, bool, bool)),
    /// Момент последнего программного ресайза/рельсового кадра: Moved-шлейф
    /// от собственных перестановок не должен запускать повторный snap —
    /// иначе пилюля «пружинит» у правого ребра при раскрытии.
    last_geom_change: Option<std::time::Instant>,
    /// Поколение отложенного закрытия: null-пуш не закрывает окно, если
    /// состояние вернулось раньше дебаунса (антимерцание).
    close_gen: u64,
}

const fn fresh_state() -> WidgetState {
    WidgetState {
        payload: None,
        window_live: false,
        creating: false,
        ready: false,
        shown: false,
        width: START_W,
        height: START_H,
        hwnd: 0,
        // Dock::default() не const — литерал того же дефолта (верх, центр).
        dock: Dock {
            edge: Edge::Top,
            ratio: 0.5,
        },
        placed: None,
        dock_sig: (Edge::Top, false, (true, false, false, false)),
        last_geom_change: None,
        close_gen: 0,
    }
}

static WIDGET: Mutex<WidgetState> = Mutex::new(fresh_state());

fn state() -> std::sync::MutexGuard<'static, WidgetState> {
    WIDGET.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Метка — окно плашки таймера (маршрутизация команд в popups.rs/lib.rs).
pub(crate) fn is_widget(label: &str) -> bool {
    label == LABEL
}

/// HWND плашки — гвард фокуса (#709): webview-ребёнок плашки тоже может
/// украсть клавиатуру, гвард обязан узнавать окно как своё.
pub(crate) fn widget_hwnd() -> Option<isize> {
    let st = state();
    (st.window_live && st.hwnd != 0).then_some(st.hwnd)
}

// ---------------------------------------------------------------------------
// Локальное запоминание позиции (timer-widget.json в конфиг-каталоге).
// Только геометрия — никаких токенов/кредов (ADR-0019); битый файл = дефолт.
// ---------------------------------------------------------------------------

fn dock_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("timer-widget.json"))
}

fn load_dock(app: &AppHandle) -> Dock {
    #[derive(serde::Deserialize)]
    struct Saved {
        edge: Edge,
        ratio: f64,
    }
    let parsed = dock_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|raw| serde_json::from_str::<Saved>(&raw).ok());
    match parsed {
        Some(saved) if saved.ratio.is_finite() => Dock {
            edge: saved.edge,
            ratio: saved.ratio.clamp(0.0, 1.0),
        },
        _ => Dock::default(),
    }
}

fn save_dock(app: &AppHandle, dock: Dock) {
    let Some(file) = dock_file(app) else { return };
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(
        &file,
        serde_json::json!({ "edge": dock.edge, "ratio": dock.ratio }).to_string(),
    );
}

// ---------------------------------------------------------------------------
// Входной контракт портала (зеркало timerWidgetStateSchema, contracts).
// Rust валидирует границу сам — рассинхрон = баг (security-аудит #254).
// ---------------------------------------------------------------------------

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimerWidgetTaskIn {
    pub id: String,
    pub number: i64,
    pub title: String,
}

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimerWidgetSettingsIn {
    pub expanded: bool,
    pub show_seconds: bool,
}

#[derive(Clone, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimerWidgetStateIn {
    pub entry_id: String,
    pub task: TimerWidgetTaskIn,
    pub state: String,
    pub elapsed_seconds: i64,
    pub updated_at: String,
    pub theme: String,
    pub settings: TimerWidgetSettingsIn,
}

/// Причина отказа контракта состояния — стабильный код для лога. Чистая
/// функция — юнит-тесты границы.
fn state_invalid_reason(input: &TimerWidgetStateIn) -> Option<&'static str> {
    if !bridge::is_valid_conversation(&input.entry_id) {
        return Some("entry_id");
    }
    if !bridge::is_valid_conversation(&input.task.id) {
        return Some("task_id");
    }
    if !(0..=999_999).contains(&input.task.number) {
        return Some("task_number");
    }
    if input.task.title.is_empty() || input.task.title.chars().count() > 500 {
        return Some("task_title");
    }
    if !matches!(input.state.as_str(), "running" | "paused") {
        return Some("state");
    }
    if !(0..=86_400 * 365).contains(&input.elapsed_seconds) {
        return Some("elapsed");
    }
    if input.updated_at.is_empty() || input.updated_at.len() > 40 {
        return Some("updated_at");
    }
    if !matches!(input.theme.as_str(), "light" | "dark") {
        return Some("theme");
    }
    None
}

/// Payload для мини-UI: состояние портала + тема оболочки (authority для
/// окон, #305) + геометрия дока (зеркало/касания рамок — порядок элементов
/// и скругления считает UI, но факты геометрии знает только Rust).
fn payload_for_ui(payload: &serde_json::Value, dock: Dock, area: Option<(WorkArea, i32, i32)>) -> serde_json::Value {
    let mut value = payload.clone();
    value["theme"] = serde_json::json!(bridge::ui_theme());
    value["dock"] = serde_json::json!({
        "edge": dock.edge,
        "mirror": mirrored(dock),
    });
    if let Some((area, w, h)) = area {
        let (x, y) = dock_to_xy(dock, area, w, h);
        let (top, right, bottom, left) = frame_touches(x, y, w, h, area);
        value["dock"]["touch"] = serde_json::json!({
            "top": top, "right": right, "bottom": bottom, "left": left,
        });
    }
    value
}

/// Pull-модель: окно забирает данные само после загрузки (гонки с маунтом
/// React нет). Тема прикладывается — видимые кадры всегда в теме портала.
pub(crate) fn data_for_ui(app: &AppHandle) -> Option<serde_json::Value> {
    let st = state();
    let payload = st.payload.clone()?;
    let dock = st.dock;
    let (width, height) = (st.width, st.height);
    drop(st);
    let area = work_area_for(app).map(|(area, scale)| {
        let w = (width * scale).round() as i32;
        let h = (height * scale).round() as i32;
        (area, w, h)
    });
    Some(payload_for_ui(&payload, dock, area))
}

// ---------------------------------------------------------------------------
// Монитор и рабочая область. Истина — монитор окна (куда перетащили), резерв —
/// курсор → главное окно → первичный (как anchor.rs #588).
// ---------------------------------------------------------------------------

fn work_area_for(app: &AppHandle) -> Option<(WorkArea, f64)> {
    let monitor = app
        .get_webview_window(LABEL)
        .and_then(|win| win.current_monitor().ok().flatten())
        .or_else(|| {
            app.cursor_position()
                .ok()
                .and_then(|pos| app.monitor_from_point(pos.x, pos.y).ok().flatten())
        })
        .or_else(|| {
            app.get_webview_window("main")
                .and_then(|main| main.current_monitor().ok().flatten())
        })
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let wa = monitor.work_area();
    let scale = monitor.scale_factor();
    Some((
        WorkArea {
            x: wa.position.x,
            y: wa.position.y,
            w: wa.size.width as i32,
            h: wa.size.height as i32,
            scale,
        },
        scale,
    ))
}

/// Атомарная перестановка окна (семантика раскладчика стека): позиция+размер
/// одним `SetWindowPos`, без смены z-порядка и без активации. Синхронно, без
/// SWP_ASYNCWINDOWPOS: асинхронная очередь переставляла кадры анимации ширины
/// вразнобой — правый край «пружинил» при раскрытии (вердикт 30.11).
fn set_window_pos(win: &WebviewWindow, x: i32, y: i32, width: i32, height: i32) {
    let Ok(hwnd) = win.hwnd() else { return };
    unsafe {
        let _ = SetWindowPos(
            HWND(hwnd.0),
            None,
            x,
            y,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOCOPYBITS,
        );
    }
}

/// Переставить окно по доку и текущим размерам. Якорный конец держится самой
/// геометрией ребра: на правом ребре правый край прибит (x = право − w), рост
/// ширины уводит левый край к центру экрана — сужение/расширение к имени,
/// как в концепте; на верхнем/левом левый край неподвижен относительно дока.
pub(crate) fn reposition(app: &AppHandle) {
    let (width, height, dock) = {
        let st = state();
        if !st.window_live {
            return;
        }
        (st.width, st.height, st.dock)
    };
    let Some((area, scale)) = work_area_for(app) else {
        return;
    };
    // Окно фиксированной ширины: позиция/размер не меняются при анимации.
    let w = (FIXED_W * scale).round() as i32;
    let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    let (x, y) = dock_to_xy(dock, area, w, h);
    {
        let mut st = state();
        if st.placed == Some((x, y, w, h)) {
            return;
        }
        st.placed = Some((x, y, w, h));
    }
    if let Some(win) = app.get_webview_window(LABEL) {
        set_window_pos(&win, x, y, w, h);
    }
}

/// JSON как JS-литерал для eval: serde_json оставляет U+2028/U+2029 сырыми
/// внутри строк, а для JavaScript это разделители строки — eval такого
/// литерала ломается. Экранируем только эти два символа, остальное уже
/// экранирует serde_json.
fn json_for_eval(value: &serde_json::Value) -> String {
    serde_json::to_string(value)
        .unwrap_or_else(|_| "null".into())
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

/// Live-push нового состояния в живое окно: полный payload мини-UI одним
/// eval (без pull-переспрашивания — данные и так в Rust). Геометрия дока
/// прикладывается — смена ребра меняет зеркало и скругления тем же кадром.
fn push_state_to_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window(LABEL) else {
        return;
    };
    let Some(json) = data_for_ui(app) else { return };
    let js = format!(
        "window.__timerWidgetState && window.__timerWidgetState({})",
        json_for_eval(&json)
    );
    let _ = win.eval(js.as_str());
}

/// Решить показ/скрытие: показываем, когда есть payload и мини-UI прогрет.
/// Никаких фокус-гейтов (плашка живёт поверх ЧУЖИХ программ — в этом её
/// смысл) и никакого автоскрытия: таймер есть — плашка видна всегда.
fn sync_visibility(app: &AppHandle, reason: &'static str) {
    let show = {
        let st = state();
        match (st.payload.is_some() && st.ready, st.shown) {
            (true, false) => Some(true),
            (false, true) => Some(false),
            _ => None,
        }
    };
    let Some(show) = show else { return };
    let Some(win) = app.get_webview_window(LABEL) else {
        return;
    };
    state().shown = show;
    if show {
        show_without_activation(&win, LABEL);
        log::info!("timer-widget: показан ({reason})");
    } else {
        let _ = win.hide();
        log::info!("timer-widget: скрыт ({reason})");
    }
}

/// Создать скрытое окно плашки — сразу на своём месте (док), показ — только
/// по готовности. Флаги — как у попапов: неактивируемое, поверх, без рамки
/// и тени, прозрачное (скругления рисует карточка CSS).
fn create_window(app: &AppHandle) {
    {
        let mut st = state();
        if st.window_live || st.creating {
            return;
        }
        st.creating = true;
    }
    // Док — из локального файла позиции: файл пишется на каждый магнит,
    // поэтому он всегда не старше памяти; переживает перезапуск оболочки.
    {
        let mut st = state();
        st.dock = load_dock(app);
    }
    // Позиция билдера — док в логических px: системный каскад в левом верхнем
    // углу не показывается даже при неудачной раскладке (#588).
    let position = work_area_for(app).map(|(area, scale)| {
        let (width, height, dock) = {
            let st = state();
            (st.width, st.height, st.dock)
        };
        let _ = width;
        let w = (FIXED_W * scale).round() as i32;
        let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
        let (x, y) = dock_to_xy(dock, area, w, h);
        (f64::from(x) / scale, f64::from(y) / scale)
    });
    let (_width, height) = {
        let st = state();
        (st.width, st.height)
    };
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Nodus")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focused(false)
        // Неактивируемое окно: клики работают, клавиатуру не крадёт (#709).
        .focusable(false)
        .inner_size(FIXED_W, height)
        .visible(false)
        .transparent(true)
        .shadow(false)
        .additional_browser_args(crate::WEBVIEW2_BROWSER_ARGS);
    if let Some((x, y)) = position {
        builder = builder.position(x, y);
    }
    match builder.build() {
        Ok(win) => {
            {
                let mut st = state();
                st.creating = false;
                st.window_live = true;
                st.ready = false;
                if let Ok(handle) = win.hwnd() {
                    st.hwnd = handle.0 as isize;
                }
            }
            crate::bridge::apply_ui_theme(&win);
            log::info!("timer-widget: окно создано (показ после popup_ready)");
            crate::focus::reclaim(app, "создание плашки таймера");
            crate::focus::arm_guard(app, "сторож после создания плашки");
            reposition(app);
            // Страховка ready-gate (#305): вебвью не поднялся — считать
            // готовым принудительно, таймер важнее одного некрасивого кадра.
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(READY_FALLBACK_MS));
                if state().window_live {
                    ready(&app);
                }
            });
        }
        Err(e) => {
            log::error!("timer-widget: окно НЕ создано: {e}");
            state().creating = false;
        }
    }
}

/// Мини-UI прогрет (тема применена, первый кадр, #305): показать можно.
pub(crate) fn ready(app: &AppHandle) {
    {
        let mut st = state();
        if !st.window_live || st.ready {
            return;
        }
        st.ready = true;
    }
    sync_visibility(app, "popup_ready");
}

/// Состояние от портала: валидировано, сохранено, окно создано/обновлено
/// или закрыто. Async обязателен: создание окна в синхронном контексте
/// дедлокит WebView2 (gotcha «Десктоп»). `None` — таймера нет: плашка
/// закрывается целиком (не прячем — уничтожаем: WebView2-процесс не должен
/// висеть без дела; следующий старт таймера создаст окно заново).
#[tauri::command]
pub async fn set_timer_widget_state(
    app: AppHandle,
    state: Option<TimerWidgetStateIn>,
) -> Result<(), String> {
    let Some(input) = state else {
        // Мгновенное закрытие: плашка живёт ровно пока идёт/стоит таймер.
        // Дебаунс оказался не нужен (мерцание старта было не от этого) и
        // мешал: после стопа плашка обязана исчезать сразу (вердикт 30.11).
        close_window(&app, "нет таймера");
        return Ok(());
    };
    if let Some(reason) = state_invalid_reason(&input) {
        log::warn!("timer-widget: state отклонён reason={reason}");
        return Err("invalid_payload".into());
    }
    let payload = serde_json::to_value(&input).map_err(|_| "invalid_payload")?;
    let need_window = {
        // Параметр команды зовётся `state` (контракт IPC) и затеняет
        // доступ к мьютексу — обращаемся путём модуля.
        let mut st = self::state();
        st.payload = Some(payload);
        st.close_gen += 1;
        !st.window_live
    };
    if need_window {
        create_window(&app);
    } else {
        // Живое окно: полный live-push тем же кадром (данные+тема+док).
        push_state_to_window(&app);
        sync_visibility(&app, "новое состояние таймера");
    }
    Ok(())
}

/// Закрыть окно плашки: сброс состояния, close. Destroyed добивает уборку.
/// Закрываем по факту наличия окна, а не по флагу: застрявший флаг не должен
/// оставлять «вечную» плашку после стопа (вердикт 30.11).
fn close_window(app: &AppHandle, reason: &'static str) {
    {
        let mut st = state();
        st.payload = None;
        st.window_live = false;
        st.shown = false;
        st.ready = false;
        st.placed = None;
    }
    let Some(win) = app.get_webview_window(LABEL) else {
        return;
    };
    log::info!("timer-widget: окно закрывается ({reason})");
    let _ = win.close();
}

/// Окно уничтожено (close после null-state или сбой): состояние зачищаем,
/// но payload портала СОХРАНЯЕМ — если таймер ещё идёт, следующий push
/// состояния создаст окно заново (пережитое падение webview не гасит таймер).
pub(crate) fn on_destroyed(app: &AppHandle) {
    let payload = state().payload.clone();
    *state() = fresh_state();
    // Восстановим сохранённый док: fresh_state откатывает на дефолт, а
    // позиция пользователя переживает пересоздание окна.
    state().dock = load_dock(app);
    state().payload = payload;
    // Уничтожение окна с webview-ребёнком оставляет очередь ввода без фокуса
    // (winit #4345, #709) — возвращаем клавиатуру в портал.
    crate::focus::reclaim(app, "закрытие плашки таймера");
}

/// Фактические размеры от мини-UI (измерение контента, как popup_set_height
/// #406 — rem-утилиты масштабируются --ui-scale, «на глаз» врёт). Валидация
/// на границе IPC; анимация ширины 200 мс присылает серию кадров — каждый
/// применяется атомарно SetWindowPos, дедуп внутри reposition.
#[tauri::command]
pub fn timer_widget_set_size(
    app: AppHandle,
    window: WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !is_widget(window.label()) {
        return Err("invalid_window".into());
    }
    if !width.is_finite() || !height.is_finite() {
        return Err("invalid_payload".into());
    }
    let (pill_w, dock) = {
        let mut st = state();
        st.width = width.clamp(MIN_W, MAX_W);
        st.height = height.clamp(MIN_H, MAX_H);
        st.last_geom_change = Some(std::time::Instant::now());
        (st.width, st.dock)
    };
    apply_region(&app, pill_w, dock);
    Ok(())
}

/// Обрезать окно до видимой площади плашки: SetWindowRgn — и отображение, и
/// попадания мыши ограничены прямоугольником плашки (пустая часть окна не
/// ловит клики по CAD). Якорь — по стороне раскрытия: mirror — плашка у
/// правого края окна, иначе у левого.
fn apply_region(app: &AppHandle, pill_w: f64, dock: Dock) {
    let Some(win) = app.get_webview_window(LABEL) else {
        return;
    };
    let Ok(hwnd) = win.hwnd() else { return };
    let scale = work_area_for(app).map_or(1.0, |(_, s)| s);
    let window_w = (FIXED_W * scale).round() as i32;
    let window_h = {
        let st = state();
        (st.height.clamp(MIN_H, MAX_H) * scale).round() as i32
    };
    let pill = ((pill_w.clamp(MIN_W, MAX_W)) * scale).round() as i32;
    let left = if mirrored(dock) { window_w - pill } else { 0 };
    unsafe {
        let rgn = CreateRectRgn(left, 0, left + pill, window_h);
        if rgn.is_invalid() {
            return;
        }
        SetWindowRgn(HWND(hwnd.0), Some(rgn), true);
        // Регион скопирован системой — исходный объект удаляем (иначе утечка).
        let _ = DeleteObject(rgn.into());
    }
}

/// Перетаскивание за пилюлю: мини-UI зовёт нативный хват только после
/// порога 4 px, поэтому короткий клик остаётся кликом. Примагничивание —
/// по затиханию Moved-шлейфа (`on_moved`).
#[tauri::command]
pub fn timer_widget_start_drag(window: WebviewWindow) {
    if !is_widget(window.label()) {
        return;
    }
    let _ = window.start_dragging();
}

/// Канал единственного debounce-сторожа перетаскивания. На каждый Moved
/// поток не создаётся: сторож поднимается один раз за процесс, каждое новое
/// событие просто перезапускает его таймер тишины.
static SNAP_TX: OnceLock<mpsc::Sender<AppHandle>> = OnceLock::new();

fn snap_sender() -> &'static mpsc::Sender<AppHandle> {
    SNAP_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<AppHandle>();
        std::thread::spawn(move || {
            // Первое Moved ждём блокирующе — сторож не крутит пустой цикл.
            while let Ok(first) = rx.recv() {
                let mut app = first;
                loop {
                    match rx.recv_timeout(Duration::from_millis(SNAP_IDLE_MS)) {
                        // Шлейф продолжается: таймер тишины начинается заново.
                        Ok(next) => app = next,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            snap_now(&app);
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

/// Moved окна плашки: debounce — после затихания шлейфа примагнитить к
/// ближайшему ребру/углу.
pub(crate) fn on_moved(app: &AppHandle) {
    // Программные перестановки (анимация ширины, рельса) сами шлют Moved —
    // им snap не нужен: док уже известен точно (вердикт 30.11, «пружина»).
    if state().last_geom_change.is_some_and(|t| t.elapsed() < Duration::from_millis(400)) {
        return;
    }
    let _ = snap_sender().send(app.clone());
}

/// Примагнитить окно к ближайшему разрешённому ребру/углу по текущему центру;
/// док запоминается локально (переживает перезапуск). Мини-UI получает новый
/// док live-push — зеркало и скругления перестраиваются тем же кадром.
fn snap_now(app: &AppHandle) {
    let Some(win) = app.get_webview_window(LABEL) else {
        return;
    };
    let Ok(position) = win.outer_position() else { return };
    let Ok(size) = win.outer_size() else { return };
    let Some((area, scale)) = work_area_for(app) else {
        return;
    };
    let cx = position.x + size.width as i32 / 2;
    let cy = position.y + size.height as i32 / 2;
    let height = state().height;
    let w = (FIXED_W * scale).round() as i32;
    let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    let dock = snap_to_edge(cx, cy, area, w, h);
    {
        let mut st = state();
        st.dock = dock;
        // Следующая перестановка обязана примениться даже в ту же точку.
        st.placed = None;
    }
    save_dock(app, dock);
    reposition(app);
    push_state_to_window(app);
    log::info!(
        "timer-widget: примагничен к {:?} ratio={:.3}",
        dock.edge,
        dock.ratio
    );
}

/// Настройки плашки приходят частичным патчем: поле может отсутствовать,
/// но если присутствует — только boolean. Rust проверяет типы на границе
/// сам, а не полагается на зеркальную zod-схему портала.
fn update_settings_types_valid(payload: &serde_json::Value) -> bool {
    ["expanded", "showSeconds"]
        .iter()
        .all(|key| payload.get(key).is_none_or(|value| value.is_boolean()))
}


/// Рельсовое перетаскивание (вердикт владельца 30.11): точка курсора в
/// логических экранных px проецируется на периметр — пилюля мгновенно едет
/// за пальцем вдоль ребра, в том числе огибая углы. Вызывается серией из
/// pointermove мини-UI; магнит углов и выбор ребра — тот же snap_to_edge.
#[tauri::command]
pub fn timer_widget_drag_to(
    app: AppHandle,
    window: WebviewWindow,
    x: f64,
    y: f64,
) -> Result<(), String> {
    if !is_widget(window.label()) {
        return Err("invalid_window".into());
    }
    if !x.is_finite() || !y.is_finite() {
        return Err("invalid_payload".into());
    }
    let Some((area, scale)) = work_area_for(&app) else {
        return Ok(());
    };
    let (height, prev) = {
        let st = state();
        (st.height, st.dock_sig)
    };
    let w = (FIXED_W * scale).round() as i32;
    let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    let cx = (x * scale).round() as i32;
    let cy = (y * scale).round() as i32;
    let dock = snap_to_edge(cx, cy, area, w, h);
    let (x, y) = dock_to_xy(dock, area, w, h);
    let touch = frame_touches(x, y, w, h, area);
    let sig = (dock.edge, mirrored(dock), touch);
    let changed = {
        let mut st = state();
        st.dock = dock;
        st.placed = None;
        let changed = sig != prev;
        st.dock_sig = sig;
        st.last_geom_change = Some(std::time::Instant::now());
        changed
    };
    reposition(&app);
    // Зеркало/скругления зависят от ребра и касаний — пушим мини-UI только
    // на смену сигнатуры (кадры вдоль ребра eval не спамят).
    if changed {
        push_state_to_window(&app);
    }
    Ok(())
}

/// Завершение рельсового хвата: док запоминается локально один раз, а не
/// каждый кадр движения.
#[tauri::command]
pub fn timer_widget_drag_end(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if !is_widget(window.label()) {
        return Err("invalid_window".into());
    }
    let dock = state().dock;
    save_dock(&app, dock);
    log::info!(
        "timer-widget: рельсовый хват завершён на {:?} ratio={:.3}",
        dock.edge,
        dock.ratio
    );
    Ok(())
}

/// Действие пользователя из мини-UI (pause/resume/stop/open-task/
/// update-settings): оболочка семантики не знает — валидирует форму и
/// пересылает намерение порталу событием `timer-widget-action` (права и
/// мутации — на веб-стороне). open-task дополнительно поднимает главное
/// окно — карточке задачи нужен видимый портал (как popup_open, #618).
#[tauri::command]
pub fn timer_widget_action(
    app: AppHandle,
    window: WebviewWindow,
    payload: serde_json::Value,
) -> Result<(), String> {
    if !is_widget(window.label()) {
        return Err("invalid_window".into());
    }
    let action = payload
        .get("action")
        .and_then(|a| a.as_str())
        .unwrap_or("");
    if !matches!(
        action,
        "pause" | "resume" | "stop" | "open-task" | "update-settings"
    ) {
        return Err("invalid_payload".into());
    }
    if action == "update-settings" && !update_settings_types_valid(&payload) {
        return Err("invalid_payload".into());
    }
    // entryId обязателен для команд таймера и валиден как uuid (граница
    // контракта, security-аудит #254); update-settings его не несёт.
    if action != "update-settings" {
        let valid = payload
            .get("entryId")
            .and_then(|id| id.as_str())
            .is_some_and(bridge::is_valid_conversation);
        if !valid {
            return Err("invalid_payload".into());
        }
    }
    if action == "open-task" {
        crate::show_main(&app);
    }
    bridge::push_to_portal(&app, "timer-widget-action", &payload);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area() -> WorkArea {
        // Типовой FullHD без панели задач сверху/сбоку: 1920×1040 от (0,0).
        WorkArea {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
            scale: 1.0,
        }
    }

    const W: i32 = 150;
    const H: i32 = 40;

    /** Док раскладывает пилюлю заподлицо по периметру: верх — горизонталь,
     *  бока — вертикаль вдоль рамки; концы рёбер зажимаются (ratio clamp). */
    #[test]
    fn док_ставит_пилюлю_заподлицо() {
        let a = area();
        // Верх по центру: x центрируется в пролёте (1920−150)/2 = 885.
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Top, ratio: 0.5 }, a, W, H),
            (885, 0)
        );
        // Лево: вертикаль по центру (1040−40)/2 = 500.
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Left, ratio: 0.5 }, a, W, H),
            (0, 500)
        );
        // Право: правый край прибит к рамке (1920−150), вертикаль по центру.
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Right, ratio: 0.5 }, a, W, H),
            (1770, 500)
        );
        // Края углов: tl/tr/br/bl — ratio 0/1 на своих рёбрах.
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Top, ratio: 0.0 }, a, W, H),
            (0, 0),
            "угол tl через верхнее ребро"
        );
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Top, ratio: 1.0 }, a, W, H),
            (1770, 0),
            "угол tr через верхнее ребро"
        );
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Left, ratio: 1.0 }, a, W, H),
            (0, 1000),
            "угол bl — конец левого ребра, ровно на панель задач"
        );
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Right, ratio: 1.0 }, a, W, H),
            (1770, 1000),
            "угол br — конец правого ребра"
        );
        // Мусорный ratio зажимается, не уводя пилюлю за периметр.
        assert_eq!(
            dock_to_xy(Dock { edge: Edge::Top, ratio: 2.5 }, a, W, H),
            (1770, 0)
        );
    }

    /** Магнит выбирает ближайшее ребро по центру окна и сохраняет долю
     *  вдоль него; углы достижимы концами рёбер, свободного парения нет. */
    #[test]
    fn магнит_к_ближайшему_ребру() {
        let a = area();
        // У верхней рамки по центру — верхнее ребро, середина.
        let dock = snap_to_edge(960, 20, a, W, H);
        assert_eq!(dock.edge, Edge::Top);
        assert!((dock.ratio - 0.5).abs() < 0.01);
        // У правой рамки — правое ребро. Ratio параметризует позицию окна
        // (не центр): центр 520 ↔ y=500 ↔ ровно середина пролёта 1000.
        let dock = snap_to_edge(1845, 520, a, W, H);
        assert_eq!(dock.edge, Edge::Right);
        assert!((dock.ratio - 0.5).abs() < 0.02);
        // Левый верхний угол: ближайшая точка — конец левого или начало
        // верхнего ребра, в любом случае пилюля встанет в угол.
        let dock = snap_to_edge(30, 30, a, W, H);
        let (x, y) = dock_to_xy(dock, a, W, H);
        assert_eq!((x, y), (0, 0), "угол tl заподлицо");
        // Правый нижний угол — на панель задач.
        let dock = snap_to_edge(1890, 1020, a, W, H);
        let (x, y) = dock_to_xy(dock, a, W, H);
        assert_eq!((x, y), (1770, 1000), "угол br заподлицо");
        // Середина экрана: куда ближе — туда и магнит (здесь — верх: до
        // верхней центр-линии 500−20=480 по y? нет — ближе боковые? считаем:
        // центр (960,520); верх dy=500, лево dx=885, право dx=885 → верх).
        let dock = snap_to_edge(960, 520, a, W, H);
        assert_eq!(dock.edge, Edge::Top);
    }

    /** Касания рамок — скругления концепта: в углу прямые углы у обеих
     *  рамок, на ребре — только у своей; нижние углы лежат на панели задач. */
    #[test]
    fn касания_рамок_для_скруглений() {
        let a = area();
        // Угол tl: верх+лево.
        assert_eq!(frame_touches(0, 0, W, H, a), (true, false, false, true));
        // Угол br: право+низ.
        assert_eq!(
            frame_touches(1770, 1000, W, H, a),
            (false, true, true, false)
        );
        // Середина верхнего ребра — только верх.
        assert_eq!(frame_touches(885, 0, W, H, a), (true, false, false, false));
        // Середина правого ребра — только право.
        assert_eq!(
            frame_touches(1770, 500, W, H, a),
            (false, true, false, false)
        );
    }

    /** Монитор слева от первичного (отрицательные координаты) — норма:
     *  магнит и док считаются в его собственной рамке. */
    #[test]
    fn второй_монитор_с_отрицательными_координатами() {
        let a = WorkArea {
            x: -1920,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let dock = snap_to_edge(-100, 500, a, W, H);
        assert_eq!(dock.edge, Edge::Right);
        let (x, _y) = dock_to_xy(dock, a, W, H);
        assert_eq!(x, -150, "правый край у рамки левого монитора");
    }

    /** Граница контракта состояния: uuid целей, разумные пределы чисел,
     *  закрытые перечисления — мусор отклоняется стабильными кодами. */
    #[test]
    fn контракт_состояния_валидируется() {
        let valid = TimerWidgetStateIn {
            entry_id: "00000000-0000-4000-8000-0000000000c1".into(),
            task: TimerWidgetTaskIn {
                id: "00000000-0000-4000-8000-0000000000c2".into(),
                number: 123,
                title: "Разработать чертёж".into(),
            },
            state: "running".into(),
            elapsed_seconds: 3600,
            updated_at: "2026-11-30T10:00:00Z".into(),
            theme: "dark".into(),
            settings: TimerWidgetSettingsIn {
                expanded: false,
                show_seconds: false,
            },
        };
        assert_eq!(state_invalid_reason(&valid), None);
        let mut bad = TimerWidgetStateIn {
            entry_id: "not-a-uuid".into(),
            ..valid.clone()
        };
        assert_eq!(state_invalid_reason(&bad), Some("entry_id"));
        bad = TimerWidgetStateIn {
            state: "flying".into(),
            ..valid.clone()
        };
        assert_eq!(state_invalid_reason(&bad), Some("state"));
        bad = TimerWidgetStateIn {
            elapsed_seconds: -5,
            ..valid.clone()
        };
        assert_eq!(state_invalid_reason(&bad), Some("elapsed"));
        bad = TimerWidgetStateIn {
            task: TimerWidgetTaskIn {
                title: String::new(),
                ..valid.task.clone()
            },
            ..valid.clone()
        };
        assert_eq!(state_invalid_reason(&bad), Some("task_title"));
        bad = TimerWidgetStateIn {
            theme: "blue".into(),
            ..valid.clone()
        };
        assert_eq!(state_invalid_reason(&bad), Some("theme"));
    }

    /** JSON в eval не должен нести сырые U+2028/U+2029: для JSON это обычные
     *  символы строки, а для JS — разделители строки, ломающие литерал. */
    #[test]
    fn json_eval_экранирует_разделители_строк() {
        let value = serde_json::json!({ "title": "до\u{2028}после\u{2029}конец" });
        let js = json_for_eval(&value);
        assert!(js.contains("\\u2028"));
        assert!(js.contains("\\u2029"));
        assert!(!js.contains('\u{2028}'));
        assert!(!js.contains('\u{2029}'));
    }

    /** update-settings — частичный патч: отсутствие поля норма, но присутствующее
     *  expanded/showSeconds обязано быть boolean, не строкой/числом/null. */
    #[test]
    fn update_settings_проверяет_boolean_типы() {
        assert!(update_settings_types_valid(&serde_json::json!({})));
        assert!(update_settings_types_valid(
            &serde_json::json!({ "expanded": true, "showSeconds": false })
        ));
        assert!(!update_settings_types_valid(
            &serde_json::json!({ "expanded": "true" })
        ));
        assert!(!update_settings_types_valid(
            &serde_json::json!({ "showSeconds": 0 })
        ));
        assert!(!update_settings_types_valid(
            &serde_json::json!({ "expanded": null })
        ));
    }
}
