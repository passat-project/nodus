use serde::Deserialize;
use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, UserAttentionType};
use tauri_plugin_opener::OpenerExt;

use crate::badge;
use crate::popups;
use crate::portal;

/// JS-мост, инъектируемый в webview до скриптов каждой страницы (включая
/// удалённый портал). Прямое направление «веб → оболочка» — команды через
/// штатный IPC (`__TAURI_INTERNALS__.invoke`), разграниченные runtime-
/// capability ровно по origin'у портала; обратное — `__nodusDesktopInvoke`
/// из Rust (`eval`). Токены и креды мост не переносит (ADR-0019).
pub fn initialization_script(shell_version: &str) -> String {
    format!(
        r#"(function () {{
  if (window.__nodusDesktopBridge) return;
  var VERSION = {version};
  var listeners = {{}};
  function invoke(cmd, args) {{
    var i = window.__TAURI_INTERNALS__;
    if (!i || typeof i.invoke !== 'function') {{
      return Promise.reject(new Error('shell-ipc-unavailable'));
    }}
    return i.invoke(cmd, args);
  }}
  window.__nodusDesktopInvoke = function (type, payload) {{
    var fns = listeners[type] || [];
    for (var k = 0; k < fns.length; k++) {{
      try {{ fns[k](payload); }} catch (e) {{ console.error('[nodus-desktop]', e); }}
    }}
    return fns.length > 0;
  }};
  window.nodusDesktop = {{
    shellVersion: VERSION,
    platform: 'windows',
    showPopup: function (p) {{ return invoke('notify_popup', {{ payload: p }}); }},
    logPopupDecision: function (p) {{ return invoke('log_popup_diagnostic', {{ payload: p }}); }},
    setUnreadBadge: function (count, priority) {{ return invoke('set_unread_badge', {{ count: count, priority: priority === undefined ? null : priority }}); }},
    flashTaskbar: function (critical) {{ return invoke('flash_taskbar', {{ critical: !!critical }}); }},
    openExternal: function (url) {{ return invoke('open_external', {{ url: url }}); }},
    openUncPath: function (path) {{ return invoke('open_unc_path', {{ path: path }}); }},
    revealUncPath: function (path) {{ return invoke('reveal_unc_path', {{ path: path }}); }},
    syncFileServersPolicy: function (snapshot) {{ return invoke('sync_file_servers_policy', {{ snapshot: snapshot }}); }},
    clearSessionUi: function () {{ return invoke('clear_session_ui'); }},
    dismissPopups: function (conversationId, upToSeq) {{ return invoke('dismiss_popups', {{ conversationId: conversationId, upToSeq: upToSeq }}); }},
    setUiTheme: function (theme) {{ return invoke('set_ui_theme', {{ theme: theme }}); }},
    getUiTheme: function () {{ return invoke('get_ui_theme'); }},
    getShellInfo: function () {{ return invoke('get_shell_info'); }},
    getUpdateState: function () {{ return invoke('get_update_state'); }},
    applyUpdate: function () {{ return invoke('apply_update'); }},
    shellReady: function () {{ return invoke('shell_ready'); }},
    windowMinimize: function () {{ return invoke('window_minimize'); }},
    windowToggleMaximize: function () {{ return invoke('window_toggle_maximize'); }},
    windowClose: function () {{ return invoke('window_close'); }},
    windowStartDragging: function () {{ return invoke('window_start_dragging'); }},
    windowIsMaximized: function () {{ return invoke('window_is_maximized'); }},
    windowFocus: function () {{ return invoke('window_focus'); }},
    copyText: function (text) {{ return invoke('copy_text', {{ text: text }}); }},
    downloadsList: function () {{ return invoke('downloads_list'); }},
    downloadReveal: function (id) {{ return invoke('download_reveal', {{ id: id }}); }},
    downloadOpen: function (id) {{ return invoke('download_open', {{ id: id }}); }},
    downloadsClear: function () {{ return invoke('downloads_clear'); }},
    setTimerWidgetState: function (state) {{ return invoke('set_timer_widget_state', {{ state: state }}); }},
    setPopupAvoidRect: function (rect) {{ return invoke('set_popup_avoid_rect', {{ rect: rect }}); }},
    setSuppressPopupsOnBusy: function (enabled) {{ return invoke('set_suppress_popups_on_busy', {{ enabled: !!enabled }}); }},
    onEvent: function (type, fn) {{
      (listeners[type] = listeners[type] || []).push(fn);
      return function () {{
        var arr = listeners[type] || [];
        var i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }};
    }}
  }};
  Object.defineProperty(window, '__nodusDesktopBridge', {{ value: true }});
}})();"#,
        version = serde_json::to_string(shell_version).unwrap_or_else(|_| "\"0.0.0\"".into())
    )
}

/// Выдать origin'у портала минимальный набор прав моста (dynamic-acl).
/// Паттерн `{origin}/*` покрывает все пути портала; окно — только main.
pub fn grant_portal_capability(app: &AppHandle, root: &str) -> tauri::Result<()> {
    let capability = CapabilityBuilder::new("portal-bridge")
        .local(false)
        .window("main")
        .remote(format!("{root}/*"))
        .permission("allow-notify-popup")
        .permission("allow-log-popup-diagnostic")
        .permission("allow-set-unread-badge")
        .permission("allow-flash-taskbar")
        .permission("allow-open-external")
        .permission("allow-open-unc-path")
        .permission("allow-reveal-unc-path")
        .permission("allow-sync-file-servers-policy")
        .permission("allow-clear-session-ui")
        .permission("allow-dismiss-popups")
        .permission("allow-set-ui-theme")
        .permission("allow-get-ui-theme")
        .permission("allow-get-shell-info")
        .permission("allow-get-update-state")
        .permission("allow-apply-update")
        .permission("allow-shell-ready")
        .permission("allow-window-controls")
        .permission("allow-copy-text")
        // Реестр загрузок (#1038, #1358): единая веб-панель «Загрузки» портала.
        .permission("allow-downloads-list")
        .permission("allow-download-reveal")
        .permission("allow-download-open")
        .permission("allow-downloads-clear")
        // Плашка таймера (#1049): портал пушит состояние таймера/настроек.
        .permission("allow-set-timer-widget-state")
        // Зона обхода попапов над видимым ChatComposer (#1502).
        .permission("allow-set-popup-avoid-rect")
        // Настройка скрытия попапов при демонстрации и записи экрана (#1844).
        .permission("allow-set-suppress-popups-on-busy")
        // Snap-оверлей (ADR-0055): скрипт плагина инжектится и в портал;
        // пока кнопки максимизации в DOM портала нет, он гасит оверлей
        // командой detach (иначе над шапкой портала остаётся невидимая
        // HTMAXBUTTON-зона от экрана подключения). Только detach —
        // позиционирование (update) порталу даст фаза панели портала.
        .permission("snap-layout:allow-detach-snap-bounds");
    app.add_capability(capability)
}

/// Проверяет, что текущий URL окна `main` совпадает с подключённым `portal_root` (same-origin).
fn is_window_on_portal_origin(win: &tauri::WebviewWindow, root: &str) -> bool {
    let Ok(current) = win.url() else {
        return false;
    };
    let Ok(expected) = tauri::Url::parse(root) else {
        return false;
    };
    current.scheme() == expected.scheme()
        && current.host_str() == expected.host_str()
        && current.port_or_known_default() == expected.port_or_known_default()
}

/// Пуш события «оболочка → веб» (eval в главное окно). Перед доставкой проверяет,
/// что главное окно действительно находится на origin подключённого портала (W15-04).
pub fn push_to_portal(app: &AppHandle, event_type: &str, payload: &impl Serialize) {
    let Some(root) = portal::portal_root(app) else {
        return;
    };
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if !is_window_on_portal_origin(&win, &root) {
        log::warn!("пропуск события {event_type}: окно main не на origin портала");
        return;
    }
    let js = format!(
        "window.__nodusDesktopInvoke && window.__nodusDesktopInvoke({}, {})",
        serde_json::to_string(event_type).unwrap_or_default(),
        serde_json::to_string(payload).unwrap_or_else(|_| "null".into()),
    );
    if let Err(e) = win.eval(js.as_str()) {
        log::warn!("доставка события {event_type} не удалась: {e}");
    }
}

/// Строгая проверка UUID без зависимости: 8-4-4-4-12 hex (зеркалит
/// z.string().uuid() контракта — Rust-сторона валидирует границу сама).
pub fn is_valid_conversation(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// Приоритет попапа в стеке оболочки (#1624): определяет порядок снизу вверх
/// (`Urgent` → `High` → `Medium`) и политику вытеснения/очереди.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PopupPriority {
    Medium = 1,
    High = 2,
    Urgent = 3,
}

/// Зеркало contracts `popupPayloadSchema` (desktop-bridge.schema.ts).
/// Цель попапа — ровно одна: беседа, письмо (#618), задача или проект (#1416).
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupPayload {
    pub id: String,
    pub conversation_id: Option<String>,
    /// Письмо («Поступило письмо», #618): клик открывает карточку письма.
    pub letter_id: Option<String>,
    /// Задача (#1416): клик открывает карточку задачи.
    pub task_id: Option<String>,
    /// Проект (#1416): клик открывает карточку проекта.
    pub project_id: Option<String>,
    /// Корень трэда (попап об ответе в трэде): клик раскрывает окно трэда (#300).
    pub thread_root_id: Option<String>,
    pub title: String,
    pub avatar_url: Option<String>,
    pub preview: String,
    /// Превью — метка вложения («Фотография»): попап красит акцентом.
    pub preview_attachment: Option<bool>,
    pub urgent: bool,
    /// Приоритет в стеке (#1624); `None` для старых клиентов — выводится из `urgent`.
    #[serde(default)]
    pub priority: Option<PopupPriority>,
    pub can_reply: bool,
    /// seq сообщения-причины (#771): гашение попапов при прочтении беседы на
    /// другом устройстве — только `seq <= upToSeq`, более новые остаются.
    /// Нет у писем и попапов без сообщения.
    pub message_seq: Option<u64>,
    /// Пользователь активно находится в этой же беседе, но открутил вверх (#1460):
    /// стек всегда схлопывает повторные сообщения этой беседы в один попап.
    #[serde(default)]
    pub in_active_chat: Option<bool>,
}

impl PopupPayload {
    /// Эффективный приоритет карточки с обратной совместимостью (#1624):
    /// `urgent: true` всегда даёт `Urgent`; при `priority: None` — `High`.
    pub fn effective_priority(&self) -> PopupPriority {
        if self.urgent {
            PopupPriority::Urgent
        } else {
            self.priority.unwrap_or(PopupPriority::High)
        }
    }

    /// Ключ гашения попапов источника: портал зовёт dismiss по открытии
    /// беседы/письма/задачи/проекта — одна строка на цель.
    pub fn dismiss_key(&self) -> &str {
        self.conversation_id
            .as_deref()
            .or(self.letter_id.as_deref())
            .or(self.task_id.as_deref())
            .or(self.project_id.as_deref())
            .unwrap_or("")
    }
}

/// Зеркало contracts `popupReplyEventSchema`.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupReply {
    pub id: String,
    pub conversation_id: String,
    pub text: String,
}

/// Async обязателен: на Windows создание WebviewWindow из синхронной
/// команды/обработчика ДЕДЛОКИТ WebView2 — окно висит на about:blank
/// (known issue, docs.rs WebviewWindowBuilder; баги tauri #13963/#13092).
#[tauri::command]
pub async fn notify_popup(app: AppHandle, payload: PopupPayload) -> Result<(), String> {
    // Диагностика (#811): событие дошло до оболочки. В лог — только id/цель/
    // срочность; текст сообщения и имя автора в лог не попадают (приватность,
    // публичный репозиторий).
    log::info!(
        "notify_popup: id={} conversation={:?} letter={:?} threadRoot={:?} urgent={}",
        payload.id,
        payload.conversation_id,
        payload.letter_id,
        payload.thread_root_id,
        payload.urgent
    );
    // Граница контракта на Rust-стороне (security-аудит #254, подозрение 5).
    // Цель — ровно одна (#618): беседа ИЛИ письмо, обе/ни одной — отказ.
    if let Some(reason) = payload_invalid_reason(&payload) {
        // Причина отказа — кодом: веб пишет её в диагностику (#811), владелец
        // видит, что попап отклонила оболочка, а не «потерялся».
        log::warn!(
            "notify_popup отклонён: reason={} id={} conversation={:?} letter={:?}",
            reason,
            payload.id,
            payload.conversation_id,
            payload.letter_id
        );
        return Err("invalid_payload".into());
    }
    popups::show(&app, payload);
    log::info!("notify_popup принят оболочкой (окно создано или в очереди)");
    Ok(())
}

/// Причина отказа контракта попапа — стабильный код (для лога и диагностики
/// веба). `None` — payload валиден. Текст сообщения не читается.
fn payload_invalid_reason(payload: &PopupPayload) -> Option<&'static str> {
    let targets = [
        payload.conversation_id.as_deref(),
        payload.letter_id.as_deref(),
        payload.task_id.as_deref(),
        payload.project_id.as_deref(),
    ];
    let present: Vec<&str> = targets.into_iter().flatten().collect();
    let target_ok = present.len() == 1 && is_valid_conversation(present[0]);
    if payload.id.is_empty() {
        return Some("id_empty");
    }
    if payload.id.len() > 200 {
        return Some("id_too_long");
    }
    if !target_ok {
        return Some("target");
    }
    if payload
        .thread_root_id
        .as_deref()
        .is_some_and(|t| !is_valid_conversation(t))
    {
        return Some("thread_root");
    }
    if payload.title.is_empty() {
        return Some("title_empty");
    }
    if payload.title.chars().count() > 200 {
        return Some("title_too_long");
    }
    if payload.preview.chars().count() > 500 {
        return Some("preview_too_long");
    }
    if payload
        .avatar_url
        .as_deref()
        .is_some_and(|u| u.len() > 2000)
    {
        return Some("avatar_url_too_long");
    }
    None
}

/// Диагностика решения гейта попапа (#811, веб → оболочка): зеркало
/// contracts `popupDiagnosticSchema`. Только id и стабильные коды причин —
/// текста сообщений/имён здесь нет и быть не может (приватность, публичный репозиторий).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PopupDiagnostic {
    pub message_id: Option<String>,
    pub conversation_id: Option<String>,
    pub reason: String,
    pub detail: Option<String>,
}

/// Закрытый список причин: неизвестная строка не попадает в лог (инъекция).
const POPUP_DIAGNOSTIC_REASONS: [&str; 11] = [
    "not_shell",
    "invalid_payload",
    "own",
    "read",
    "not_active",
    "looking",
    "muted",
    "snoozed",
    "thread_wait",
    "sent",
    "rejected",
];

/// Поле лога: управляющие символы (переводы строк, ANSI) — в пробел, длина ≤ 120.
fn log_field(value: Option<&str>) -> String {
    let mut out: String = value
        .unwrap_or("-")
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(120)
        .collect();
    if out.is_empty() {
        out.push('-');
    }
    out
}

/// Записать решение гейта попапа в лог оболочки (#811). Best-effort: команда
/// не возвращает ошибок и не влияет на попапы — только строка `popup_decision:`
/// в `nodus-desktop.log` (включать ничего не нужно, лог всегда пишется).
#[tauri::command]
pub fn log_popup_diagnostic(payload: PopupDiagnostic) {
    if !POPUP_DIAGNOSTIC_REASONS.contains(&payload.reason.as_str()) {
        log::warn!("popup_decision: reason=unknown (отклонено)");
        return;
    }
    log::info!(
        "popup_decision: reason={} message={} conversation={} detail={}",
        payload.reason,
        log_field(payload.message_id.as_deref()),
        log_field(payload.conversation_id.as_deref()),
        log_field(payload.detail.as_deref())
    );
}

/// Зеркало contracts `popupAvoidRectSchema` (#1502): видимый островок
/// `ChatComposer` в CSS-px viewport'а главного окна + `devicePixelRatio`.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct PopupAvoidRect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub dpr: f64,
}

impl PopupAvoidRect {
    /// Проверка валидности на границе IPC (зеркало zod-схемы contracts).
    pub fn is_valid(&self) -> bool {
        let coords = [self.left, self.top, self.right, self.bottom];
        coords
            .iter()
            .all(|v| v.is_finite() && (-10_000.0..=50_000.0).contains(v))
            && self.right > self.left
            && self.bottom > self.top
            && self.dpr.is_finite()
            && (0.5..=8.0).contains(&self.dpr)
    }

    /// Сравнение с допуском 0.5 px (защита от повторных анимаций при шуме).
    pub fn approx_eq(&self, other: &Self) -> bool {
        (self.left - other.left).abs() < 0.5
            && (self.top - other.top).abs() < 0.5
            && (self.right - other.right).abs() < 0.5
            && (self.bottom - other.bottom).abs() < 0.5
            && (self.dpr - other.dpr).abs() < 0.01
    }
}

/// Задать прямоугольник видимого `ChatComposer` для обхода попапами (#1502).
/// `None` — активных полей ввода нет, попапы плавно возвращаются к низу экрана.
#[tauri::command]
pub fn set_popup_avoid_rect(app: AppHandle, rect: Option<PopupAvoidRect>) -> Result<(), String> {
    if let Some(ref r) = rect {
        if !r.is_valid() {
            return Err("invalid_payload".into());
        }
    }
    let changed = {
        let state = app.state::<crate::state::ShellState>();
        let mut inner = state.inner.lock().unwrap();
        let same = match (&inner.popup_avoid_rect, &rect) {
            (None, None) => true,
            (Some(a), Some(b)) => a.approx_eq(b),
            _ => false,
        };
        if !same {
            inner.popup_avoid_rect = rect;
        }
        !same
    };
    if changed {
        crate::layout::reposition_for_avoid_change(&app);
    }
    Ok(())
}

/// Задать бейдж непрочитанных на панели задач и в системном трее (#1425):
/// `count` = None/0 снимает бейдж; `priority` — `"urgent"` (молния) или
/// `"important"` (красный счётчик; отсутствие для обратной совместимости = `"important"`).
#[tauri::command]
pub fn set_unread_badge(
    app: AppHandle,
    count: Option<u32>,
    priority: Option<String>,
) -> Result<(), String> {
    let state = badge::parse_badge(count, priority.as_deref()).map_err(str::to_string)?;
    badge::apply(&app, state);
    Ok(())
}

/// Тема UI портала ('light'|'dark') для попапов: мини-UI попапа не знает о
/// выборе пользователя в портале — портал сообщает при старте и смене, Rust
/// хранит и применяет к живущим окнам и каждому новому попапу.
static UI_THEME: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Тема портала для попапов: 'dark' | 'light' (None до первого set_ui_theme —
/// дефолт светлый). Единственный источник для payload попапа (#305): тема
/// приезжает с данными pull-моделью, гонки inline-скрипта и eval исчезают.
pub fn ui_theme() -> &'static str {
    match UI_THEME.lock().unwrap().as_deref() {
        Some("dark") => "dark",
        _ => "light",
    }
}

fn theme_js() -> &'static str {
    match UI_THEME.lock().unwrap().as_deref() {
        Some("dark") => "document.documentElement.dataset.theme='dark'",
        _ => "delete document.documentElement.dataset.theme",
    }
}

/// Применить сохранённую тему портала к окну (новые попапы — после build).
pub fn apply_ui_theme(win: &tauri::WebviewWindow) {
    let _ = win.eval(theme_js());
}

/// Имя файла персистентной темы UI рядом с `portal.json` в `app_config_dir` (#1505).
const UI_THEME_FILE: &str = "ui-theme.txt";

/// Читает сохранённую тему UI с диска (только строго `"light"` или `"dark"`).
fn load_persisted_ui_theme(app: &AppHandle) -> Option<String> {
    let path = app.path().app_config_dir().ok()?.join(UI_THEME_FILE);
    let raw = std::fs::read_to_string(path).ok()?;
    match raw.trim() {
        "dark" => Some("dark".into()),
        "light" => Some("light".into()),
        _ => None,
    }
}

/// Атомарно сохраняет выбранную тему UI в `app_config_dir/ui-theme.txt` (#1505),
/// чтобы тема переживала `app.restart()` при «Сменить сервер» и перезапуск после офлайна.
fn persist_ui_theme(app: &AppHandle, theme: &str) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    if let Err(e) = std::fs::create_dir_all(&dir) {
        log::warn!("ui-theme: не удалось создать каталог конфига: {e}");
        return;
    }
    let tmp = dir.join(format!("{UI_THEME_FILE}.tmp"));
    let target = dir.join(UI_THEME_FILE);
    if let Err(e) = std::fs::write(&tmp, theme) {
        log::warn!("ui-theme: не удалось записать временный файл: {e}");
        return;
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        log::warn!("ui-theme: не удалось сохранить тему: {e}");
    }
}

#[tauri::command]
pub fn set_ui_theme(app: AppHandle, theme: String) -> Result<(), String> {
    if !matches!(theme.as_str(), "light" | "dark") {
        return Err("invalid_theme".into());
    }
    *UI_THEME.lock().unwrap() = Some(theme.clone());
    persist_ui_theme(&app, &theme);
    for (_, win) in app.webview_windows() {
        if win.label().starts_with("popup-") {
            let _ = win.eval(theme_js());
        }
    }
    Ok(())
}

/// Прочитать тему UI, ранее заданную в оболочке (экран подключения ↔ портал, #1505).
/// Проверяет кэш в памяти, затем `app_config_dir/ui-theme.txt` (переживает перезапуски).
#[tauri::command]
pub fn get_ui_theme(app: AppHandle) -> Option<String> {
    let mut guard = UI_THEME.lock().unwrap();
    if let Some(ref current) = *guard {
        return Some(current.clone());
    }
    let persisted = load_persisted_ui_theme(&app);
    if let Some(ref loaded) = persisted {
        *guard = Some(loaded.clone());
    }
    persisted
}

/// Погасить попапы источника: портал зовёт при открытии беседы ИЛИ письма
/// (#618, модель Telegram — открыл источник, его уведомления не висят
/// устаревшими). Только закрывает окна/вычищает очередь, ничего не создаёт.
#[tauri::command]
pub fn dismiss_popups(
    app: AppHandle,
    conversation_id: String,
    up_to_seq: Option<u64>,
) -> Result<(), String> {
    if !is_valid_conversation(&conversation_id) {
        return Err("invalid_payload".into());
    }
    popups::dismiss_for_target(&app, &conversation_id, up_to_seq);
    Ok(())
}

/// Полная очистка пользовательских окон и данных сессии при выходе / смене аккаунта
/// (W15-09, W15-10): закрывает все попапы и очередь `pending`, плашку таймера,
/// сбрасывает бейдж, зону обхода, политику файловых серверов и реестр загрузок.
#[tauri::command]
pub fn clear_session_ui(app: AppHandle) {
    popups::popup_close_all(app.clone());
    crate::system_presence::reset_suppress_popups_on_busy();
    crate::timer_widget::close_for_session_reset(&app);
    badge::apply(&app, None);
    crate::downloads::reset_session();
    {
        let state = app.state::<crate::state::ShellState>();
        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.popup_avoid_rect = None;
        inner.policy_epoch = inner.policy_epoch.wrapping_add(1);
        inner.file_servers_policy.clear();
        // `file_servers_policy_iat` намеренно НЕ обнуляем: монотонный маркер привязан к
        // серверу портала и защищает от отката снимка политики внутри одного сервера (W15-01).
        inner.file_servers_policy_exp = 0;
    }
    crate::download_registry::clear_all_sync(&app);
}

#[tauri::command]
pub fn flash_taskbar(app: AppHandle, critical: bool) {
    if let Some(win) = app.get_webview_window("main") {
        let attention = if critical {
            UserAttentionType::Critical
        } else {
            UserAttentionType::Informational
        };
        if let Err(e) = win.request_user_attention(Some(attention)) {
            log::warn!("мигание таскбара не удалось: {e}");
        }
    }
}

/// Управление главным окном из панели оболочки (ADR-0055: окно безрамочное,
/// строку панели рисует страница). Действуют только на `main` — попапами
/// панель не управляет. Клик по кнопке максимизации на Win11 перехватывает
/// нативный HTMAXBUTTON-оверлей snap-плагина, эти команды — путь Win10 и
/// остальной логики страницы (перетаскивание, двойной клик по панели).
#[tauri::command]
pub fn window_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
    }
}

/// tauri 2 не имеет toggle_maximize на Rust-стороне — явная пара
/// maximize/unmaximize по текущему состоянию.
#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let result = if win.is_maximized().unwrap_or(false) {
            win.unmaximize()
        } else {
            win.maximize()
        };
        if let Err(e) = result {
            log::warn!("переключение maximized не удалось: {e}");
        }
    }
}

/// Закрытие из панели = штатный CloseRequested: обработчик в lib.rs гасит
/// закрытие и прячет окно в трей (соединение и состояние живут, #254).
#[tauri::command]
pub fn window_close(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.close();
    }
}

/// Перетаскивание окна за пустое место панели (mousedown левой кнопкой, detail === 1).
#[tauri::command]
pub fn window_start_dragging(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.start_dragging();
    }
}

#[tauri::command]
pub fn window_is_maximized(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|win| win.is_maximized().unwrap_or(false))
        .unwrap_or(false)
}

/// Явная активация главного окна по пользовательскому жесту (например, при
/// внешнем перетаскивании файла с другого монитора, #1681). Скрытые или
/// свёрнутые окна не поднимает — защита от неожиданного захвата фокуса.
#[tauri::command]
pub fn window_focus(app: AppHandle) {
    crate::focus::focus_main_from_user_gesture(&app);
}

/// Лимит копирования — зеркало contracts `COPY_TEXT_MAX_CHARS`.
const COPY_TEXT_MAX_CHARS: usize = 4096;

/// Причина отказа copy_text — стабильный код (для лога и вызывающей стороны).
fn copy_text_invalid_reason(text: &str) -> Option<&'static str> {
    if text.chars().count() > COPY_TEXT_MAX_CHARS {
        return Some("text_too_long");
    }
    None
}

/// Записать текст в буфер обмена (ADR-0055): «Скопировать путь» и подобные
/// действия портала. Только запись — чтения буфера в мосте нет; движок —
/// rust-side write_text официального плагина (navigator.clipboard в WebView2
/// ненадёжен, tauri#12007). Лимит — символами, не байтами: кириллица и
/// эмодзи не режутся посередине UTF-8-последовательности.
#[tauri::command]
pub fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    if let Some(reason) = copy_text_invalid_reason(&text) {
        return Err(reason.into());
    }
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().write_text(text).map_err(|e| {
        log::warn!("copy_text: буфер обмена недоступен: {e}");
        "clipboard_unavailable".into()
    })
}

/// Открыть ссылку системным приложением: http/https (браузер), mailto (почта),
/// tel (телефон). Deep link'и портала остаются в приложении, произвольные
/// схемы и file:// запрещены.
#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|_| "invalid_url")?;
    if !external_scheme_allowed(parsed.scheme()) {
        return Err("invalid_url".into());
    }
    app.opener()
        .open_url(parsed.to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Схемы системных ссылок: FILE и произвольные протоколы не открываются
/// (путь к файлу — отдельной командой `open_unc_path`, #558).
fn external_scheme_allowed(scheme: &str) -> bool {
    matches!(scheme, "http" | "https" | "mailto" | "tel")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub version: String,
    pub platform: String,
}

/// Настройка скрытия всплывающих карточек при демонстрации и записи экрана (#1844).
#[tauri::command]
pub fn set_suppress_popups_on_busy(app: AppHandle, enabled: bool) {
    crate::system_presence::set_suppress_popups_on_busy(&app, enabled);
}

#[tauri::command]
pub fn get_shell_info(app: AppHandle) -> ShellInfo {
    ShellInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS.into(),
    }
}

/// Веб-приложение армировало слушателей моста: доставить отложенный deep link
/// и повторить доставку состояния обновлений (события могли потеряться до
/// монтирования слушателя).
#[tauri::command]
pub fn shell_ready(app: AppHandle) {
    // Синхронизируем фактическую видимость и фокус главного окна сразу после
    // монтирования слушателей портала (#1516 — защита от F5/перезагрузки в трее).
    crate::sync_shell_attention(&app);
    if let Some(link) = portal::take_pending_deep_link(&app) {
        route_deep_link(&app, &link);
    }
    crate::updates::on_portal_ready(&app);
    // Доставляем актуальную системную активность ПК сразу после готовности
    // слушателей портала (в т.ч. после F5), переключая присутствие в режим ПК (#1316).
    crate::system_presence::on_portal_ready(&app);
    // Переприменяем кэшированный бейдж на случай раннего вызова до готовности кнопки в таскбаре (#1425).
    badge::reapply(&app);
}

/// Разбор `nodus://…` и доставка в веб (или очередь до готовности портала):
/// `nodus://chat/<uuid>` — беседа; `nodus://open?url=…` — адрес портала, по
/// которому его открыли в другой программе (#1126) — только свой origin.
pub fn route_deep_link(app: &AppHandle, raw: &str) {
    let Some(link) = crate::deep_link::parse(raw) else {
        log::info!("deep link без обработчика: {raw}");
        return;
    };
    if !portal::is_ready(app) {
        portal::set_pending_deep_link(app, raw.to_string());
        crate::show_main_for(app, "deep_link_pending");
        return;
    }
    crate::show_main_for(app, "deep_link");
    match link {
        crate::deep_link::PortalLink::Conversation(conversation_id) => push_to_portal(
            app,
            "open-conversation",
            &serde_json::json!({ "conversationId": conversation_id }),
        ),
        crate::deep_link::PortalLink::OpenUrl(target) => {
            let root = portal::portal_root(app).unwrap_or_default();
            match crate::deep_link::open_url_target(&target, &root) {
                Some(url) => {
                    // Журнал — единственный след «тихого» пути (доставка в портал
                    // не логируется): путь без запроса, адрес целиком не пишем.
                    log::info!(
                        "nodus://open: порталу передан маршрут {}",
                        url.split('?').next().unwrap_or_default()
                    );
                    push_to_portal(app, "open-url", &serde_json::json!({ "url": url }));
                }
                None => log::info!("nodus://open ведёт вне портала — проигнорирован"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONV: &str = "00000000-0000-4000-8000-0000000000c1";

    fn payload() -> PopupPayload {
        PopupPayload {
            id: "m1".into(),
            conversation_id: Some(CONV.into()),
            letter_id: None,
            task_id: None,
            project_id: None,
            thread_root_id: None,
            title: "Иван Петров".into(),
            avatar_url: None,
            preview: "Привет".into(),
            preview_attachment: None,
            message_seq: None,
            urgent: false,
            priority: None,
            can_reply: true,
            in_active_chat: None,
        }
    }

    #[test]
    fn initialization_script_экспортирует_методы_загрузок() {
        let script = initialization_script("1.0.0");
        for method in [
            "downloadsList:",
            "downloadReveal:",
            "downloadOpen:",
            "downloadsClear:",
        ] {
            assert!(script.contains(method), "мост должен содержать {method}");
        }
    }

    #[test]
    fn log_field_sanitizes_and_truncates() {
        assert_eq!(log_field(None), "-");
        assert_eq!(log_field(Some("")), "-");
        assert_eq!(log_field(Some("a\nb\tc")), "a b c");
        assert_eq!(log_field(Some(&"x".repeat(200))).chars().count(), 120);
    }

    #[test]
    fn valid_payload_has_no_reason() {
        assert_eq!(payload_invalid_reason(&payload()), None);
    }

    #[test]
    fn valid_task_and_project_payloads() {
        let task_p = PopupPayload {
            conversation_id: None,
            task_id: Some(CONV.into()),
            can_reply: false,
            ..payload()
        };
        assert_eq!(payload_invalid_reason(&task_p), None);
        assert_eq!(task_p.dismiss_key(), CONV);

        let proj_p = PopupPayload {
            conversation_id: None,
            project_id: Some(CONV.into()),
            can_reply: false,
            ..payload()
        };
        assert_eq!(payload_invalid_reason(&proj_p), None);
        assert_eq!(proj_p.dismiss_key(), CONV);

        let two_targets = PopupPayload {
            task_id: Some(CONV.into()),
            ..payload()
        };
        assert_eq!(payload_invalid_reason(&two_targets), Some("target"));
    }

    #[test]
    fn external_links_are_http_or_mail_only() {
        for scheme in ["http", "https", "mailto", "tel"] {
            assert!(external_scheme_allowed(scheme), "{scheme}");
        }
        for scheme in ["file", "javascript", "data", "nodus", "ftp"] {
            assert!(!external_scheme_allowed(scheme), "{scheme}");
        }
    }

    /// Лимит copy_text (ADR-0055): 4096 СИМВОЛОВ, не байт — кириллица
    /// (2 байта/символ в UTF-8) не должна резаться вдвое относительно ASCII.
    #[test]
    fn copy_text_limit_counts_chars_not_bytes() {
        assert_eq!(copy_text_invalid_reason(""), None);
        assert_eq!(copy_text_invalid_reason(&"x".repeat(4096)), None);
        assert_eq!(
            copy_text_invalid_reason(&"x".repeat(4097)),
            Some("text_too_long")
        );
        // 4096 символов кириллицы = 8192 байта: байтовый лимит отверг бы.
        assert_eq!(copy_text_invalid_reason(&"а".repeat(4096)), None);
        assert_eq!(
            copy_text_invalid_reason(&"а".repeat(4097)),
            Some("text_too_long")
        );
    }

    #[test]
    fn reasons_are_stable_codes() {
        let mut empty_title = payload();
        empty_title.title.clear();
        assert_eq!(payload_invalid_reason(&empty_title), Some("title_empty"));

        let mut long_preview = payload();
        long_preview.preview = "x".repeat(501);
        assert_eq!(
            payload_invalid_reason(&long_preview),
            Some("preview_too_long")
        );

        let mut two_targets = payload();
        two_targets.letter_id = Some(CONV.into());
        assert_eq!(payload_invalid_reason(&two_targets), Some("target"));

        let mut no_target = payload();
        no_target.conversation_id = None;
        assert_eq!(payload_invalid_reason(&no_target), Some("target"));

        let mut empty_id = payload();
        empty_id.id.clear();
        assert_eq!(payload_invalid_reason(&empty_id), Some("id_empty"));

        let mut bad_thread = payload();
        bad_thread.thread_root_id = Some("not-a-uuid".into());
        assert_eq!(payload_invalid_reason(&bad_thread), Some("thread_root"));
    }
}
