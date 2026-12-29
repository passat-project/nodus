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
//! Перетаскивание — рельса периметра: мини-UI шлёт точку курсора
//! (`timer_widget_drag_to`), Rust проецирует её на ближайшее разрешённое ребро
//! (`snap_to_edge`) — свободного парения нет; по отпусканию док запоминается
//! (`timer_widget_drag_end`).
//!
//! Фокус (#709): окно неактивируемое (`.focusable(false)` — tao держит
//! `WS_EX_NOACTIVATE`), клики по кнопкам при этом работают, а клавиатуру
//! плашка не крадёт ни при показе, ни при перетаскивании. Webview-ребёнок
//! всё равно способен забрать фокус программно — HWND регистрируется в
//! `popups::focus_targets`, гвард focus.rs возвращает каретку сам.
//!
//! Файл осознанно >500 строк: состояние окна (payload/готовность/геометрия/
//! док), чистые функции геометрии и их inline-тесты держат один мьютекс и
//! общие инварианты — по образцу popups.rs.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, IsWindow, IsWindowVisible,
    SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOCOPYBITS,
    SWP_SHOWWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

use crate::bridge;
use crate::popups::show_without_activation;
use crate::timer_widget_recovery::{
    classify_process_failure, evaluate_window_health, RecoveryDecision, RestartLimiter,
    WebViewFailureAction, WindowHealthSnapshot,
};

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

/// Ширина ОКНА плашки (логические px) — фиксированная, не меньше самой
/// широкой пилюли. Окно не двигается и не ресайзится при раскрытии/сужении:
/// WebView2 рисует кадр позже перестановки окна (Tauri #13270/#15569) —
/// любая смена геометрии окна в анимации даёт мерцание у правого ребра и
/// сверху. Анимируется только пилюля внутри, остальное окно прозрачно и
/// пропускает клики насквозь (`start_hit_poller`). Оконный регион
/// (SetWindowRgn) НЕ годится: он ломает прозрачность окна tao и проявляет
/// классический заголовок — белая полоса с текстом (Tauri #16341, 30.11).
pub(crate) const WIN_W: f64 = MAX_W;

/// Период опроса курсора для сквозных кликов: пилюля «оживает» под
/// курсором за кадр, вне её окно прозрачно для мыши.
const HIT_POLL_MS: u64 = 16;

/// Задержка первого контрольного восстановления после пробуждения/смены экранов (#2014):
/// даёт DWM и оболочке Windows время пересобрать рабочий стол и Z-стек.
const RECOVERY_SETTLE_MS: u64 = 600;

/// Дополнительная задержка второго контрольного восстановления для медленно
/// просыпающихся DisplayPort-мониторов (#2014; суммарно 2000 мс от события).
const RECOVERY_LATE_SETTLE_MS: u64 = 1400;

/// Максимум автоматических пересозданий окна плашки при сбоях WebView2 за окно.
const MAX_AUTO_RESTARTS: usize = 3;
/// Скользящее окно ограничителя автопересозданий плашки.
const AUTO_RESTART_WINDOW: Duration = Duration::from_secs(60);

/// Магнит углов (концепт #1049): смещение вдоль ребра ближе этого порога
/// к концу защёлкивается ровно в угол — «примагнитка в любой угол».
const CORNER_MAGNET_PX: i32 = 48;

/// Готовность мини-UI (#305): показ только после применения темы и первого
/// кадра; не прогрелся за таймаут — показываем как есть (таймер важнее кадра).
const READY_FALLBACK_MS: u64 = 1200;

/// Страховка от залипания флага `destroying` (#2014): если `win.close()` или
/// `win.destroy()` был отправлен уже мёртвому HWND и `WindowEvent::Destroyed`
/// не пришёл, через этот таймаут флаг снимается для текущего поколения `generation`.
const DESTROY_FALLBACK_MS: u64 = 1200;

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
    consider(
        Edge::Top,
        clamp(cx, x_lo, x_hi),
        y_lo,
        area.w - w,
        cx - x_lo,
    );
    // Лево/право: x = x_lo / x_hi (правое — линия центра у правой рамки).
    consider(
        Edge::Left,
        x_lo,
        clamp(cy, y_lo, y_hi),
        area.h - h,
        cy - y_lo,
    );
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
pub(crate) fn frame_touches(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    area: WorkArea,
) -> (bool, bool, bool, bool) {
    (
        y <= area.y,              // top
        x + w >= area.x + area.w, // right
        y + h >= area.y + area.h, // bottom (углы bl/br — на панели задач)
        x <= area.x,              // left
    )
}

/// Якорь пилюли: true — прибит правый конец, раскрытие идёт влево. Правое
/// ребро — всегда влево, левое — вправо. Верх — ВСЕГДА влево (вердикт
/// 30.11: стрелка под курсором не уезжает, раскрыть-сузить можно не целясь);
/// исключение — у левого угла, где слева нет места под широкую пилюлю.
/// Считается только при постановке дока (хват/загрузка) и хранится в
/// состоянии — пересчёт ratio при раскрытии якорь не перебрасывает.
pub(crate) fn anchor_right_for(dock: Dock, area: WorkArea, chip_w: i32, h: i32) -> bool {
    match dock.edge {
        Edge::Right => true,
        Edge::Left => false,
        Edge::Top => {
            let (x, _) = dock_to_xy(dock, area, chip_w, h);
            x + chip_w - (MAX_W * area.scale).round() as i32 >= area.x
        }
    }
}

/// Левый край окна по геометрии пилюли: окно фиксированной ширины, пилюля
/// прижата к его якорному концу — при смене ширины пилюли окно стоит на месте.
pub(crate) fn window_x_for(chip_x: i32, chip_w: i32, win_w: i32, anchor_right: bool) -> i32 {
    if anchor_right {
        chip_x + chip_w - win_w
    } else {
        chip_x
    }
}

/// Состояние плашки. Мьютекс-статика: команды и события
/// приходят с разных потоков, лок не держится через вызовы окон.
struct WidgetState {
    /// Последний payload портала (валидированный JSON контракта) — источник
    /// pull-модели и live-push. None — таймера нет, окна быть не должно.
    payload: Option<serde_json::Value>,
    window_live: bool,
    /// Создание окна в полёте (async-билд): повторный state-push не плодит
    /// дубли (гонка как у плашки «Скрыть все», #408).
    creating: bool,
    /// Окно плашки прямо сейчас уничтожается для пересоздания (#2014):
    /// блокирует параллельный `create_window` до прихода `on_destroyed`.
    destroying: bool,
    /// `popup_ready` пришёл (или fallback): показывать можно.
    ready: bool,
    /// Окно сейчас видимо.
    shown: bool,
    /// Размеры пилюли от мини-UI (логические px): ширина — площадь региона
    /// (во время сужения — ещё прежняя, до конца анимации).
    width: f64,
    height: f64,
    /// HWND — гварду клавиатурного фокуса (#709).
    hwnd: isize,
    /// Текущий док (последний применённый/восстановленный).
    dock: Dock,
    /// Якорь пилюли в окне (см. `anchor_right_for`).
    anchor_right: bool,
    /// Последняя применённая геометрия окна (физические px) — используется `start_hit_poller`.
    placed: Option<(i32, i32, i32, i32)>,
    /// Пилюля внутри окна (левый край, ширина, высота; физ. px) — зона
    /// попаданий мыши для `start_hit_poller`.
    hit: Option<(i32, i32, i32)>,
    /// Сигнатура последнего push геометрии в мини-UI: ребро + направление
    /// стрелки + касания рамок — скругления не отстают от drag (30.11).
    dock_sig: (Edge, bool, (bool, bool, bool, bool)),
    /// Поколение экземпляра окна плашки: привязывает `READY_FALLBACK_MS` к текущему окну (W15-16).
    generation: u64,
}

const fn fresh_state() -> WidgetState {
    WidgetState {
        payload: None,
        window_live: false,
        creating: false,
        destroying: false,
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
        anchor_right: false,
        placed: None,
        hit: None,
        dock_sig: (Edge::Top, false, (true, false, false, false)),
        generation: 0,
    }
}

static WIDGET: Mutex<WidgetState> = Mutex::new(fresh_state());

/// Эпоха запланированных прогонов автовосстановления (#2014): схлопывает залп
/// событий Windows при пробуждении (`power_resume` + `display_on` + `display_change`).
static RECOVERY_EPOCH: AtomicU64 = AtomicU64::new(0);

/// Ограничитель автопересоздания плашки при повторяющихся сбоях WebView2 (#2014).
static RESTART_LIMITER: OnceLock<Mutex<RestartLimiter>> = OnceLock::new();

fn restart_limiter() -> std::sync::MutexGuard<'static, RestartLimiter> {
    RESTART_LIMITER
        .get_or_init(|| Mutex::new(RestartLimiter::new(MAX_AUTO_RESTARTS, AUTO_RESTART_WINDOW)))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn state() -> std::sync::MutexGuard<'static, WidgetState> {
    WIDGET
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Метка — окно плашки таймера (маршрутизация команд в popups.rs/lib.rs).
pub(crate) fn is_widget(label: &str) -> bool {
    label == LABEL
}

/// Активна ли сейчас плашка таймера (для тикера `reanchor.rs`, W15-17).
pub(crate) fn is_live() -> bool {
    let st = state();
    st.window_live || st.payload.is_some()
}

/// Закрыть плашку при выходе из учётной записи или смене сервера (W15-10).
pub(crate) fn close_for_session_reset(app: &AppHandle) {
    close_window(app, "session_reset");
}

/// Закрыть плашку при штатной перезагрузке портала из меню трея (#2014):
/// после `location.reload()` портал пришлёт актуальный таймер и поднимет чистое окно.
pub(crate) fn close_for_reload(app: &AppHandle) {
    close_window(app, "portal_reload");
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
fn payload_for_ui(
    payload: &serde_json::Value,
    dock: Dock,
    anchor_right: bool,
    area: Option<(WorkArea, i32, i32)>,
) -> serde_json::Value {
    let mut value = payload.clone();
    value["theme"] = serde_json::json!(bridge::ui_theme());
    value["dock"] = serde_json::json!({
        "edge": dock.edge,
        "mirror": anchor_right,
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
    let (dock, anchor_right) = (st.dock, st.anchor_right);
    let (width, height) = (st.width, st.height);
    drop(st);
    let area = work_area_for(app).map(|(area, scale)| {
        let w = (width.clamp(MIN_W, MAX_W) * scale).round() as i32;
        let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
        (area, w, h)
    });
    Some(payload_for_ui(&payload, dock, anchor_right, area))
}

// ---------------------------------------------------------------------------
// Монитор и рабочая область. Истина — монитор окна (куда перетащили), резерв —
// курсор → главное окно → первичный (как anchor.rs #588).
// ---------------------------------------------------------------------------

fn monitor_to_work_area(monitor: &tauri::Monitor) -> (WorkArea, f64) {
    let wa = monitor.work_area();
    let scale = monitor.scale_factor();
    (
        WorkArea {
            x: wa.position.x,
            y: wa.position.y,
            w: wa.size.width as i32,
            h: wa.size.height as i32,
            scale,
        },
        scale,
    )
}

/// Физические координаты курсора Win32 `GetCursorPos` + рабочая область монитора
/// под курсором (W15-17): не зависит от DIP-пространства Chromium при смешанном DPI
/// и позволяет свободно переносить плашку между мониторами.
fn work_area_at_cursor(app: &AppHandle) -> Option<(WorkArea, f64, i32, i32)> {
    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_err() {
        return None;
    }
    let monitor = app
        .monitor_from_point(f64::from(pt.x), f64::from(pt.y))
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let (area, scale) = monitor_to_work_area(&monitor);
    Some((area, scale, pt.x, pt.y))
}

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
    Some(monitor_to_work_area(&monitor))
}

/// Снимает реальное состояние Win32-окна по `HWND` (не из кэша Rust, #2014).
fn inspect_hwnd_health(hwnd: HWND) -> WindowHealthSnapshot {
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return WindowHealthSnapshot {
                window_exists: false,
                is_visible: false,
                is_topmost: false,
                actual_rect: None,
            };
        }
        let is_visible = IsWindowVisible(hwnd).as_bool();
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let is_topmost = (ex_style & (WS_EX_TOPMOST.0 as isize)) != 0;
        let mut rect = RECT::default();
        let actual_rect = GetWindowRect(hwnd, &mut rect).ok().map(|()| {
            (
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
            )
        });
        WindowHealthSnapshot {
            window_exists: true,
            is_visible,
            is_topmost,
            actual_rect,
        }
    }
}

/// Снимает реальное состояние окна плашки напрямую из Win32 (не из кэша Rust, #2014).
fn inspect_window_health(win: Option<&WebviewWindow>) -> WindowHealthSnapshot {
    let Some(win) = win else {
        return WindowHealthSnapshot {
            window_exists: false,
            is_visible: false,
            is_topmost: false,
            actual_rect: None,
        };
    };
    let Ok(raw) = win.hwnd() else {
        return WindowHealthSnapshot {
            window_exists: false,
            is_visible: false,
            is_topmost: false,
            actual_rect: None,
        };
    };
    inspect_hwnd_health(HWND(raw.0))
}

/// Применяет позицию, размер и `HWND_TOPMOST` к `HWND` одним `SetWindowPos`
/// строго с `SWP_NOACTIVATE` (без перехвата фокуса, #709, #2014).
fn apply_window_pos_hwnd(
    hwnd: HWND,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ensure_visible: bool,
) {
    let mut flags = SWP_NOACTIVATE | SWP_NOCOPYBITS;
    if ensure_visible {
        flags |= SWP_SHOWWINDOW;
    }
    unsafe {
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, width, height, flags);
    }
}

/// Атомарная перестановка окна с удержанием `HWND_TOPMOST`: позиция + размер +
/// верхний слой одним `SetWindowPos`, строго с `SWP_NOACTIVATE` (фокус не крадёт,
/// #709) и без `SWP_ASYNCWINDOWPOS` (исключает «пружинение» правого края).
/// При `ensure_visible = true` добавляет `SWP_SHOWWINDOW` — возвращает прозрачное
/// layered topmost-окно в композицию DWM после сна, блокировки или смены экранов (#2014).
fn set_window_pos(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    ensure_visible: bool,
) {
    let Ok(hwnd) = win.hwnd() else { return };
    apply_window_pos_hwnd(HWND(hwnd.0), x, y, width, height, ensure_visible);
}

/// Геометрия окна и пилюли в нём (физические px) для текущего дока: окно
/// фиксированной ширины `WIN_W`, пилюля прижата к якорному концу. Якорный
/// конец держит сама геометрия ребра/дока — раскрытие не двигает окно.
/// Окно (x, y, w, h) и пилюля в нём (левый край, ширина, высота) — физ. px.
type Geometry = ((i32, i32, i32, i32), (i32, i32, i32));

fn window_geometry(st: &WidgetState, area: WorkArea, scale: f64) -> Geometry {
    let chip_w = (st.width.clamp(MIN_W, MAX_W) * scale).round() as i32;
    let h = (st.height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    let win_w = (WIN_W * scale).round() as i32;
    let (chip_x, y) = dock_to_xy(st.dock, area, chip_w, h);
    let x = window_x_for(chip_x, chip_w, win_w, st.anchor_right);
    let chip_left = if st.anchor_right { win_w - chip_w } else { 0 };
    ((x, y, win_w, h), (chip_left, chip_w, h))
}

/// Якорь для текущих размеров пилюли и дока состояния.
fn anchor_of(st: &WidgetState, area: WorkArea, scale: f64) -> bool {
    let chip_w = (st.width.clamp(MIN_W, MAX_W) * scale).round() as i32;
    let h = (st.height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    anchor_right_for(st.dock, area, chip_w, h)
}

/// Переставить окно по доку и обновить зону попаданий пилюли. Сверка идёт с
/// реальным `GetWindowRect` окна в Windows, а не только с кэшем `st.placed` (#2014).
pub(crate) fn reposition(app: &AppHandle) {
    let Some((area, scale)) = work_area_for(app) else {
        return;
    };
    let win = app.get_webview_window(LABEL);
    let snapshot = inspect_window_health(win.as_ref());
    let (place, anchor_changed, shown) = {
        let mut st = state();
        if !st.window_live {
            return;
        }
        let next_anchor = anchor_of(&st, area, scale);
        let anchor_changed = st.anchor_right != next_anchor;
        st.anchor_right = next_anchor;
        let (place, hit) = window_geometry(&st, area, scale);
        st.hit = Some(hit);
        let needs_move = snapshot.actual_rect != Some(place) || !snapshot.is_topmost;
        st.placed = Some(place);
        if !needs_move && !anchor_changed {
            return;
        }
        (place, anchor_changed, st.shown && st.ready)
    };
    if let Some(win) = win {
        set_window_pos(&win, place.0, place.1, place.2, place.3, shown);
    }
    if anchor_changed {
        push_state_to_window(app);
    }
}

/// Планирует дедуплицированное автовосстановление плашки таймера (#2014):
/// - сразу (если экран не заблокирован);
/// - контрольно через `RECOVERY_SETTLE_MS` (600 мс), когда DWM и оболочка Windows
///   завершили пересборку рабочего стола после сна/блокировки;
/// - повторно через `RECOVERY_LATE_SETTLE_MS` (суммарно 2 с) для медленно
///   просыпающихся DisplayPort-мониторов.
pub(crate) fn schedule_recovery(app: &AppHandle, reason: &'static str) {
    if !is_live() {
        return;
    }
    let epoch = RECOVERY_EPOCH
        .fetch_add(1, Ordering::AcqRel)
        .wrapping_add(1);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !crate::system_presence::is_locked() {
            recover_on_main_thread(&app, reason, true, true);
        }
        tokio::time::sleep(Duration::from_millis(RECOVERY_SETTLE_MS)).await;
        if RECOVERY_EPOCH.load(Ordering::Acquire) != epoch || !is_live() {
            return;
        }
        if !crate::system_presence::is_locked() {
            recover_on_main_thread(&app, reason, true, false);
        }
        tokio::time::sleep(Duration::from_millis(RECOVERY_LATE_SETTLE_MS)).await;
        if RECOVERY_EPOCH.load(Ordering::Acquire) != epoch || !is_live() {
            return;
        }
        if !crate::system_presence::is_locked() {
            recover_on_main_thread(&app, reason, true, false);
        }
    });
}

/// Тихая профилактическая проверка плашки раз в 30 с (из `reanchor.rs`, #2014):
/// идемпотентно переутверждает композицию DWM/`HWND_TOPMOST` без кражи фокуса;
/// в лог пишет только при обнаружении фактического отклонения (сдвиг, скрытие,
/// потеря topmost или исчезновение HWND).
pub(crate) fn keepalive_check(app: &AppHandle) {
    if !is_live() {
        return;
    }
    recover_on_main_thread(app, "keepalive", true, false);
}

/// Выполняет диагностику реального окна плашки и восстановление строго на главном
/// потоке (`run_on_main_thread`): безопасный доступ к Win32-окнам и без AB-BA дедлоков.
fn recover_on_main_thread(
    app: &AppHandle,
    reason: &'static str,
    force_reassert: bool,
    log_always: bool,
) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        recover_now(&app_clone, reason, force_reassert, log_always);
    });
}

/// Синхронное тело восстановления (вызывается на главном потоке): проверяет реальное
/// Win32-окно, возвращает его в живой монитор и верхний слой DWM либо пересоздаёт.
fn recover_now(app: &AppHandle, reason: &'static str, force_reassert: bool, log_always: bool) {
    let (has_payload, window_live, creating, destroying, ready, shown) = {
        let st = state();
        (
            st.payload.is_some(),
            st.window_live,
            st.creating,
            st.destroying,
            st.ready,
            st.shown,
        )
    };
    if !has_payload || creating || destroying {
        return;
    }
    if !window_live {
        if restart_limiter().allow(Instant::now()) {
            log::info!("timer-widget: активный таймер без живого окна ({reason}) — создаём заново");
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                create_window(&app);
            });
        } else {
            log::warn!("timer-widget: достигнут лимит автопересоздания окна ({reason})");
        }
        return;
    }
    // Пока окно не прогрелось (`popup_ready`), не форсируем показ до первого кадра (#305).
    if !ready || !shown {
        return;
    }
    let Some((area, scale)) = work_area_for(app) else {
        return;
    };
    let win = app.get_webview_window(LABEL);
    let snapshot = inspect_window_health(win.as_ref());
    let (target_place, anchor_changed) = {
        let mut st = state();
        if !st.window_live || st.payload.is_none() {
            return;
        }
        let next_anchor = anchor_of(&st, area, scale);
        let anchor_changed = st.anchor_right != next_anchor;
        st.anchor_right = next_anchor;
        let (place, hit) = window_geometry(&st, area, scale);
        st.hit = Some(hit);
        st.placed = Some(place);
        (place, anchor_changed)
    };

    match evaluate_window_health(snapshot, target_place, force_reassert) {
        RecoveryDecision::Healthy => {
            if anchor_changed {
                push_state_to_window(app);
            }
        }
        RecoveryDecision::Recreate => {
            log::warn!("timer-widget: окно исчезло в ОС ({reason}) — пересоздаём");
            recreate_window(app, reason);
        }
        RecoveryDecision::Reassert { drift } => {
            if drift.any() || log_always {
                log::info!(
                    "timer-widget: восстановление ({reason}) hidden={} lost_topmost={} moved={} target={:?}",
                    drift.hidden,
                    drift.lost_topmost,
                    drift.moved_or_resized,
                    target_place
                );
            }
            if let Some(win) = win {
                if drift.hidden {
                    show_without_activation(&win, LABEL);
                }
                set_window_pos(
                    &win,
                    target_place.0,
                    target_place.1,
                    target_place.2,
                    target_place.3,
                    true,
                );
            }
            if anchor_changed {
                push_state_to_window(app);
            }
        }
    }
}

/// Обрабатывает сбой дочернего процесса WebView2 в окне плашки таймера (#2014):
/// - при падении browser/renderer — пересоздаёт окно (с защитой `RestartLimiter`);
/// - при падении GPU-процесса — планирует переутверждение DWM-композиции.
pub(crate) fn on_webview_process_failed(app: &AppHandle, kind: COREWEBVIEW2_PROCESS_FAILED_KIND) {
    if !is_live() {
        return;
    }
    match classify_process_failure(kind) {
        WebViewFailureAction::Ignore => {}
        WebViewFailureAction::Reassert => {
            schedule_recovery(app, "webview2_gpu_exited");
        }
        WebViewFailureAction::Recreate => {
            log::warn!("timer-widget: критический сбой WebView2 — пересоздаём окно плашки");
            recreate_window(app, "webview2_process_failed");
        }
    }
}

/// Чистое решение fallback-таймера для поколения `gen` (#2014): если флаг
/// `destroying` всё ещё поднят для того же поколения `gen`, снимает его и
/// возвращает `Some(should_create)` (`true`, если активен `payload` и окно
/// нужно пересоздать); для устаревшего поколения возвращает `None`.
fn release_stale_destroying(st: &mut WidgetState, gen: u64) -> Option<bool> {
    if !st.destroying || st.generation != gen {
        return None;
    }
    st.destroying = false;
    Some(st.payload.is_some() && !st.window_live && !st.creating)
}

/// Страховочный таймер снятия `destroying` для поколения `gen` (#2014):
/// в `tauri-runtime-wry` `win.close()`/`win.destroy()` лишь ставят сообщение
/// в event loop и возвращают `Ok(())` даже для мёртвого HWND (`PostMessageW`
/// тихо игнорируется ОС, `WindowEvent::Destroyed` не приходит). Если событие
/// не пришло за `DESTROY_FALLBACK_MS`, сбрасываем `destroying` и при наличии
/// активного `payload` запускаем `create_window`.
fn spawn_destroy_fallback(app: &AppHandle, gen: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DESTROY_FALLBACK_MS)).await;
        let Some(should_create) = release_stale_destroying(&mut state(), gen) else {
            return;
        };
        log::warn!(
            "timer-widget: WindowEvent::Destroyed не пришёл за {DESTROY_FALLBACK_MS} мс — снимаем флаг destroying"
        );
        if should_create {
            create_window(&app);
        }
    });
}

/// Уничтожает сломанное окно плашки (сохраняя активный `payload` и `dock`) и
/// пересоздаёт его асинхронно после освобождения метки `popup-timer` (#2014).
fn recreate_window(app: &AppHandle, reason: &'static str) {
    let has_window = app.get_webview_window(LABEL);
    enum RecreateAction {
        Skip,
        RateLimited,
        DestroyThenRecreate(u64),
        CreateDirectly,
    }
    let action = {
        let mut st = state();
        if st.payload.is_none() || st.creating || st.destroying {
            RecreateAction::Skip
        } else if !restart_limiter().allow(Instant::now()) {
            RecreateAction::RateLimited
        } else {
            st.window_live = false;
            st.shown = false;
            st.ready = false;
            st.placed = None;
            st.hit = None;
            st.hwnd = 0;
            st.generation = st.generation.wrapping_add(1);
            if has_window.is_some() {
                st.destroying = true;
                RecreateAction::DestroyThenRecreate(st.generation)
            } else {
                RecreateAction::CreateDirectly
            }
        }
    };
    match action {
        RecreateAction::Skip => {}
        RecreateAction::RateLimited => {
            log::warn!("timer-widget: пересоздание пропущено — исчерпан лимит ({reason})");
        }
        RecreateAction::DestroyThenRecreate(gen) => {
            if let Some(win) = has_window {
                log::info!("timer-widget: уничтожаем окно для пересоздания ({reason})");
                if let Err(e) = win.destroy() {
                    log::warn!("timer-widget: destroy вернул ошибку ({e}), создаём окно напрямую");
                    let should_create = {
                        let mut st = state();
                        if st.generation == gen {
                            st.destroying = false;
                            st.payload.is_some() && !st.window_live && !st.creating
                        } else {
                            false
                        }
                    };
                    if should_create {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            create_window(&app);
                        });
                    }
                } else {
                    // Страховка на случай мёртвого HWND, для которого `Destroyed` не придёт.
                    spawn_destroy_fallback(app, gen);
                }
            }
        }
        RecreateAction::CreateDirectly => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                create_window(&app);
            });
        }
    }
}

/// Сквозные клики прозрачной части окна (модель оверлеев: Electron
/// `setIgnoreMouseEvents` + опрос курсора). Окно создаётся с
/// `set_ignore_cursor_events(true)` — tao ставит WS_EX_LAYERED|TRANSPARENT
/// один раз; дальше переключаем ТОЛЬКО WS_EX_TRANSPARENT: курсор над
/// пилюлей — окно принимает мышь, вне — пропускает клики в CAD/другие
/// программы. LAYERED не трогаем: его частое переключение ломает
/// прозрачность (Tauri #15947). Зажатая кнопка держит текущий режим —
/// рельсовый хват с pointer capture не обрывается. Поток живёт, пока
/// живо это окно.
fn start_hit_poller(hwnd_raw: isize) {
    std::thread::spawn(move || {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let mut interactive = false;
        loop {
            std::thread::sleep(Duration::from_millis(HIT_POLL_MS));
            let rect = {
                let st = state();
                if !st.window_live || st.hwnd != hwnd_raw {
                    return;
                }
                match (st.placed, st.hit) {
                    (Some((x, y, _, _)), Some((left, w, h))) => Some((x + left, y, w, h)),
                    _ => None,
                }
            };
            let Some((rx, ry, rw, rh)) = rect else {
                continue;
            };
            let mut pt = POINT::default();
            if unsafe { GetCursorPos(&mut pt) }.is_err() {
                continue;
            }
            let inside = pt.x >= rx && pt.x < rx + rw && pt.y >= ry && pt.y < ry + rh;
            let held = unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) } < 0;
            let want = if held { interactive } else { inside };
            interactive = want;
            let flag = WS_EX_TRANSPARENT.0 as isize;
            unsafe {
                let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let next = if want { ex & !flag } else { ex | flag };
                if next != ex {
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
                }
            }
        }
    });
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
        if st.window_live || st.creating || st.destroying {
            return;
        }
        st.creating = true;
    }
    // Док — из локального файла позиции: файл пишется на каждый магнит,
    // поэтому он всегда не старше памяти; переживает перезапуск оболочки.
    let area = work_area_for(app);
    {
        let mut st = state();
        st.dock = load_dock(app);
        if let Some((a, scale)) = area {
            st.anchor_right = anchor_of(&st, a, scale);
        }
    }
    // Позиция билдера — док в логических px: системный каскад в левом верхнем
    // углу не показывается даже при неудачной раскладке (#588).
    let position = area.map(|(area, scale)| {
        let ((x, y, _, _), _) = window_geometry(&state(), area, scale);
        (f64::from(x) / scale, f64::from(y) / scale)
    });
    let height = state().height.clamp(MIN_H, MAX_H);
    // Запоминаем эпоху сторожей И активное окно до создания WebView2 (#1516, #1698):
    // при клике по попапу за время сборки плашки устаревший сторож не стартует.
    let guard_epoch = crate::focus::current_guard_epoch();
    let pre_theft = {
        let fg = unsafe { GetForegroundWindow().0 as isize };
        (fg != 0).then_some(fg)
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
        .inner_size(WIN_W, height)
        .visible(false)
        .transparent(true)
        .shadow(false)
        .additional_browser_args(crate::WEBVIEW2_BROWSER_ARGS);
    if let Some((x, y)) = position {
        builder = builder.position(x, y);
    }
    match builder.build() {
        Ok(win) => {
            // Получаем HWND ДО захвата мьютекса WIDGET: `win.hwnd()` с фонового потока
            // синхронно обращается к главному event loop, избегаем AB-BA deadlock (W15-16).
            let raw_hwnd = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
            let (hwnd_raw, gen) = {
                let mut st = state();
                st.creating = false;
                // Защита от гонки (W15-16): если за время асинхронного build() таймер уже
                // остановили (`payload == None`), закрываем окно немедленно без запуска поллера.
                if st.payload.is_none() {
                    st.window_live = false;
                    st.hwnd = 0;
                    drop(st);
                    log::info!("timer-widget: таймер остановлен за время сборки окна — закрываем");
                    let _ = win.close();
                    return;
                }
                st.window_live = true;
                st.ready = false;
                st.generation = st.generation.wrapping_add(1);
                if raw_hwnd != 0 {
                    st.hwnd = raw_hwnd;
                }
                (st.hwnd, st.generation)
            };
            // Прозрачная часть окна пропускает клики; пилюлю «оживляет» опрос.
            let _ = win.set_ignore_cursor_events(true);
            // Windows 11 сама скругляет углы окна — внешние углы пилюли у
            // рамки монитора обязаны быть прямыми (скругления рисует CSS по
            // касаниям). Пока стоял регион, DWM не скруглял; без него — явно.
            if let Ok(handle) = win.hwnd() {
                let pref = DWMWCP_DONOTROUND;
                let _ = unsafe {
                    DwmSetWindowAttribute(
                        HWND(handle.0),
                        DWMWA_WINDOW_CORNER_PREFERENCE,
                        std::ptr::from_ref(&pref).cast(),
                        std::mem::size_of_val(&pref) as u32,
                    )
                };
            }
            if hwnd_raw != 0 {
                start_hit_poller(hwnd_raw);
            }
            // Подписываем окно плашки на падения дочерних процессов WebView2 (#2014).
            crate::diagnostics_win::install_timer_widget(app, &win);
            crate::reanchor::ensure_ticker(app);
            crate::bridge::apply_ui_theme(&win);
            log::info!("timer-widget: окно создано (показ после popup_ready)");
            crate::focus::reclaim_with_pre_theft_for_epoch(
                app,
                "создание плашки таймера",
                pre_theft,
                Some(guard_epoch),
            );
            crate::focus::arm_guard(app, "сторож после создания плашки", pre_theft, guard_epoch);
            reposition(app);
            // Страховка ready-gate (#305, W15-16, W15-18): привязана к поколению `gen`
            // и использует `tokio::time::sleep` без спавна лишнего OS-потока.
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(READY_FALLBACK_MS)).await;
                let still_same = {
                    let st = state();
                    st.window_live && st.generation == gen
                };
                if still_same {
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
    let (need_window, reset_limiter) = {
        // Параметр команды зовётся `state` (контракт IPC) и затеняет
        // доступ к мьютексу — обращаемся путём модуля.
        let mut st = self::state();
        let prev_entry = st
            .payload
            .as_ref()
            .and_then(|v| v.get("entryId"))
            .and_then(|v| v.as_str());
        let is_new_entry = prev_entry != Some(input.entry_id.as_str());
        st.payload = Some(payload);
        (!st.window_live && !st.destroying, is_new_entry)
    };
    if reset_limiter {
        restart_limiter().reset();
    }
    if need_window {
        create_window(&app);
    } else if self::state().window_live {
        // Живое окно: полный live-push тем же кадром (данные+тема+док).
        push_state_to_window(&app);
        sync_visibility(&app, "новое состояние таймера");
    }
    Ok(())
}

/// Закрыть окно плашки: сброс состояния, close. Destroyed добивает уборку.
/// Закрываем по факту наличия окна, а не по флагу: застрявший флаг не должен
/// оставлять «вечную» плашку после стопа (вердикт 30.11). Повторный вызов при
/// уже запущенном `destroying` не шлёт дубль `close()`, а страхующий таймер
/// `spawn_destroy_fallback` гарантирует, что `destroying` не залипнет (#2014).
fn close_window(app: &AppHandle, reason: &'static str) {
    let has_window = app.get_webview_window(LABEL);
    let destroy_gen = {
        let mut st = state();
        st.payload = None;
        st.window_live = false;
        st.shown = false;
        st.ready = false;
        st.placed = None;
        st.hit = None;
        st.hwnd = 0;
        if st.destroying || has_window.is_none() {
            None
        } else {
            st.generation = st.generation.wrapping_add(1);
            st.destroying = true;
            Some(st.generation)
        }
    };
    let Some(gen) = destroy_gen else {
        return;
    };
    let Some(win) = has_window else {
        return;
    };
    log::info!("timer-widget: окно закрывается ({reason})");
    if win.close().is_err() {
        let mut st = state();
        if st.generation == gen {
            st.destroying = false;
        }
    } else {
        spawn_destroy_fallback(app, gen);
    }
}

/// Окно уничтожено (close после null-state или сбой): атомарная очистка под ОДНИМ
/// локом `WIDGET` (W15-16). Если `payload` уже успел прийти снова (быстрый «стоп → старт»),
/// пересоздаём окно асинхронно, чтобы плашка не пропала из-за `WebviewLabelAlreadyExists`.
pub(crate) fn on_destroyed(app: &AppHandle) {
    let saved_dock = load_dock(app);
    let should_recreate = {
        let mut st = state();
        let payload = st.payload.clone();
        let creating = st.creating;
        let next_gen = st.generation.wrapping_add(1);
        *st = fresh_state();
        st.dock = saved_dock;
        st.payload = payload;
        st.creating = creating;
        st.generation = next_gen;
        st.payload.is_some() && !creating
    };
    // Уничтожение окна с webview-ребёнком оставляет очередь ввода без фокуса
    // (winit #4345, #709) — возвращаем клавиатуру в портал.
    crate::focus::reclaim(app, "закрытие плашки таймера");
    if should_recreate {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            create_window(&app);
        });
    }
}

/// Ширина пилюли от мини-UI (измерение контента, как popup_set_height #406).
/// Валидация на границе IPC. Вызов на переход один-два: раскрытие — сразу
/// финальная ширина (регион шире пилюли, лишнее прозрачно), сужение — после
/// конца CSS-анимации. Окно не двигается: меняется только регион.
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
    let area = work_area_for(&app);
    {
        let mut st = state();
        // Якорное расширение (30.11): рост ширины идёт в сторону стрелки —
        // mirror: правый край прибит (рост влево), иначе левый (рост вправо).
        let new_w = width.clamp(MIN_W, MAX_W);
        if st.dock.edge == Edge::Top {
            if let Some((area, scale)) = area {
                let old_w = (st.width.clamp(MIN_W, MAX_W) * scale).round() as i32;
                let phys_w = (new_w * scale).round() as i32;
                let (ox, _) = dock_to_xy(st.dock, area, old_w, 1);
                let span = (area.w - phys_w).max(1);
                let anchor_x = if st.anchor_right {
                    ox + old_w - phys_w
                } else {
                    ox
                };
                st.dock.ratio = (f64::from(anchor_x - area.x) / f64::from(span)).clamp(0.0, 1.0);
            }
        }
        st.width = new_w;
        st.height = height.clamp(MIN_H, MAX_H);
    }
    reposition(&app);
    Ok(())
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
    let (area, scale, cx, cy) = match work_area_at_cursor(&app) {
        Some(cursor) => cursor,
        None => {
            let Some((area, scale)) = work_area_for(&app) else {
                return Ok(());
            };
            (
                area,
                scale,
                (x * scale).round() as i32,
                (y * scale).round() as i32,
            )
        }
    };
    let (width, height, prev) = {
        let st = state();
        (st.width, st.height, st.dock_sig)
    };
    let w = (width.clamp(MIN_W, MAX_W) * scale).round() as i32;
    let h = (height.clamp(MIN_H, MAX_H) * scale).round() as i32;
    let dock = snap_to_edge(cx, cy, area, w, h);
    let (x, y) = dock_to_xy(dock, area, w, h);
    let touch = frame_touches(x, y, w, h, area);
    let anchor_right = anchor_right_for(dock, area, w, h);
    let sig = (dock.edge, anchor_right, touch);
    let (place, changed) = {
        let mut st = state();
        st.dock = dock;
        st.anchor_right = anchor_right;
        let (place, hit) = window_geometry(&st, area, scale);
        st.placed = Some(place);
        st.hit = Some(hit);
        let changed = sig != prev;
        st.dock_sig = sig;
        (place, changed)
    };
    set_window_pos(&window, place.0, place.1, place.2, place.3, false);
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
    let action = payload.get("action").and_then(|a| a.as_str()).unwrap_or("");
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
        crate::show_main_for(&app, "timer_widget");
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

    /** Окно фиксированной ширины не двигается при раскрытии/сужении: на
     *  боковых рёбрах пилюля прижата к якорному концу окна, смена её ширины
     *  меняет только регион (вердикт 30.11 — мерцание справа и сверху). */
    #[test]
    fn окно_неподвижно_при_смене_ширины_пилюли() {
        let a = area();
        let win_w = 400;
        for (edge, anchor_right) in [(Edge::Left, false), (Edge::Right, true)] {
            let dock = Dock { edge, ratio: 0.3 };
            assert_eq!(anchor_right_for(dock, a, 110, H), anchor_right);
            let place = |w: i32| {
                let (x, y) = dock_to_xy(dock, a, w, H);
                (window_x_for(x, w, win_w, anchor_right), y)
            };
            assert_eq!(place(110), place(320), "{edge:?}");
        }
        // Правое ребро: правый край окна — у рамки монитора.
        let (x, _) = dock_to_xy(
            Dock {
                edge: Edge::Right,
                ratio: 0.0,
            },
            a,
            110,
            H,
        );
        assert_eq!(window_x_for(x, 110, win_w, true) + win_w, a.x + a.w);
        // Верх: всегда раскрытие влево — и в середине, и в левой половине;
        // у левого угла места нет — вправо.
        let top = |ratio: f64| {
            anchor_right_for(
                Dock {
                    edge: Edge::Top,
                    ratio,
                },
                a,
                110,
                H,
            )
        };
        assert!(top(0.8));
        assert!(top(0.3));
        assert!(!top(0.0));
    }

    /** Док раскладывает пилюлю заподлицо по периметру: верх — горизонталь,
     *  бока — вертикаль вдоль рамки; концы рёбер зажимаются (ratio clamp). */
    #[test]
    fn док_ставит_пилюлю_заподлицо() {
        let a = area();
        // Верх по центру: x центрируется в пролёте (1920−150)/2 = 885.
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Top,
                    ratio: 0.5
                },
                a,
                W,
                H
            ),
            (885, 0)
        );
        // Лево: вертикаль по центру (1040−40)/2 = 500.
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Left,
                    ratio: 0.5
                },
                a,
                W,
                H
            ),
            (0, 500)
        );
        // Право: правый край прибит к рамке (1920−150), вертикаль по центру.
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Right,
                    ratio: 0.5
                },
                a,
                W,
                H
            ),
            (1770, 500)
        );
        // Края углов: tl/tr/br/bl — ratio 0/1 на своих рёбрах.
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Top,
                    ratio: 0.0
                },
                a,
                W,
                H
            ),
            (0, 0),
            "угол tl через верхнее ребро"
        );
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Top,
                    ratio: 1.0
                },
                a,
                W,
                H
            ),
            (1770, 0),
            "угол tr через верхнее ребро"
        );
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Left,
                    ratio: 1.0
                },
                a,
                W,
                H
            ),
            (0, 1000),
            "угол bl — конец левого ребра, ровно на панель задач"
        );
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Right,
                    ratio: 1.0
                },
                a,
                W,
                H
            ),
            (1770, 1000),
            "угол br — конец правого ребра"
        );
        // Мусорный ratio зажимается, не уводя пилюлю за периметр.
        assert_eq!(
            dock_to_xy(
                Dock {
                    edge: Edge::Top,
                    ratio: 2.5
                },
                a,
                W,
                H
            ),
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

    /** Живой Win32-тест (#2014): реальное окно с `WS_EX_TOPMOST` после сдвига
     *  за экран и потери topmost детектируется `inspect_hwnd_health`, а
     *  `apply_window_pos_hwnd` возвращает и координаты, и `WS_EX_TOPMOST`;
     *  после `DestroyWindow` состояние требует `Recreate`. */
    #[test]
    fn win32_восстановление_координат_и_topmost_на_реальном_окне() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, HWND_NOTOPMOST, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
            WS_POPUP,
        };

        /// RAII-гарда, гарантированно уничтожающая тестовое Win32-окно.
        struct TestHwnd(HWND);
        impl Drop for TestHwnd {
            fn drop(&mut self) {
                if !self.0 .0.is_null() {
                    unsafe {
                        let _ = DestroyWindow(self.0);
                    }
                }
            }
        }

        let target = (120, 80, 400, 40);
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("STATIC"),
                w!("nodus-timer-recovery-test"),
                WS_POPUP,
                target.0,
                target.1,
                target.2,
                target.3,
                None,
                None,
                None,
                None,
            )
            .expect("тестовое Win32-окно должно создаться")
        };
        let mut guard = TestHwnd(hwnd);

        // Имитируем сбой сна Windows: уводим окно за экран и снимаем HWND_TOPMOST.
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                -2000,
                -2000,
                target.2,
                target.3,
                SWP_NOACTIVATE,
            );
        }
        let drifted = inspect_hwnd_health(hwnd);
        assert!(drifted.window_exists);
        assert!(!drifted.is_topmost);
        assert_eq!(
            drifted.actual_rect,
            Some((-2000, -2000, target.2, target.3))
        );
        let decision = evaluate_window_health(drifted, target, false);
        assert!(matches!(
            decision,
            RecoveryDecision::Reassert { drift } if drift.lost_topmost && drift.moved_or_resized
        ));

        // Применяем боевую функцию восстановления и проверяем реальные атрибуты ОС.
        apply_window_pos_hwnd(hwnd, target.0, target.1, target.2, target.3, false);
        let restored = inspect_hwnd_health(hwnd);
        assert!(restored.window_exists);
        assert!(restored.is_topmost);
        assert_eq!(restored.actual_rect, Some(target));

        // Уничтожаем окно — проверка обязана вернуть `Recreate`.
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
        guard.0 = HWND(std::ptr::null_mut());
        let dead = inspect_hwnd_health(hwnd);
        assert!(!dead.window_exists);
        assert_eq!(
            evaluate_window_health(dead, target, false),
            RecoveryDecision::Recreate
        );
    }

    /** Fallback-таймер `release_stale_destroying` (#2014): снимает залипший
     *  флаг только для своего поколения и запускает пересоздание при живом payload. */
    #[test]
    fn fallback_destroying_уважает_поколение_и_возвращает_плашку_при_живом_payload() {
        let mut st = fresh_state();
        st.generation = 7;
        st.destroying = true;
        st.payload = Some(serde_json::json!({ "entryId": "test" }));

        // Устаревшее поколение не должно трогать флаг.
        assert_eq!(release_stale_destroying(&mut st, 6), None);
        assert!(st.destroying);

        // Актуальное поколение снимает флаг и требует пересоздать окно.
        assert_eq!(release_stale_destroying(&mut st, 7), Some(true));
        assert!(!st.destroying);

        // Повторный вызов на уже снятом флаге — no-op.
        assert_eq!(release_stale_destroying(&mut st, 7), None);

        // Без payload флаг снимается без запуска `create_window`.
        st.generation = 8;
        st.destroying = true;
        st.payload = None;
        assert_eq!(release_stale_destroying(&mut st, 8), Some(false));
        assert!(!st.destroying);
    }
}
