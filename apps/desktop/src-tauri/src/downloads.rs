//! Скачивания в оболочке (#647, #1358): WebView2 молча кладёт файл в «Загрузки» —
//! оболочка выступает тонким датчиком без своего UI: присваивает каждой загрузке
//! стабильный UUID (`transfer_id`), пушит порталу события `download-started`,
//! `download-progress` (из `download_progress.rs`) и `download-finished`
//! (через `download_registry.rs`, с записью в `downloads.json` и размером файла).
//! Единое окно «Загрузки» рисует сам портал в веб-приложении.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Url};

use crate::bridge;
use crate::download_registry;
use crate::portal;
use crate::unc_paths;

/// Лимит длины имени файла в событиях — зеркало contracts (255 символов).
const FILE_NAME_MAX_CHARS: usize = 255;
/// Максимум одновременно активных загрузок (W15-08).
const MAX_CONCURRENT_DOWNLOADS: usize = 6;
/// Лимит длины `data:image/png;base64,` URL для экспорта графиков (W15-08).
const MAX_DATA_URL_LEN: usize = 10 * 1024 * 1024;
/// Потолок размера скачиваемого файла (2 ГБ, W15-08).
pub(crate) const MAX_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Время жизни незавершённой записи в `ACTIVE_TRANSFERS` (защита от утечки).
const TRANSFER_TTL: Duration = Duration::from_secs(30 * 60);
/// Время жизни отметки отклонённого в `on_download` URL (W15-08).
const REJECTED_TTL: Duration = Duration::from_secs(60);

struct TransferSlot {
    id: String,
    started: Instant,
    epoch: u64,
}

/// Монотонная эпоха сессии загрузок (инкрементируется в `clear_session_ui` и смене сервера):
/// не даёт незавершённой загрузке прежнего пользователя попасть в `downloads.json` после выхода.
static DOWNLOAD_SESSION_EPOCH: AtomicU64 = AtomicU64::new(1);

/// Активные загрузки в процессе: сопоставление `url -> [(transfer_id, started, epoch)]`,
/// чтобы `download-started`, `download-progress` и `download-finished` шли под
/// одним идентификатором (FIFO).
static ACTIVE_TRANSFERS: Mutex<Option<HashMap<String, Vec<TransferSlot>>>> = Mutex::new(None);

/// URL, отклонённые в `on_download` или отменённые по лимиту размера: когда wry
/// следом присылает `DownloadEvent::Finished { success: false }`, мы не воруем слот
/// живой загрузки того же URL и не пишем мусорную ошибку в реестр (W15-08).
static REJECTED_TRANSFERS: Mutex<Option<HashMap<String, Vec<Instant>>>> = Mutex::new(None);

fn transfers() -> MutexGuard<'static, Option<HashMap<String, Vec<TransferSlot>>>> {
    ACTIVE_TRANSFERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn rejected() -> MutexGuard<'static, Option<HashMap<String, Vec<Instant>>>> {
    REJECTED_TRANSFERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Текущая эпоха сессии загрузок (W15-09).
pub(crate) fn session_epoch() -> u64 {
    DOWNLOAD_SESSION_EPOCH.load(Ordering::Acquire)
}

/// Сброс активных загрузок при выходе или смене сервера (W15-09):
/// инкрементирует эпоху и очищает очереди, отсекая in-flight `notify_finished`.
pub(crate) fn reset_session() {
    DOWNLOAD_SESSION_EPOCH.fetch_add(1, Ordering::AcqRel);
    if let Some(map) = transfers().as_mut() {
        map.clear();
    }
    if let Some(map) = rejected().as_mut() {
        map.clear();
    }
}

/// Пометить URL как отклонённый в `on_download` / `download_progress`, чтобы последующий
/// `DownloadEvent::Finished { success: false }` не трогал живые слоты и `downloads.json`.
pub(crate) fn mark_rejected(url: &str) {
    let mut guard = rejected();
    let map = guard.get_or_insert_with(HashMap::new);
    let now = Instant::now();
    map.retain(|_, list| {
        list.retain(|ts| now.saturating_duration_since(*ts) < REJECTED_TTL);
        !list.is_empty()
    });
    map.entry(url.to_string()).or_default().push(now);
}

fn consume_rejected(url: &str) -> bool {
    let mut guard = rejected();
    let Some(map) = guard.as_mut() else {
        return false;
    };
    let now = Instant::now();
    if let Some(list) = map.get_mut(url) {
        list.retain(|ts| now.saturating_duration_since(*ts) < REJECTED_TTL);
        if !list.is_empty() {
            list.remove(0);
            if list.is_empty() {
                map.remove(url);
            }
            return true;
        }
        map.remove(url);
    }
    false
}

fn prune_stale(map: &mut HashMap<String, Vec<TransferSlot>>) {
    let now = Instant::now();
    map.retain(|_, queue| {
        queue.retain(|slot| now.saturating_duration_since(slot.started) < TRANSFER_TTL);
        !queue.is_empty()
    });
}

/// Проверяет, не достигнут ли лимит одновременно активных загрузок (W15-08).
pub(crate) fn can_start_download() -> bool {
    let mut guard = transfers();
    let Some(map) = guard.as_mut() else {
        return true;
    };
    prune_stale(map);
    let total: usize = map.values().map(Vec::len).sum();
    total < MAX_CONCURRENT_DOWNLOADS
}

/// Чистая проверка разрешённости URL загрузки относительно `portal_root` (W15-08):
/// разрешены только `http(s)` с тем же origin, `blob:` того же origin и
/// `data:image/png;base64,` в пределах лимита длины.
pub(crate) fn is_download_url_allowed_for_root(portal_root: Option<&str>, url: &Url) -> bool {
    let Some(root) = portal_root else {
        return false;
    };
    let Ok(root_url) = Url::parse(root) else {
        return false;
    };
    let same_origin = |candidate: &Url| {
        candidate.scheme() == root_url.scheme()
            && candidate.host_str() == root_url.host_str()
            && candidate.port_or_known_default() == root_url.port_or_known_default()
    };
    match url.scheme() {
        "http" | "https" => same_origin(url),
        "blob" => {
            let inner = url.as_str().strip_prefix("blob:").unwrap_or("");
            Url::parse(inner).is_ok_and(|parsed| same_origin(&parsed))
        }
        "data" => {
            let raw = url.as_str();
            raw.len() <= MAX_DATA_URL_LEN && raw.starts_with("data:image/png;base64,")
        }
        _ => false,
    }
}

/// Проверяет разрешённость URL загрузки для текущего подключённого портала (W15-08).
pub(crate) fn is_download_url_allowed(app: &AppHandle, url: &Url) -> bool {
    let root = portal::portal_root(app);
    is_download_url_allowed_for_root(root.as_deref(), url)
}

/// Зарегистрировать старт загрузки и вернуть её свежий UUID.
fn register_transfer(url: &str) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let epoch = session_epoch();
    let mut guard = transfers();
    let map = guard.get_or_insert_with(HashMap::new);
    prune_stale(map);
    map.entry(url.to_string()).or_default().push(TransferSlot {
        id: id.clone(),
        started: Instant::now(),
        epoch,
    });
    id
}

/// Найти UUID активной загрузки по URL (для `download_progress.rs`).
pub(crate) fn active_transfer_id(url: &str) -> Option<String> {
    let guard = transfers();
    guard.as_ref()?.get(url)?.last().map(|s| s.id.clone())
}

/// Забрать `(id, epoch)` зарегистрированной загрузки (FIFO); `None` — загрузка не
/// регистрировалась или была сброшена при `reset_session()`.
fn take_transfer(url: &str) -> Option<(String, u64)> {
    let mut guard = transfers();
    let map = guard.as_mut()?;
    let queue = map.get_mut(url)?;
    if queue.is_empty() {
        map.remove(url);
        return None;
    }
    let slot = queue.remove(0);
    if queue.is_empty() {
        map.remove(url);
    }
    Some((slot.id, slot.epoch))
}

/// Освободить слот и завершить неуспехом загрузку, отменённую по превышению `MAX_DOWNLOAD_BYTES`
/// (идемпотентно относительно возможного последующего `DownloadEvent::Finished`, W15-08).
pub(crate) fn cancel_transfer(app: &AppHandle, url: &str) {
    let Some((id, epoch)) = take_transfer(url) else {
        return;
    };
    mark_rejected(url);
    if epoch != session_epoch() {
        return;
    }
    let file_name = Url::parse(url)
        .ok()
        .and_then(|u| url_file_name(&u))
        .unwrap_or_else(|| "Файл".into());
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        download_registry::record_finished_for_epoch(
            &app, epoch, id, &file_name, None, false, None,
        );
    });
}

/// Обрезать имя файла по числу символов (не байтов — не рвём кириллицу).
fn clamp_file_name(raw: &str) -> String {
    raw.chars().take(FILE_NAME_MAX_CHARS).collect()
}

/// Началась загрузка (#1069, #1358): регистрируем UUID и пушим порталу
/// `download-started`. Отдельных окон оболочка не создаёт — синхронный
/// обработчик wry безопасен и не ловит дедлок WebView2.
pub(crate) fn notify_started(app: &AppHandle, url: &Url, path: &Path) {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .or_else(|| url_file_name(url))
        .unwrap_or_else(|| "Файл".into());
    let file_name = clamp_file_name(&file_name);
    let id = register_transfer(url.as_str());
    bridge::push_to_portal(
        app,
        "download-started",
        &serde_json::json!({
            "id": id,
            "fileName": file_name,
        }),
    );
}

/// Сообщить о завершённой загрузке (#1038, #1358, W15-08, W15-09): игнорирует отклонённые
/// в `on_download` / `download_progress` загрузки и загрузки из прошлых сессий (`epoch`).
pub(crate) fn notify_finished(app: &AppHandle, url: &Url, path: Option<PathBuf>, success: bool) {
    if !success && consume_rejected(url.as_str()) {
        return;
    }
    let Some((id, epoch)) = take_transfer(url.as_str()) else {
        // Слот уже очищен при выходе/смене сервера или старт был отклонён — не пишем в реестр.
        return;
    };
    if epoch != session_epoch() {
        return;
    }
    let file_name = path
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .or_else(|| url_file_name(url))
        .unwrap_or_else(|| "Файл".into());
    let size_bytes = if success {
        path.as_ref()
            .and_then(|p| fs::metadata(p).ok())
            .filter(|m| m.is_file())
            .map(|m| m.len())
    } else {
        None
    };
    let path_str = path.as_ref().map(|p| p.to_string_lossy().into_owned());
    download_registry::record_finished_for_epoch(
        app, epoch, id, &file_name, path_str, success, size_bytes,
    );
}

/// Имя файла из URL — запасной вариант, если WebView2 не отдал путь
/// (успешная загрузка на Windows путь отдаёт всегда).
fn url_file_name(url: &Url) -> Option<String> {
    url.path_segments()?
        .next_back()
        .filter(|segment| !segment.is_empty())
        .map(str::to_string)
}

/// Проверить, что путь не содержит NTFS Alternate Data Stream (`:`) вне
/// префикса диска Windows (`C:\...`) и не содержит управляющих символов.
fn has_forbidden_path_chars(raw: &str) -> bool {
    if raw.is_empty()
        || raw
            .chars()
            .any(|c| c.is_control() || unc_paths::is_bidi_char(c))
    {
        return true;
    }
    // Пропускаем единственное двоеточие диска вида `C:\` или `C:/`.
    let bytes = raw.as_bytes();
    let rest = if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        &raw[2..]
    } else {
        raw
    };
    rest.contains(':')
}

/// Файл существует и лежит ВНУТРИ каталога загрузок. Канонизация снимает
/// симлинки: файл-симлинк наружу каталога отвергается. Блокируются не-UTF-8,
/// управляющие/BiDi-символы, хвостовые точки/пробелы и NTFS ADS (`:`).
/// Общий гвард команд реестра (`download_reveal` и `download_open`).
pub(crate) fn checked_file_in_dir(dir: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let Some(raw) = candidate.to_str() else {
        return Err("invalid_path".into());
    };
    if !candidate.is_absolute() || has_forbidden_path_chars(raw) {
        return Err("invalid_path".into());
    }
    let dir = dir
        .canonicalize()
        .map_err(|_| "no_downloads_dir".to_string())?;
    let file = candidate
        .canonicalize()
        .map_err(|_| "invalid_path".to_string())?;
    if !file.starts_with(&dir) || !file.is_file() {
        return Err("invalid_path".into());
    }
    for component in file.components() {
        if let std::path::Component::Normal(part) = component {
            let Some(seg) = part.to_str() else {
                return Err("invalid_path".into());
            };
            if seg.ends_with('.')
                || seg.ends_with(' ')
                || seg.contains(':')
                || seg
                    .chars()
                    .any(|c| c.is_control() || unc_paths::is_bidi_char(c))
            {
                return Err("invalid_path".into());
            }
        }
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// Временный каталог под тест: сносится на Drop, имя уникально процессом.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("nodus-downloads-{tag}-{}", std::process::id()));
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

    #[test]
    fn файл_внутри_загрузок_принимается() {
        let dir = TempDir::new("inside");
        let file = dir.0.join("Смета.xlsx");
        fs::write(&file, b"x").unwrap();
        let checked = checked_file_in_dir(&dir.0, &file).expect("файл внутри загрузок");
        assert_eq!(checked, file.canonicalize().unwrap());
    }

    #[test]
    fn файл_вне_загрузок_отвергается() {
        let downloads = TempDir::new("downloads");
        let elsewhere = TempDir::new("elsewhere");
        let file = elsewhere.0.join("secret.txt");
        fs::write(&file, b"x").unwrap();
        assert_eq!(
            checked_file_in_dir(&downloads.0, &file).unwrap_err(),
            "invalid_path"
        );
    }

    #[test]
    fn каталог_и_относительный_путь_отвергаются() {
        let dir = TempDir::new("relative");
        assert_eq!(
            checked_file_in_dir(&dir.0, Path::new("Смета.xlsx")).unwrap_err(),
            "invalid_path"
        );
        assert_eq!(
            checked_file_in_dir(&dir.0, &dir.0).unwrap_err(),
            "invalid_path"
        );
    }

    #[test]
    fn ntfs_ads_и_управляющие_символы_отвергаются() {
        let dir = TempDir::new("ads");
        let exe = dir.0.join("evil.exe");
        fs::write(&exe, b"mz").unwrap();
        let ads_path = PathBuf::from(format!("{}:Zone.Identifier", exe.display()));
        assert_eq!(
            checked_file_in_dir(&dir.0, &ads_path).unwrap_err(),
            "invalid_path"
        );
        let ctrl_path = PathBuf::from(format!("{}\\bad\0.pdf", dir.0.display()));
        assert_eq!(
            checked_file_in_dir(&dir.0, &ctrl_path).unwrap_err(),
            "invalid_path"
        );
        let bidi_path = PathBuf::from(format!("{}\\bad\u{202E}fdp.exe", dir.0.display()));
        assert_eq!(
            checked_file_in_dir(&dir.0, &bidi_path).unwrap_err(),
            "invalid_path"
        );
    }

    #[test]
    fn политика_origin_и_схем_загрузок_пропускает_только_портал() {
        let root = Some("https://portal.example.com");
        assert!(is_download_url_allowed_for_root(
            root,
            &Url::parse("https://portal.example.com/api/v1/files/1").unwrap()
        ));
        assert!(is_download_url_allowed_for_root(
            root,
            &Url::parse("blob:https://portal.example.com/550e8400-e29b-41d4-a716-446655440000")
                .unwrap()
        ));
        assert!(is_download_url_allowed_for_root(
            root,
            &Url::parse("data:image/png;base64,iVBORw0KGgo=").unwrap()
        ));
        for bad in [
            "https://evil.example.com/file.exe",
            "http://portal.example.com/file.pdf",
            "blob:https://evil.example.com/id",
            "data:text/html;base64,PHNjcmlwdD4=",
            "file:///C:/Windows/win.ini",
        ] {
            assert!(
                !is_download_url_allowed_for_root(root, &Url::parse(bad).unwrap()),
                "{bad}"
            );
        }
        assert!(!is_download_url_allowed_for_root(
            None,
            &Url::parse("https://portal.example.com/api/v1/files/1").unwrap()
        ));
    }

    #[test]
    fn связка_transfer_id_от_старта_до_финиша() {
        let url = "https://portal.local/files/unique-transfer-test.xlsx";
        let first = register_transfer(url);
        assert!(bridge::is_valid_conversation(&first));
        assert_eq!(active_transfer_id(url).as_deref(), Some(first.as_str()));
        let second = register_transfer(url);
        assert_ne!(first, second);
        assert_eq!(active_transfer_id(url).as_deref(), Some(second.as_str()));
        assert_eq!(
            take_transfer(url).map(|(id, _)| id).as_deref(),
            Some(first.as_str())
        );
        assert_eq!(
            take_transfer(url).map(|(id, _)| id).as_deref(),
            Some(second.as_str())
        );
        assert!(active_transfer_id(url).is_none());

        // Отклонённый URL поглощается consume_rejected и не трогает чужие слоты.
        let live = register_transfer(url);
        mark_rejected(url);
        assert!(consume_rejected(url));
        assert!(!consume_rejected(url));
        assert_eq!(
            take_transfer(url).map(|(id, _)| id).as_deref(),
            Some(live.as_str())
        );
    }
}
