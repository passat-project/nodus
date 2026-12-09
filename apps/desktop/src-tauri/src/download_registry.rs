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

/// Живой реестр. Мьютекс-статика: завершения приходят из async-контекста
/// загрузчика, список и очистку вызывают команды портала.
/// Внутри — от старейшей к новейшей (файл хранит тот же порядок),
/// `downloads_list` отдаёт перевёрнутым.
static REGISTRY: Mutex<Vec<DownloadEntry>> = Mutex::new(Vec::new());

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

/// Зафиксировать завершение: append + persist + событие порталу. Fail-safe —
/// ошибка записи не роняет событие завершения загрузки.
pub(crate) fn record_finished(
    app: &AppHandle,
    id: String,
    file_name: &str,
    path: Option<String>,
    success: bool,
    size_bytes: Option<u64>,
) {
    let entry = new_entry(id, file_name, path, success, unix_ms(), size_bytes);
    let snapshot = {
        let mut entries = registry();
        entries.push(entry.clone());
        cap_to_limit(&mut entries);
        entries.clone()
    };
    if let Some(file) = registry_file(app) {
        persist(&file, &snapshot);
    }
    bridge::push_to_portal(app, "download-finished", &entry);
}

/// Атомарная запись (tmp + rename, паттерн portal.json): читатель не видит
/// половину файла; rename на Windows заменяет существующий файл.
fn persist(file: &Path, entries: &[DownloadEntry]) {
    let Some(dir) = file.parent() else { return };
    if let Err(e) = fs::create_dir_all(dir) {
        log::warn!("downloads: каталог реестра не создан ({e})");
        return;
    }
    let mut tmp_os = file.as_os_str().to_os_string();
    tmp_os.push(".tmp");
    let tmp = PathBuf::from(tmp_os);
    let Ok(json) = serde_json::to_string(entries) else {
        return;
    };
    if let Err(e) = fs::write(&tmp, json) {
        log::warn!("downloads: временный файл реестра не записан ({e})");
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

/// Список реестра (команда моста, #1038): НОВЫЕ ПЕРВЫМИ — панель «Загрузки»
/// показывает свежую загрузку сверху.
#[tauri::command]
pub fn downloads_list() -> Vec<DownloadEntry> {
    let mut entries = registry().clone();
    entries.reverse();
    entries
}

/// Очистить историю загрузок (#1358): обнуляет реестр в памяти и `downloads.json`,
/// сами файлы в папке «Загрузки» на диске НЕ трогает.
#[tauri::command]
pub fn downloads_clear(app: AppHandle) {
    registry().clear();
    if let Some(file) = registry_file(&app) {
        persist(&file, &[]);
    }
}

/// «Показать в папке» из реестра (панель «Загрузки»): путь приходит из веба —
/// гвард ОБЯЗАТЕЛЕН (`downloads::checked_file_in_dir`): каталог «Загрузки»,
/// канонизация симлинков, только файл.
#[tauri::command]
pub fn download_reveal(app: AppHandle, path: String) -> Result<(), String> {
    let downloads_dir = app
        .path()
        .download_dir()
        .map_err(|_| "no_downloads_dir".to_string())?;
    let file = downloads::checked_file_in_dir(&downloads_dir, Path::new(&path))?;
    app.opener()
        .reveal_item_in_dir(&file)
        .map_err(|e| e.to_string())
}

/// Проверить файл перед прямым открытием системным приложением (#1358):
/// (1) только реальный файл внутри каталога «Загрузки» (симлинки наружу
/// отвергаются); (2) исполняемые файлы, скрипты, установщики и ярлыки
/// (`unc_paths::is_reveal_only`) не запускаются — только «Показать в папке».
fn validate_open_target(downloads_dir: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let file = downloads::checked_file_in_dir(downloads_dir, candidate)?;
    if unc_paths::is_reveal_only(&file) {
        return Err("reveal_only".into());
    }
    Ok(file)
}

/// Открыть скачанный файл системным приложением (#1358): единая политика
/// безопасности с UNC-командами — каталог «Загрузки» + запрет запуска опасных
/// расширений (`.exe`, `.lnk`, `.bat`, `.ps1`, `.docm` и др.).
#[tauri::command]
pub fn download_open(app: AppHandle, path: String) -> Result<(), String> {
    let downloads_dir = app
        .path()
        .download_dir()
        .map_err(|_| "no_downloads_dir".to_string())?;
    let file = validate_open_target(&downloads_dir, Path::new(&path))?;
    app.opener()
        .open_path(file.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|_| "open_failed".to_string())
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

        let failed = new_entry(uuid::Uuid::new_v4().to_string(), "a.pdf", None, false, 43, None);
        assert_eq!(failed.path, "");
        assert!(!failed.success);
        assert_eq!(failed.size_bytes, None);
    }

    /// Открытие файла (#1358): безопасные форматы проходят, исполняемые и чужие
    /// каталоги отвергаются.
    #[test]
    fn validate_open_target_пропускает_документ_и_блокирует_опасные() {
        let dir = TempDir::new("open-guard");
        let doc = dir.0.join("Смета.xlsx");
        let exe = dir.0.join("installer.exe");
        let lnk = dir.0.join("shortcut.lnk");
        fs::write(&doc, b"ok").unwrap();
        fs::write(&exe, b"mz").unwrap();
        fs::write(&lnk, b"l").unwrap();

        assert!(validate_open_target(&dir.0, &doc).is_ok());
        assert_eq!(
            validate_open_target(&dir.0, &exe).unwrap_err(),
            "reveal_only"
        );
        assert_eq!(
            validate_open_target(&dir.0, &lnk).unwrap_err(),
            "reveal_only"
        );

        let outside = TempDir::new("open-outside");
        let foreign = outside.0.join("Смета.xlsx");
        fs::write(&foreign, b"ok").unwrap();
        assert_eq!(
            validate_open_target(&dir.0, &foreign).unwrap_err(),
            "invalid_path"
        );
    }
}
