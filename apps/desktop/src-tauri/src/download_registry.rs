//! Реестр загрузок с памятью между запусками (#1038, #1358):
//! каждое завершение загрузки — успех И неуспех — становится записью
//! `DownloadEntry` и уходит в `downloads.json` (app_config_dir, рядом с
//! `portal.json`; атомарная запись tmp+rename). Помним последние 100 —
//! новые вытесняют старейшие; битый файл = пустой реестр (лог, не паника).
//!
//! Единая веб-панель «Загрузки» портала читает список командой `downloads_list`,
//! получает живое обновление событием `download-finished`, открывает файл
//! командой `download_open` (гвард каталога «Загрузки» + запрет исполняемых
//! расширений из `unc_paths::is_reveal_only`), показывает файл в проводнике
//! командой `download_reveal` и очищает историю командой `downloads_clear`
//! (файлы на диске не затрагиваются).

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::bridge;
use crate::downloads;
use crate::unc_paths;

/// Сколько записей помним — зеркало contracts `DOWNLOADS_REGISTRY_LIMIT`.
pub(crate) const REGISTRY_LIMIT: usize = 100;

/// Лимит имени файла — зеркало contracts `downloadEntrySchema.fileName`.
const FILE_NAME_MAX_CHARS: usize = 255;

/// Запись реестра загрузок — зеркало contracts `downloadEntrySchema`
/// (рассинхрон = баг): одна завершённая загрузка, путь пуст, если WebView2
/// его не отдал (неуспех).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEntry {
    /// Ключ записи (uuid v4): уникален между запусками, совпадает с id старта.
    pub id: String,
    /// Имя файла (≤ 255 символов — обрезается при создании).
    pub file_name: String,
    /// Абсолютный путь файла; пустая строка — путь неизвестен (неуспех).
    pub path: String,
    /// Успех загрузки: false — строка «Не удалось скачать» без действий.
    pub success: bool,
    /// Момент завершения (unix epoch, мс) — переживает перезапуск.
    pub finished_at_ms: u64,
    /// Размер файла на диске (байты, #1358); отсутствует у старых записей и ошибок.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

/// Публичная проекция записи реестра для веб-панели «Загрузки» (W15-09):
/// НЕ содержит абсолютного пути ОС — веб работает строго по `id` записи,
/// а резолв `id -> path` выполняется исключительно на стороне Rust.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEntryPublic {
    pub id: String,
    pub file_name: String,
    pub success: bool,
    pub finished_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

impl DownloadEntry {
    fn to_public(&self) -> DownloadEntryPublic {
        DownloadEntryPublic {
            id: self.id.clone(),
            file_name: self.file_name.clone(),
            success: self.success,
            finished_at_ms: self.finished_at_ms,
            size_bytes: self.size_bytes,
        }
    }
}

/// Живой реестр. Мьютекс-статика: завершения приходят из async-контекста
/// загрузчика, список и очистку вызывают команды портала.
/// Внутри — от старейшей к новейшей (файл хранит тот же порядок),
/// `downloads_list` отдаёт перевёрнутым.
static REGISTRY: Mutex<Vec<DownloadEntry>> = Mutex::new(Vec::new());
/// Сериализация записи `downloads.json` на диск (исключает гонку `record_finished` vs `clear`).
static PERSIST_LOCK: Mutex<()> = Mutex::new(());

fn registry() -> MutexGuard<'static, Vec<DownloadEntry>> {
    REGISTRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Файл реестра — `downloads.json` в app_config_dir (паттерн portal.json).
fn registry_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("downloads.json"))
}

/// Загрузить реестр на старте (lib.rs setup): битый/недоступный файл —
/// пустой реестр и запись в лог, паниковать нельзя.
pub(crate) fn load_registry(app: &AppHandle) {
    let Some(file) = registry_file(app) else {
        log::warn!("downloads: каталог конфигурации недоступен — реестр пуст");
        return;
    };
    let entries = load_from(&file);
    log::info!("downloads: реестр загружен ({} записей)", entries.len());
    *registry() = entries;
}

/// Чистая запись из завершения загрузки: имя обрезается до лимита контракта
/// символами (не байтами — не рвать кириллицу посередине).
fn new_entry(
    id: String,
    file_name: &str,
    path: Option<String>,
    success: bool,
    finished_at_ms: u64,
    size_bytes: Option<u64>,
) -> DownloadEntry {
    DownloadEntry {
        id,
        file_name: file_name.chars().take(FILE_NAME_MAX_CHARS).collect(),
        path: path.unwrap_or_default(),
        success,
        finished_at_ms,
        size_bytes,
    }
}

/// Держать не больше лимита: старейшие (начало вектора) вытесняются.
fn cap_to_limit(entries: &mut Vec<DownloadEntry>) {
    let overflow = entries.len().saturating_sub(REGISTRY_LIMIT);
    entries.drain(..overflow);
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Зафиксировать завершение с проверкой эпохи сессии (W15-09): если за время
/// выполнения `spawn_blocking` сработал `clear_session_ui` / `change_server`,
/// запись прежней сессии в `REGISTRY`, `downloads.json` и портал не попадает.
pub(crate) fn record_finished_for_epoch(
    app: &AppHandle,
    expected_epoch: u64,
    id: String,
    file_name: &str,
    path: Option<String>,
    success: bool,
    size_bytes: Option<u64>,
) {
    let entry = new_entry(id, file_name, path, success, unix_ms(), size_bytes);
    {
        let _io = PERSIST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if crate::downloads::session_epoch() != expected_epoch {
            return;
        }
        let snapshot = {
            let mut entries = registry();
            entries.push(entry.clone());
            cap_to_limit(&mut entries);
            entries.clone()
        };
        if let Some(file) = registry_file(app) {
            persist(&file, &snapshot);
        }
    }
    if crate::downloads::session_epoch() != expected_epoch {
        return;
    }
    bridge::push_to_portal(app, "download-finished", &entry.to_public());
}

/// Атомарная запись (уникальный tmp + rename): читатель не видит половину файла.
fn persist(file: &Path, entries: &[DownloadEntry]) {
    let Some(dir) = file.parent() else { return };
    if let Err(e) = fs::create_dir_all(dir) {
        log::warn!("downloads: каталог реестра не создан ({e})");
        return;
    }
    let tmp = dir.join(format!("downloads.{}.tmp", uuid::Uuid::new_v4()));
    let Ok(json) = serde_json::to_string(entries) else {
        return;
    };
    if let Err(e) = fs::write(&tmp, json) {
        log::warn!("downloads: временный файл реестра не записан ({e})");
        let _ = fs::remove_file(&tmp);
        return;
    }
    if let Err(e) = fs::rename(&tmp, file) {
        log::warn!("downloads: реестр не записан ({e})");
        let _ = fs::remove_file(&tmp);
    }
}

/// Прочитать реестр: нет файла — пусто (первый запуск); битый JSON — пусто +
/// лог. Раздутый вручную файл обрезается до лимита (новейшие — хвост).
fn load_from(file: &Path) -> Vec<DownloadEntry> {
    let raw = match fs::read_to_string(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            log::warn!("downloads: реестр не прочитан ({e}) — начинаем пустым");
            return Vec::new();
        }
    };
    match serde_json::from_str::<Vec<DownloadEntry>>(&raw) {
        Ok(mut entries) => {
            cap_to_limit(&mut entries);
            entries
        }
        Err(e) => {
            log::warn!("downloads: реестр битый ({e}) — начинаем пустым");
            Vec::new()
        }
    }
}

/// Список реестра (команда моста, #1038, W15-09): НОВЫЕ ПЕРВЫМИ, без абсолютного пути ОС.
#[tauri::command]
pub fn downloads_list() -> Vec<DownloadEntryPublic> {
    let entries = registry();
    entries.iter().rev().map(DownloadEntry::to_public).collect()
}

/// Синхронная очистка реестра в памяти и `downloads.json` (вызывается из `clear_session_ui`
/// и при смене сервера, W15-09). Файлы на диске не затрагиваются.
pub(crate) fn clear_all_sync(app: &AppHandle) {
    let _io = PERSIST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    registry().clear();
    if let Some(file) = registry_file(app) {
        persist(&file, &[]);
    }
}

/// Очистить историю загрузок (#1358): обнуляет реестр в памяти и `downloads.json`,
/// сами файлы в папке «Загрузки» на диске НЕ трогает.
#[tauri::command]
pub async fn downloads_clear(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        clear_all_sync(&app);
    })
    .await;
}

/// Снять Windows verbatim-префикс `\\?\` / `\\?\UNC\`, возвращаемый
/// `std::fs::canonicalize()`, перед передачей пути в Win32 `ShellExecuteExW`
/// (`open_path` / `reveal_item_in_dir`): проводник, Office и просмотрщики
/// отвергают verbatim-пути с `\\?\C:\...`.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path.to_path_buf();
    };
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    if let Some(local) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(local);
    }
    path.to_path_buf()
}

/// Найти путь успешной записи реестра по её идентификатору `id` (W15-09).
fn resolve_registered_path(entries: &[DownloadEntry], id: &str) -> Option<String> {
    if !bridge::is_valid_conversation(id) {
        return None;
    }
    entries
        .iter()
        .find(|e| e.success && e.id == id && !e.path.is_empty())
        .map(|e| e.path.clone())
}

/// «Показать в папке» по `id` записи реестра (W15-09): резолв пути выполняется
/// внутри Rust, затем путь проходит гвард `downloads::checked_file_in_dir`.
#[tauri::command]
pub async fn download_reveal(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_path = resolve_registered_path(&registry(), &id).ok_or("invalid_path")?;
        let downloads_dir = app
            .path()
            .download_dir()
            .map_err(|_| "no_downloads_dir".to_string())?;
        let file = downloads::checked_file_in_dir(&downloads_dir, Path::new(&raw_path))?;
        let display_path = strip_verbatim_prefix(&file);
        app.opener()
            .reveal_item_in_dir(&display_path)
            .map_err(|_| "reveal_failed".to_string())
    })
    .await
    .map_err(|_| "internal_error".to_string())?
}

/// Проверить файл перед прямым открытием системным приложением (#1358, W15-02, W15-07, W15-09):
/// (1) идентификатор `id` обязан принадлежать успешной записи реестра загрузок Nodus;
/// (2) реальный файл внутри каталога «Загрузки» без ADS/`:`, BiDi, хвостовых `.`/` ` и симлинков наружу;
/// (3) формат обязан входить в белый список `unc_paths::is_reveal_only`;
/// (4) возвращается нормализованный путь без verbatim-префикса `\\?\` для ShellExecuteExW.
fn validate_open_target_by_id(
    entries: &[DownloadEntry],
    downloads_dir: &Path,
    id: &str,
) -> Result<PathBuf, String> {
    let raw = resolve_registered_path(entries, id).ok_or("invalid_path")?;
    let file = downloads::checked_file_in_dir(downloads_dir, Path::new(&raw))?;
    if unc_paths::is_reveal_only(&file) {
        return Err("reveal_only".into());
    }
    Ok(strip_verbatim_prefix(&file))
}

/// Открыть скачанный файл системным приложением по `id` записи реестра (W15-09).
#[tauri::command]
pub async fn download_open(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = registry().clone();
        let downloads_dir = app
            .path()
            .download_dir()
            .map_err(|_| "no_downloads_dir".to_string())?;
        let file = validate_open_target_by_id(&snapshot, &downloads_dir, &id)?;
        app.opener()
            .open_path(file.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|_| "open_failed".to_string())
    })
    .await
    .map_err(|_| "internal_error".to_string())?
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// Временный каталог под тест: сносится на Drop, имя уникально процессом.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "nodus-download-registry-{tag}-{}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("временный каталог создан");
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn entry(n: u64) -> DownloadEntry {
        new_entry(
            uuid::Uuid::new_v4().to_string(),
            &format!("file-{n}.pdf"),
            Some(format!(r"C:\D\file-{n}.pdf")),
            true,
            n,
            Some(1024 * n),
        )
    }

    /// Лимит 100: новые вытесняют старейшие — в реестре хвост серии,
    /// порядок «от старейшей к новейшей» сохраняется.
    #[test]
    fn добавление_вытесняет_старейшие_сверху_100() {
        let mut entries = Vec::new();
        for n in 0..105 {
            entries.push(entry(n));
            cap_to_limit(&mut entries);
        }
        assert_eq!(entries.len(), REGISTRY_LIMIT);
        assert_eq!(entries.first().unwrap().finished_at_ms, 5, "старейшая — №5");
        assert_eq!(entries.last().unwrap().finished_at_ms, 104);
    }

    /// Persist → load без потерь: формат файла с sizeBytes переживает перезапуск.
    #[test]
    fn persist_load_round_trip() {
        let dir = TempDir::new("round-trip");
        let file = dir.0.join("downloads.json");
        let entries: Vec<DownloadEntry> = (0..3).map(entry).collect();
        persist(&file, &entries);
        assert_eq!(load_from(&file), entries);
        // Временного файла не осталось — только итоговый downloads.json.
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
    }

    /// Обратная совместимость: старый downloads.json без sizeBytes читается чисто.
    #[test]
    fn старый_json_без_size_bytes_читается() {
        let dir = TempDir::new("legacy-json");
        let file = dir.0.join("downloads.json");
        let legacy = r#"[{"id":"33333333-3333-4333-8333-333333333333","fileName":"old.pdf","path":"C:\\D\\old.pdf","success":true,"finishedAtMs":42}]"#;
        fs::write(&file, legacy).unwrap();
        let loaded = load_from(&file);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].size_bytes, None);
    }

    /// Перезапись поверх существующего файла (rename заменяет, не падает).
    #[test]
    fn persist_перезаписывает_существующий_файл() {
        let dir = TempDir::new("rewrite");
        let file = dir.0.join("downloads.json");
        persist(&file, &[entry(1)]);
        let second = vec![entry(2), entry(3)];
        persist(&file, &second);
        assert_eq!(load_from(&file), second);
    }

    /// Битый JSON = пустой реестр (лог, не паника) — эпик #1038, раздел 5.
    #[test]
    fn битый_json_даёт_пустой_реестр() {
        let dir = TempDir::new("broken");
        let file = dir.0.join("downloads.json");
        fs::write(&file, "{не json").unwrap();
        assert!(load_from(&file).is_empty());
    }

    /// Нет файла = первый запуск, пусто и без ошибок.
    #[test]
    fn отсутствующий_файл_даёт_пустой_реестр() {
        let dir = TempDir::new("missing");
        assert!(load_from(&dir.0.join("downloads.json")).is_empty());
    }

    /// Раздутый вручную файл обрезается до лимита — остаются новейшие.
    #[test]
    fn load_обрезает_раздутый_файл() {
        let dir = TempDir::new("oversized");
        let file = dir.0.join("downloads.json");
        let inflated: Vec<DownloadEntry> = (0..120).map(entry).collect();
        fs::write(&file, serde_json::to_string(&inflated).unwrap()).unwrap();
        let loaded = load_from(&file);
        assert_eq!(loaded.len(), REGISTRY_LIMIT);
        assert_eq!(loaded.first().unwrap().finished_at_ms, 20);
        assert_eq!(loaded.last().unwrap().finished_at_ms, 119);
    }

    /// Запись: id — uuid (форма 8-4-4-4-12 hex), имя режется символами,
    /// неуспех без пути хранит пустую строку.
    #[test]
    fn запись_форма_id_имя_и_путь_неудачи() {
        let id = uuid::Uuid::new_v4().to_string();
        let e = new_entry(
            id,
            &"д".repeat(300),
            Some(r"C:\D\a.pdf".into()),
            true,
            42,
            Some(512),
        );
        assert!(bridge::is_valid_conversation(&e.id), "id — uuid");
        assert_eq!(e.file_name.chars().count(), FILE_NAME_MAX_CHARS);
        assert_eq!(e.path, r"C:\D\a.pdf");
        assert_eq!(e.size_bytes, Some(512));

        let failed = new_entry(
            uuid::Uuid::new_v4().to_string(),
            "a.pdf",
            None,
            false,
            43,
            None,
        );
        assert_eq!(failed.path, "");
        assert!(!failed.success);
        assert_eq!(failed.size_bytes, None);
    }

    /// Открытие файла (#1358): только зарегистрированные успешные загрузки,
    /// безопасные форматы проходят без verbatim-префикса `\\?\`, исполняемые/ADS/чужие
    /// пути отвергаются.
    #[test]
    fn validate_open_target_пропускает_документ_и_блокирует_опасные_и_незарегистрированные() {
        let dir = TempDir::new("open-guard");
        let doc = dir.0.join("Смета.xlsx");
        let unregistered = dir.0.join("чужой.xlsx");
        let exe = dir.0.join("installer.exe");
        let rdp = dir.0.join("server.rdp");
        let lnk = dir.0.join("shortcut.lnk");
        fs::write(&doc, b"ok").unwrap();
        fs::write(&unregistered, b"ok").unwrap();
        fs::write(&exe, b"mz").unwrap();
        fs::write(&rdp, b"rdp").unwrap();
        fs::write(&lnk, b"l").unwrap();

        let mk = |p: &Path, success: bool| {
            new_entry(
                uuid::Uuid::new_v4().to_string(),
                p.file_name().unwrap().to_str().unwrap(),
                Some(p.to_string_lossy().into_owned()),
                success,
                100,
                Some(2),
            )
        };
        let doc_entry = mk(&doc, true);
        let exe_entry = mk(&exe, true);
        let rdp_entry = mk(&rdp, true);
        let lnk_entry = mk(&lnk, true);
        let unreg_entry = mk(&unregistered, false);
        let entries = vec![
            doc_entry.clone(),
            exe_entry.clone(),
            rdp_entry.clone(),
            lnk_entry.clone(),
            unreg_entry.clone(),
        ];

        // Публичная проекция не содержит абсолютного пути ОС (W15-09).
        let pub_json = serde_json::to_value(doc_entry.to_public()).unwrap();
        assert!(pub_json.get("path").is_none());

        let opened =
            validate_open_target_by_id(&entries, &dir.0, &doc_entry.id).expect("документ открыт");
        assert!(
            !opened.to_string_lossy().starts_with(r"\\?\"),
            "verbatim-префикс снят перед ShellExecuteExW"
        );

        // Неуспешная запись и чужой id — отказ до обращения к ФС.
        assert_eq!(
            validate_open_target_by_id(&entries, &dir.0, &unreg_entry.id).unwrap_err(),
            "invalid_path"
        );
        assert_eq!(
            validate_open_target_by_id(&entries, &dir.0, "not-a-uuid").unwrap_err(),
            "invalid_path"
        );
        // Форматы вне белого списка — reveal_only.
        for blocked in [&exe_entry, &rdp_entry, &lnk_entry] {
            assert_eq!(
                validate_open_target_by_id(&entries, &dir.0, &blocked.id).unwrap_err(),
                "reveal_only"
            );
        }
        // NTFS Alternate Data Stream — отказ даже если бы строка попала в реестр.
        let ads = format!("{}:Zone.Identifier", exe.display());
        let ads_entry = new_entry(
            uuid::Uuid::new_v4().to_string(),
            "evil.exe:Zone.Identifier",
            Some(ads),
            true,
            101,
            Some(2),
        );
        let ads_entries = vec![ads_entry.clone()];
        assert_eq!(
            validate_open_target_by_id(&ads_entries, &dir.0, &ads_entry.id).unwrap_err(),
            "invalid_path"
        );

        // Файл вне каталога «Загрузки» отвергается даже при наличии в реестре.
        let outside = TempDir::new("open-outside");
        let foreign = outside.0.join("Смета.xlsx");
        fs::write(&foreign, b"ok").unwrap();
        let foreign_entry = mk(&foreign, true);
        let foreign_entries = vec![foreign_entry.clone()];
        assert_eq!(
            validate_open_target_by_id(&foreign_entries, &dir.0, &foreign_entry.id).unwrap_err(),
            "invalid_path"
        );
    }

    #[test]
    fn strip_verbatim_prefix_снимает_локальный_и_unc_префиксы() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\C:\Users\u\Downloads\Смета.xlsx")),
            PathBuf::from(r"C:\Users\u\Downloads\Смета.xlsx")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\srv\share\Смета.xlsx")),
            PathBuf::from(r"\\srv\share\Смета.xlsx")
        );
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"C:\Users\u\Downloads\a.pdf")),
            PathBuf::from(r"C:\Users\u\Downloads\a.pdf")
        );
    }
}
