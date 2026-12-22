use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::Update;
use tauri_plugin_updater::UpdaterExt;

use crate::bridge;
use crate::portal;
use crate::tray_menu;

/// Таймаут HTTP-запросов плагина автообновления (W15-05).
const UPDATER_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// Внешний таймаут проверки манифеста (страховка поверх клиентского таймаута).
const UPDATE_CHECK_TIMEOUT: Duration = Duration::from_secs(35);
/// Внешний таймаут скачивания/установки пакета обновления.
const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);

/// Результат запуска обновления для мини-UI (экран «обновите приложение», W15-19).
/// Сериализуется как tagged-объект `{ "status": "up-to-date" | "installing" | "unavailable" }`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum UpdateOutcome {
    UpToDate,
    Installing,
    /// Манифест недоступен/не подписан/сеть — обновиться сейчас нельзя.
    Unavailable,
}

/// RAII-гард для сброса `STARTUP_IN_PROGRESS` при любом выходе или панике (W15-05).
struct StartupInProgressGuard;

impl Drop for StartupInProgressGuard {
    fn drop(&mut self) {
        STARTUP_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

/// Состояние пассивного потока для портала (#263, зеркало contracts
/// `shellUpdateStateSchema`). Idle-ветка не несёт версии.
#[derive(Clone, Serialize)]
pub struct UpdateStatePayload {
    pub status: &'static str,
    pub version: Option<String>,
}

/// Скачанное обновление живёт до решения пользователя: установка — только
/// явно (кнопка в шапке портала / пункт трея), работа не прерывается.
enum Prepared {
    None,
    Downloading { version: String },
    Ready { update: Box<Update>, bytes: Vec<u8> },
}

static PREPARED: Mutex<Prepared> = Mutex::new(Prepared::None);

fn snapshot_state() -> UpdateStatePayload {
    match &*PREPARED.lock().unwrap() {
        Prepared::None => UpdateStatePayload {
            status: "idle",
            version: None,
        },
        Prepared::Downloading { version } => UpdateStatePayload {
            status: "downloading",
            version: Some(version.clone()),
        },
        Prepared::Ready { update, .. } => UpdateStatePayload {
            status: "available",
            version: Some(update.version.clone()),
        },
    }
}

pub fn has_prepared() -> bool {
    matches!(&*PREPARED.lock().unwrap(), Prepared::Ready { .. })
}

/// Версия скачанного обновления (для подписи пункта трея).
pub fn pending_version() -> Option<String> {
    match &*PREPARED.lock().unwrap() {
        Prepared::Ready { update, .. } => Some(update.version.clone()),
        _ => None,
    }
}

fn push_state(app: &AppHandle) {
    bridge::push_to_portal(app, "update-state", &snapshot_state());
}

/// Признак, что стартовая автоустановка уже запускалась в этом процессе:
/// повторные `on_portal_ready` (например, после `location.reload()`) не должны
/// прерывать работу внезапным перезапуском.
static STARTUP_CHECK_CLAIMED: AtomicBool = AtomicBool::new(false);

/// Идёт стартовая проверка/установка: не запускаем параллельный `check_and_prepare`.
static STARTUP_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

/// Реакция на готовность портала (shell_ready): события state могли прилететь
/// eval'ом ДО монтирования веб-слушателя и потеряться (push без очереди — та
/// же гонка, что с deep link'ами) — доставить снапшот повторно. Если проверка
/// ещё ничего не нашла — повторить её: портал мог быть подключён раньше, чем
/// новую версию выложили в раздачу (фидбек 09.10: точка требовала Ctrl+Shift+R).
pub fn on_portal_ready(app: &AppHandle) {
    if STARTUP_IN_PROGRESS.load(Ordering::SeqCst) {
        return;
    }
    let busy = matches!(
        &*PREPARED.lock().unwrap(),
        Prepared::Downloading { .. } | Prepared::Ready { .. }
    );
    if busy {
        push_state(app);
    } else {
        spawn_startup_check(app.clone());
    }
}

/// Бета-канал (`plugins.nodus.beta` в tauri.beta.conf.json) не ходит за
/// прод-манифестом: обновлятор иначе предложил бы установить продукционную
/// оболочку поверх побочной beta-личности. Канал читается из конфига, а не
/// из имени продукта — «Beta» в названии остаётся только подписью для человека.
pub(crate) fn beta_channel(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("nodus")
        .and_then(|value| value.get("beta"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

/// Собрать апдейтер с эндпоинтом текущего портала (эндпоинт известен только
/// после подключения — в рантайме через UpdaterBuilder).
fn build_updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    if beta_channel(app) {
        return Err("beta-channel-updater-disabled".into());
    }
    let Some(root) = portal::portal_root(app) else {
        return Err("portal-not-connected".into());
    };
    let endpoint =
        tauri::Url::parse(&format!("{root}/desktop/latest.json")).map_err(|e| e.to_string())?;
    app.updater_builder()
        .timeout(UPDATER_HTTP_TIMEOUT)
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}

/// Проверить и тихо скачать обновление (пассивный поток #263): состояние
/// уходит в портал и трей, установка — по решению пользователя. Истина —
/// обновление скачано и ждёт.
pub async fn check_and_prepare(app: &AppHandle) -> Result<bool, String> {
    let updater = match build_updater(app) {
        Ok(updater) => updater,
        Err(e) => {
            log::info!("обновления недоступны: {e}");
            return Ok(false);
        }
    };
    let update = match tokio::time::timeout(UPDATE_CHECK_TIMEOUT, updater.check()).await {
        Ok(Ok(Some(update))) => update,
        Ok(Ok(None)) => {
            let mut state = PREPARED.lock().unwrap();
            if matches!(&*state, Prepared::Ready { .. }) {
                // Готовое обновление не сбрасываем: оно ждёт решения.
                return Ok(true);
            }
            *state = Prepared::None;
            drop(state);
            push_state(app);
            return Ok(false);
        }
        Ok(Err(e)) => {
            log::info!("обновлений нет или эндпоинт недоступен: {e}");
            return Ok(false);
        }
        Err(_) => {
            log::warn!("проверка обновлений превысила таймаут");
            return Ok(false);
        }
    };
    let version = update.version.clone();
    log::info!(
        "обновление оболочки: {} → {} (скачивание)",
        update.current_version,
        version
    );
    {
        let mut state = PREPARED.lock().unwrap();
        *state = Prepared::Downloading { version };
    }
    push_state(app);
    match tokio::time::timeout(UPDATE_DOWNLOAD_TIMEOUT, update.download(|_, _| {}, || {})).await {
        Ok(Ok(bytes)) => {
            *PREPARED.lock().unwrap() = Prepared::Ready {
                update: Box::new(update),
                bytes,
            };
            push_state(app);
            tray_menu::mark_update_ready(app);
            Ok(true)
        }
        Ok(Err(e)) => {
            log::warn!("скачивание обновления не удалось: {e}");
            *PREPARED.lock().unwrap() = Prepared::None;
            push_state(app);
            Err(e.to_string())
        }
        Err(_) => {
            log::warn!("скачивание обновления превысило таймаут");
            *PREPARED.lock().unwrap() = Prepared::None;
            push_state(app);
            Err("download-timeout".into())
        }
    }
}

/// Установить скачанное обновление: passive-установщик завершает процесс и
/// возвращает приложение (NSIS `/R`, restart_after_install плагина). Ошибка
/// установки теряет скачанные байты — следующая проверка скачает заново.
pub fn apply_prepared(app: &AppHandle) -> Result<(), String> {
    let taken = std::mem::replace(&mut *PREPARED.lock().unwrap(), Prepared::None);
    let Prepared::Ready { update, bytes } = taken else {
        *PREPARED.lock().unwrap() = taken;
        return Err("update-not-ready".into());
    };
    log::info!(
        "установка обновления {} (passive, перезапуск)",
        update.version
    );
    crate::diagnostics::mark_clean_exit(app, "update_install");
    let result = update.install(bytes).map_err(|e| e.to_string());
    if result.is_err() {
        crate::diagnostics::restore_active_session(app);
        push_state(app);
    }
    result
}

#[tauri::command]
pub fn get_update_state() -> UpdateStatePayload {
    snapshot_state()
}

#[tauri::command]
pub fn apply_update(app: AppHandle) -> Result<(), String> {
    apply_prepared(&app)
}

/// Проверить и СРАЗУ поставить обновление (безусловный путь): экран
/// «обновите приложение» при оболочке ниже NODUS_MIN_SHELL_VERSION.
pub async fn check_and_install(app: &AppHandle) -> Result<UpdateOutcome, String> {
    let updater = build_updater(app)?;
    let update = match tokio::time::timeout(UPDATE_CHECK_TIMEOUT, updater.check()).await {
        Ok(Ok(Some(update))) => update,
        Ok(Ok(None)) => return Ok(UpdateOutcome::UpToDate),
        Ok(Err(e)) => {
            log::info!("обновлений нет или эндпоинт недоступен: {e}");
            return Ok(UpdateOutcome::Unavailable);
        }
        Err(_) => {
            log::warn!("проверка обновлений превысила таймаут");
            return Ok(UpdateOutcome::Unavailable);
        }
    };
    log::info!(
        "обновление оболочки: {} → {}",
        update.current_version,
        update.version
    );
    let clean_app = app.clone();
    let install_result = tokio::time::timeout(
        UPDATE_DOWNLOAD_TIMEOUT,
        update.download_and_install(
            |_, _| {},
            move || {
                crate::diagnostics::mark_clean_exit(&clean_app, "update_install");
            },
        ),
    )
    .await
    .map_err(|_| "download-timeout".to_string())
    .and_then(|res| res.map_err(|e| e.to_string()));
    if let Err(err) = install_result {
        crate::diagnostics::restore_active_session(app);
        return Err(err);
    }
    Ok(UpdateOutcome::Installing)
}

#[tauri::command]
pub async fn run_updater(app: AppHandle) -> Result<UpdateOutcome, String> {
    check_and_install(&app).await
}

/// Проверка при старте после подключения к порталу: при первом холодном
/// запуске release-сборки сразу ставит найденное обновление (`passive`), чтобы
/// сотрудники получали свежую версию после перезагрузки ПК без клика по точке.
/// Повторные вызовы (перезагрузка портала) и debug-сборка используют тихий
/// поток: скачивают и ждут решения пользователя (#263, #1475).
pub fn spawn_startup_check(app: AppHandle) {
    if beta_channel(&app) {
        return;
    }
    let is_first_startup =
        !cfg!(debug_assertions) && !STARTUP_CHECK_CLAIMED.swap(true, Ordering::SeqCst);
    if is_first_startup {
        STARTUP_IN_PROGRESS.store(true, Ordering::SeqCst);
        tauri::async_runtime::spawn(async move {
            let _guard = StartupInProgressGuard;
            match check_and_install(&app).await {
                Ok(UpdateOutcome::Installing) => {
                    log::info!("стартовое обновление: запуск установщика");
                }
                Ok(UpdateOutcome::UpToDate | UpdateOutcome::Unavailable) => {}
                Err(e) => log::warn!("стартовая автоустановка обновления: {e}"),
            }
        });
        return;
    }
    if STARTUP_IN_PROGRESS.load(Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        match check_and_prepare(&app).await {
            Ok(true) => log::info!("обновление скачано — ждёт решения пользователя"),
            Ok(false) => {}
            Err(e) => log::warn!("фоновая проверка обновлений: {e}"),
        }
    });
}

/// Периодическая проверка для ДОЛГИХ сессий (фидбек 09.10: «пользуюсь
/// приложением — точка сама загорается»): портал может быть загружен
/// единожды на дни, стартовая проверка и on_portal_ready уже в прошлом —
/// без таймера новая версия не обнаружится до перезапуска. Один поток на
/// процесс, стартует один раз из setup.
pub fn start_periodic_check(app: AppHandle) {
    if beta_channel(&app) {
        return;
    }
    static STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(4 * 60 * 60)).await;
            let _ = check_and_prepare(&app).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_outcome_сериализуется_с_полем_status() {
        assert_eq!(
            serde_json::to_value(UpdateOutcome::UpToDate).unwrap(),
            serde_json::json!({ "status": "up-to-date" })
        );
        assert_eq!(
            serde_json::to_value(UpdateOutcome::Installing).unwrap(),
            serde_json::json!({ "status": "installing" })
        );
        assert_eq!(
            serde_json::to_value(UpdateOutcome::Unavailable).unwrap(),
            serde_json::json!({ "status": "unavailable" })
        );
    }
}
