use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, Url};

use crate::bridge;
use crate::portal_config::{
    allow_http_loopback, baked_portal_url_with_policy, config_for_restart_change,
    config_for_submit_with_policy, normalize_address_with_policy, read_saved_config,
    resolve_startup_with_policy, write_saved_config, SavedPortalConfig,
};
use crate::state::{Phase, ShellState};

/// Состояние подключения для мини-UI (сериализуется в union-тип TypeScript).
/// Поля — camelCase под контракт apps/desktop/src/shell/shell-ipc.ts.
#[derive(Clone, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum ConnectionState {
    #[serde(rename_all = "camelCase")]
    Idle {
        /// Сохранённый/зашитый адрес для автоподключения (`None` — показать форму ввода).
        saved_address: Option<String>,
        /// Зашитый в сборку адрес по умолчанию (подсказка и кнопка возврата, #1503).
        default_address: Option<String>,
        /// Последний сохранённый адрес (для удобства правки в форме).
        last_address: Option<String>,
    },
    Connecting,
    Offline {
        address: String,
    },
    #[serde(rename_all = "camelCase")]
    NeedsUpdate {
        address: String,
        server_name: String,
        min_shell_version: String,
    },
    #[serde(rename_all = "camelCase")]
    Ready {
        address: String,
        server_name: String,
    },
}

#[derive(Debug)]
struct DesktopConfig {
    server_name: String,
    min_shell_version: String,
    policy_public_key: Option<[u8; 32]>,
}

/// Разбирает сырой 32-байтный Ed25519 публичный ключ из base64.
fn decode_policy_public_key(raw: Option<&str>) -> Option<[u8; 32]> {
    let encoded = raw?.trim();
    if encoded.is_empty() {
        return None;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    bytes.try_into().ok()
}

/// GET /api/v1/desktop/config (ADR-0019): без редиректов, строго `200 OK`
/// и валидный JSON с маркером Nodus — сторонний сайт не получит capability моста.
async fn fetch_config(root: &str) -> Result<DesktopConfig, String> {
    // Провайдер rustls один на процесс; ошибка = уже установлен (updater).
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(format!("{root}/api/v1/desktop/config"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status() != reqwest::StatusCode::OK {
        return Err(format!("unexpected_status:{}", resp.status().as_u16()));
    }
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        #[serde(default)]
        app: Option<String>,
        #[serde(default)]
        server_name: Option<String>,
        #[serde(default)]
        min_shell_version: Option<String>,
        #[serde(default)]
        policy_public_key: Option<String>,
    }
    let raw: Raw = resp.json().await.map_err(|e| format!("invalid_json:{e}"))?;
    if raw.app.as_deref() != Some("nodus") {
        return Err("not_nodus_portal".into());
    }
    let server_name = raw
        .server_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_server_name".to_string())?;
    let min_shell_version = raw
        .min_shell_version
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_min_shell_version".to_string())?;
    Ok(DesktopConfig {
        server_name,
        min_shell_version,
        policy_public_key: decode_policy_public_key(raw.policy_public_key.as_deref()),
    })
}

/// Оболочка не ниже minShellVersion? (semver; кривой минимум = 0.0.0 — не блокируем.)
fn version_satisfies(app_version: &str, min_version: &str) -> bool {
    let app = semver::Version::parse(app_version).unwrap_or(semver::Version::new(0, 0, 0));
    let min = semver::Version::parse(min_version).unwrap_or(semver::Version::new(0, 0, 0));
    app >= min
}

/// Проверяет, актуальна ли ещё попытка подключения `epoch` (защита от гонки
/// с «Сменить сервер» или новой попыткой подключения во время `fetch_config`, #1503).
fn is_epoch_current(current: u64, expected: u64) -> bool {
    current == expected
}

/// Ядро подключения: конфиг → проверка версии → capability + навигация.
/// Вызывается командами мини-UI (submit/retry) — без блокировок на await.
async fn connect(app: AppHandle, root: String, epoch: u64) -> ConnectionState {
    let version = app.package_info().version.to_string();
    let cfg = match fetch_config(&root).await {
        Ok(cfg) => cfg,
        Err(e) => {
            log::warn!("портал {root} недоступен: {e}");
            if !commit_phase_if_epoch(&app, epoch, Phase::Offline, Some(root.clone()), None, false)
            {
                log::info!("игнорируем устаревший ответ offline (epoch={epoch})");
                return current_connection_state(&app);
            }
            return ConnectionState::Offline { address: root };
        }
    };
    if !version_satisfies(&version, &cfg.min_shell_version) {
        log::info!(
            "оболочка {version} ниже минимума {} сервера",
            cfg.min_shell_version
        );
        if !commit_phase_if_epoch(
            &app,
            epoch,
            Phase::NeedsUpdate,
            Some(root.clone()),
            Some(&cfg),
            false,
        ) {
            log::info!("игнорируем устаревший ответ needs-update (epoch={epoch})");
            return current_connection_state(&app);
        }
        return ConnectionState::NeedsUpdate {
            address: root,
            server_name: cfg.server_name,
            min_shell_version: cfg.min_shell_version,
        };
    }
    // Фиксируем выдачу capability ДО вызова `grant_portal_capability` под той же
    // проверкой эпохи: отменённая попытка никогда не выдаст runtime-ACL, а после
    // выдачи любая смена сервера гарантированно пойдёт через `app.restart()` (#1503).
    if !commit_phase_if_epoch(
        &app,
        epoch,
        Phase::Connecting,
        Some(root.clone()),
        Some(&cfg),
        true,
    ) {
        log::info!("игнорируем устаревший ответ ready до выдачи capability (epoch={epoch})");
        return current_connection_state(&app);
    }
    if let Err(e) = bridge::grant_portal_capability(&app, &root) {
        log::error!("не выдана capability моста: {e}");
        let _ = commit_phase_if_epoch(&app, epoch, Phase::Offline, Some(root.clone()), None, false);
        return ConnectionState::Offline { address: root };
    }
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(mut url) = Url::parse(&root) {
            // Кэш WebView2 отдавал документ портала без ревалидации между
            // запусками (HTTP-эвристика свежести; фидбек 09.10: оболочка
            // неделями могла жить на старой сборке веба — серверные
            // no-cache правила лечат только НОВЫЕ ответы). Одноразовый
            // параметр адреса делает документ физически не-из-кэша при
            // каждом запуске; хэш-ассеты остаются в кэше законно
            // (именованы содержимым).
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or_default();
            url.query_pairs_mut().append_pair("_nd", &nonce.to_string());
            if let Err(e) = win.navigate(url) {
                log::error!("навигация на портал не удалась: {e}");
            }
        }
    }
    let _ = commit_phase_if_epoch(
        &app,
        epoch,
        Phase::Ready,
        Some(root.clone()),
        Some(&cfg),
        true,
    );
    log::info!("подключено к «{}» ({root})", cfg.server_name);
    // Фоновая проверка обновлений оболочки (тихо, результат не блокирует вход).
    crate::updates::spawn_startup_check(app.clone());
    ConnectionState::Ready {
        address: root,
        server_name: cfg.server_name,
    }
}

fn commit_phase_if_epoch(
    app: &AppHandle,
    epoch: u64,
    phase: Phase,
    root: Option<String>,
    cfg: Option<&DesktopConfig>,
    mark_capability_granted: bool,
) -> bool {
    let state = app.state::<ShellState>();
    let mut inner = state.inner.lock().unwrap();
    if !is_epoch_current(inner.connect_epoch, epoch) {
        return false;
    }
    inner.phase = phase;
    if root.is_some() {
        inner.portal_root = root;
    }
    if let Some(cfg) = cfg {
        inner.server_name = Some(cfg.server_name.clone());
        inner.min_shell_version = Some(cfg.min_shell_version.clone());
        inner.policy_public_key = cfg.policy_public_key;
    }
    if mark_capability_granted {
        inner.capability_granted = true;
    }
    true
}

fn current_connection_state(app: &AppHandle) -> ConnectionState {
    let (phase, address, server, min_ver) = {
        let state = app.state::<ShellState>();
        let inner = state.inner.lock().unwrap();
        (
            inner.phase.clone(),
            inner.portal_root.clone(),
            inner.server_name.clone().unwrap_or_else(|| "Nodus".into()),
            inner
                .min_shell_version
                .clone()
                .unwrap_or_else(|| "0.0.0".into()),
        )
    };
    match phase {
        Phase::Idle => build_idle_state(app),
        Phase::Connecting => ConnectionState::Connecting,
        Phase::Offline => ConnectionState::Offline {
            address: address.unwrap_or_default(),
        },
        Phase::NeedsUpdate => ConnectionState::NeedsUpdate {
            address: address.unwrap_or_default(),
            server_name: server,
            min_shell_version: min_ver,
        },
        Phase::Ready => ConnectionState::Ready {
            address: address.unwrap_or_default(),
            server_name: server,
        },
    }
}

/// Строит состояние `Idle` и при необходимости одноразово снимает маркер `pendingChange`.
fn build_idle_state(app: &AppHandle) -> ConnectionState {
    let allow_http = allow_http_loopback(app);
    let saved = read_saved_config(app);
    let baked = baked_portal_url_with_policy(allow_http);
    let skip = app
        .state::<ShellState>()
        .inner
        .lock()
        .unwrap()
        .skip_auto_connect;
    let res = resolve_startup_with_policy(saved.as_ref(), baked.as_deref(), skip, allow_http);
    if res.consume_pending_change {
        app.state::<ShellState>()
            .inner
            .lock()
            .unwrap()
            .skip_auto_connect = true;
        let cleaned = SavedPortalConfig {
            address: res.last_address.clone(),
            manual: false,
            pending_change: false,
        };
        write_saved_config(app, &cleaned);
    }
    ConnectionState::Idle {
        saved_address: res.auto_connect,
        default_address: res.default_address,
        last_address: res.last_address,
    }
}

#[tauri::command]
pub fn get_connection_state(app: AppHandle) -> ConnectionState {
    current_connection_state(&app)
}

#[tauri::command]
pub async fn submit_portal_address(
    app: AppHandle,
    state: State<'_, ShellState>,
    address: String,
) -> Result<ConnectionState, String> {
    let allow_http = allow_http_loopback(&app);
    let root = normalize_address_with_policy(&address, allow_http)?;
    let epoch = {
        let mut inner = state.inner.lock().unwrap();
        inner.connect_epoch = inner.connect_epoch.wrapping_add(1);
        inner.phase = Phase::Connecting;
        inner.portal_root = Some(root.clone());
        inner.skip_auto_connect = false;
        inner.connect_epoch
    };
    let baked = baked_portal_url_with_policy(allow_http);
    write_saved_config(
        &app,
        &config_for_submit_with_policy(&root, baked.as_deref(), allow_http),
    );
    Ok(connect(app, root, epoch).await)
}

#[tauri::command]
pub async fn retry_connection(
    app: AppHandle,
    state: State<'_, ShellState>,
) -> Result<ConnectionState, String> {
    let existing = state.inner.lock().unwrap().portal_root.clone();
    let root = match existing {
        Some(addr) => addr,
        None => {
            let allow_http = allow_http_loopback(&app);
            let saved = read_saved_config(&app);
            let baked = baked_portal_url_with_policy(allow_http);
            resolve_startup_with_policy(saved.as_ref(), baked.as_deref(), false, allow_http)
                .auto_connect
                .ok_or("no_saved_address")?
        }
    };
    let epoch = {
        let mut inner = state.inner.lock().unwrap();
        inner.connect_epoch = inner.connect_epoch.wrapping_add(1);
        inner.phase = Phase::Connecting;
        inner.portal_root = Some(root.clone());
        inner.skip_auto_connect = false;
        inner.connect_epoch
    };
    Ok(connect(app, root, epoch).await)
}

/// Атомарное решение о смене сервера под одним мьютексом `ShellInner` (#1503,
/// защита от TOCTOU между проверкой `capability_granted` и переходом в `Idle`).
#[derive(Debug, PartialEq, Eq)]
enum ChangeServerPlan {
    /// Портал загружен или runtime-capability уже выдана — обязателен `app.restart()`.
    Restart(Option<String>),
    /// Capability не выдавалась — `connect_epoch` уже инкрементирован, фаза в `Idle`.
    ManualIdle(Option<String>),
}

/// Единая критическая секция смены сервера: проверяет `Ready || capability_granted`
/// и либо требует рестарт, либо атомарно инвалидирует in-flight `connect()` и
/// переводит состояние в ручной `Idle` (исключая TOCTOU-окно).
fn plan_change_server(inner: &mut crate::state::ShellInner) -> ChangeServerPlan {
    inner.policy_epoch = inner.policy_epoch.wrapping_add(1);
    inner.policy_public_key = None;
    inner.file_servers_policy.clear();
    inner.file_servers_policy_iat = 0;
    inner.file_servers_policy_exp = 0;
    if inner.phase == Phase::Ready || inner.capability_granted {
        return ChangeServerPlan::Restart(inner.portal_root.clone());
    }
    inner.connect_epoch = inner.connect_epoch.wrapping_add(1);
    inner.phase = Phase::Idle;
    inner.skip_auto_connect = true;
    ChangeServerPlan::ManualIdle(inner.portal_root.take())
}

/// Завершает переход в ручной `Idle` (запись `portal.json` без `manual` + сборка состояния).
fn finish_manual_idle(app: &AppHandle, last_address: Option<String>) -> ConnectionState {
    let saved_addr = last_address.or_else(|| read_saved_config(app).and_then(|c| c.address));
    write_saved_config(
        app,
        &SavedPortalConfig {
            address: saved_addr,
            manual: false,
            pending_change: false,
        },
    );
    build_idle_state(app)
}

/// «Сменить сервер» из мини-UI (экраны офлайна и обновления, #1503):
/// если портал ещё не загружен и capability не выдавалась, мгновенно открывает
/// форму ввода без рестарта; иначе ставит одноразовый маркер и перезапускает процесс
/// (capability старого origin'а умирает вместе с процессом, ADR-0019).
#[tauri::command]
pub fn change_server(app: AppHandle) -> ConnectionState {
    let plan = {
        let state = app.state::<ShellState>();
        let mut inner = state.inner.lock().unwrap();
        plan_change_server(&mut inner)
    };
    crate::downloads::reset_session();
    match plan {
        ChangeServerPlan::Restart(current) => {
            crate::download_registry::clear_all_sync(&app);
            crate::popups::popup_close_all(app.clone());
            crate::timer_widget::close_for_session_reset(&app);
            write_saved_config(&app, &config_for_restart_change(current));
            crate::diagnostics::mark_clean_exit(&app, "change_server");
            app.restart();
        }
        ChangeServerPlan::ManualIdle(last) => {
            crate::download_registry::clear_all_sync(&app);
            finish_manual_idle(&app, last)
        }
    }
}

/// «Сменить сервер…» из меню трея (#1503): при открытом портале или выданной
/// capability — чистый рестарт на форму ввода; иначе — мгновенный переход
/// на форму без перезапуска процесса и вывод главного окна на передний план.
pub fn change_server_from_tray(app: AppHandle) {
    let plan = {
        let state = app.state::<ShellState>();
        let mut inner = state.inner.lock().unwrap();
        plan_change_server(&mut inner)
    };
    crate::downloads::reset_session();
    match plan {
        ChangeServerPlan::Restart(current) => {
            crate::download_registry::clear_all_sync(&app);
            crate::popups::popup_close_all(app.clone());
            crate::timer_widget::close_for_session_reset(&app);
            write_saved_config(&app, &config_for_restart_change(current));
            crate::diagnostics::mark_clean_exit(&app, "change_server");
            app.restart();
        }
        ChangeServerPlan::ManualIdle(last) => {
            crate::download_registry::clear_all_sync(&app);
            let _ = finish_manual_idle(&app, last);
            crate::show_main_for(&app, "change_server");
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval("location.reload()");
            }
        }
    }
}

/// Текущий root портала для остальных модулей (updater, deep links).
pub fn portal_root(app: &AppHandle) -> Option<String> {
    app.state::<ShellState>()
        .inner
        .lock()
        .unwrap()
        .portal_root
        .clone()
}

/// Портал готов и окно навигировано (гейт для доставки deep link'ов).
pub fn is_ready(app: &AppHandle) -> bool {
    app.state::<ShellState>().inner.lock().unwrap().phase == Phase::Ready
}

pub fn take_pending_deep_link(app: &AppHandle) -> Option<String> {
    let state = app.state::<ShellState>();
    let mut inner = state.inner.lock().unwrap();
    inner.pending_deep_link.take()
}

pub fn set_pending_deep_link(app: &AppHandle, url: String) {
    let state = app.state::<ShellState>();
    let mut inner = state.inner.lock().unwrap();
    if inner.pending_deep_link.is_none() {
        inner.pending_deep_link = Some(url);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn эпоха_отсекает_устаревшую_попытку_подключения() {
        assert!(is_epoch_current(3, 3));
        assert!(!is_epoch_current(4, 3));
    }

    #[test]
    fn смена_сервера_атомарно_выбирает_рестарт_или_manual_idle() {
        let mut inner = crate::state::ShellInner {
            phase: Phase::Connecting,
            portal_root: Some("https://a.example".into()),
            connect_epoch: 2,
            capability_granted: false,
            ..Default::default()
        };
        assert_eq!(
            plan_change_server(&mut inner),
            ChangeServerPlan::ManualIdle(Some("https://a.example".into()))
        );
        assert_eq!(inner.phase, Phase::Idle);
        assert_eq!(inner.connect_epoch, 3);
        assert!(inner.skip_auto_connect);
        assert_eq!(inner.portal_root, None);

        // Как только capability выдана (даже до Phase::Ready), обязателен рестарт.
        let mut granted = crate::state::ShellInner {
            phase: Phase::Connecting,
            portal_root: Some("https://a.example".into()),
            connect_epoch: 5,
            capability_granted: true,
            ..Default::default()
        };
        assert_eq!(
            plan_change_server(&mut granted),
            ChangeServerPlan::Restart(Some("https://a.example".into()))
        );
        assert_eq!(granted.connect_epoch, 5);
    }
}
