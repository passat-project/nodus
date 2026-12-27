//! Путь к файлу на сервере компании (#558, ADR-0029 Р11, W15-01, W15-02, W15-07):
//! «Открыть» и «Показать в папке» в десктоп-оболочке.
//!
//! Доверенный список разрешённых серверов (`\\server\share`) НЕ принимается
//! аргументом от веб-контента: Rust использует либо локальную политику
//! администратора из реестра Windows (`HKLM\SOFTWARE\Policies\Nodus\FileServers`),
//! либо криптографически подписанный сервером Nodus снимок (Ed25519 по ключу
//! `policyPublicKey`, полученному самим Rust с доверенного `portal_root`).
//!
//! Прямое открытие файла разрешено только для строгого белого списка безопасных
//! расширений (`SAFE_OPEN_EXTENSIONS`); остальные файлы, файлы без расширения,
//! с хвостовыми точками/пробелами или BiDi-символами переводятся в `reveal_only`.

use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::state::ShellState;

/// Потолок значения-пути — как лимит контракта `CUSTOM_FIELD_LIMITS.link`.
const MAX_PATH_LEN: usize = 2000;
/// Максимум записей в списке разрешённых файловых серверов (зеркало `FILE_SERVER_LIMITS.count`).
const MAX_SERVERS_COUNT: usize = 50;
/// Максимальный размер закодированного payload снимка политики.
const MAX_POLICY_PAYLOAD_LEN: usize = 32_768;

/// Строгий белый список расширений, разрешённых к прямому системному открытию
/// (W15-07, зеркало `packages/contracts/src/custom-fields/unc-path.ts`).
/// Все остальные форматы (включая активный веб, исполняемые, макросные Office,
/// архивы и файлы без расширения) доступны только через «Показать в папке».
const SAFE_OPEN_EXTENSIONS: &[&str] = &[
    // Документы без макросов и табличные/текстовые файлы
    "pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "txt", "csv", "md",
    // Растровые изображения (без активного SVG)
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif", "avif", "ico",
    // Аудио и видео
    "mp3", "wav", "ogg", "m4a", "flac", "aac", "mp4", "mov", "webm", "avi", "mkv",
    // Инженерные, чертёжные и BIM/CAD форматы проектной организации
    "dwg", "dxf", "rvt", "rfa", "rte", "ifc", "nwd", "nwc", "nwf", "pln", "pla", "cdw", "spw",
    "frw", "a3d", "m3d", "stp", "step", "igs", "iges", "3ds", "obj", "skp", "stl", "fbx", "las",
    "laz", "e57",
];

/// Подписанный сервером снимок разрешённых файловых серверов (Ed25519).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileServersPolicySnapshot {
    /// Сериализованный JSON-снапшот в base64url (`{ v, servers, iat, exp }`).
    pub payload: String,
    /// Ed25519-подпись поля `payload` в base64url.
    pub signature: String,
}

#[derive(Debug, Deserialize)]
struct PolicyPayload {
    v: u32,
    servers: Vec<String>,
    iat: u64,
    exp: u64,
}

/// Проверяет, является ли символ Unicode BiDi-управляющим (форматирование направления текста).
pub(crate) fn is_bidi_char(c: char) -> bool {
    matches!(
        c,
        '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

/// Проверяет, относится ли имя сервера к запрещённым локальным адресам (loopback / unspecified),
/// включая `*.ipv6-literal.net` и нестандартные числовые/сокращённые формы IPv4 (W15-01).
fn is_forbidden_local_server(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower == "ipv6-literal.net"
        || lower.ends_with(".ipv6-literal.net")
        || lower == "0.0.0.0"
        || lower == "::1"
        || lower == "::"
    {
        return true;
    }
    if let Ok(ip) = lower.parse::<Ipv4Addr>() {
        if ip.is_loopback() || ip.is_unspecified() {
            return true;
        }
    }
    // Нормализация WHATWG URL раскрывает нестандартные формы IPv4 (`127.1`, `2130706433`,
    // `0x7f000001`, `0177.0.0.1`, `0`) в канонический IP; нераспознанный хост отвергаем fail-closed.
    let Ok(parsed) = tauri::Url::parse(&format!("http://{lower}")) else {
        return true;
    };
    let Some(host) = parsed.host_str() else {
        return true;
    };
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return true;
    }
    let clean = host_lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&host_lower);
    if let Ok(ip) = clean.parse::<std::net::IpAddr>() {
        if ip.is_loopback() || ip.is_unspecified() {
            return true;
        }
    }
    false
}

/// Проверяет, является ли имя шары встроенной административной шарой Windows
/// (`A$`..`Z$`, `ADMIN$`, `IPC$`, `PRINT$`, `FAX$`).
fn is_admin_share(value: &str) -> bool {
    let upper = value.to_ascii_uppercase();
    if matches!(upper.as_str(), "ADMIN$" | "IPC$" | "PRINT$" | "FAX$") {
        return true;
    }
    let bytes = upper.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_uppercase() && bytes[1] == b'$'
}

fn valid_server(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 253 {
        return false;
    }
    let first = bytes[0] as char;
    let last = bytes[bytes.len() - 1] as char;
    if !first.is_ascii_alphanumeric() || !last.is_ascii_alphanumeric() {
        return false;
    }
    if is_forbidden_local_server(value) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'.' | b'-' | b'_'))
}

fn valid_share(value: &str) -> bool {
    if value.is_empty() || value.chars().count() > 80 || value == "." || value == ".." {
        return false;
    }
    if value.ends_with('.') || value.ends_with(' ') || is_admin_share(value) {
        return false;
    }
    value.chars().all(|c| {
        !c.is_control()
            && !is_bidi_char(c)
            && !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    })
}

fn is_device_name(segment: &str) -> bool {
    let base = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Единая проверка всех сегментов UNC-пути (`server`, `share`, подкаталоги и файл):
/// используется и для входной строки, и повторно после `canonicalize()` (W15-02).
fn validate_segments(segments: &[&str]) -> bool {
    if segments.len() < 2 {
        return false;
    }
    for segment in segments {
        if segment.is_empty()
            || *segment == "."
            || *segment == ".."
            || segment.ends_with('.')
            || segment.ends_with(' ')
            || is_device_name(segment)
            || segment.chars().any(|c| {
                c.is_control()
                    || is_bidi_char(c)
                    || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            })
        {
            return false;
        }
    }
    valid_server(segments[0]) && valid_share(segments[1])
}

/// Разбор разрешённой папки `\\server\share` (без хвоста пути).
fn parse_file_server(raw: &str) -> Option<(&str, &str)> {
    let value = raw.trim().trim_end_matches('\\');
    let rest = value.strip_prefix("\\\\")?;
    let mut parts = rest.split('\\');
    let server = parts.next()?;
    let share = parts.next()?;
    if parts.next().is_some() || !valid_server(server) || !valid_share(share) {
        return None;
    }
    Some((server, share))
}

fn path_key(server: &str, share: &str) -> String {
    format!("{}\\{}", server.to_lowercase(), share.to_lowercase())
}

/// Ключ `сервер\папка` из UNC-строки (`\\server\share[\…]`).
fn canonical_key(value: &str) -> Option<String> {
    let rest = value.strip_prefix("\\\\")?;
    let mut parts = rest.split('\\');
    let server = parts.next()?;
    let share = parts.next()?;
    if !valid_server(server) || !valid_share(share) {
        return None;
    }
    Some(path_key(server, share))
}

/// Проверка канонизированного UNC-пути после снятия `\\?\UNC\` (вынесено в чистую
/// функцию для unit-тестов без живой SMB-шары, W15-02).
fn validate_canonical_unc_str(raw: &str, expected_key: &str) -> Result<PathBuf, &'static str> {
    let normalized = if let Some(rest) = raw.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if raw.starts_with("\\\\?\\") || raw.starts_with("\\\\.\\") {
        return Err("path_not_allowed");
    } else if raw.starts_with("\\\\") {
        raw.to_string()
    } else {
        return Err("path_not_allowed");
    };
    let trimmed = normalized.trim_end_matches('\\');
    let Some(rest) = trimmed.strip_prefix("\\\\") else {
        return Err("path_not_allowed");
    };
    let segments: Vec<&str> = rest.split('\\').collect();
    if !validate_segments(&segments) {
        return Err("path_not_allowed");
    }
    if canonical_key(trimmed).as_deref() != Some(expected_key) {
        return Err("path_not_allowed");
    }
    Ok(PathBuf::from(trimmed))
}

/// Каноническая цель команды: `std::fs::canonicalize` снимает reparse-точки
/// (симлинк/junction) и пространство `\\?\UNC\`; после снятия префикса повторно
/// прогоняется полный валидатор сегментов и сверка с разрешённой папкой (W15-02).
fn canonical_unc_path(path: &Path, expected_key: &str) -> Result<PathBuf, &'static str> {
    let canonical = std::fs::canonicalize(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "not_found",
        _ => "path_unavailable",
    })?;
    let Some(raw) = canonical.to_str() else {
        return Err("path_not_allowed");
    };
    validate_canonical_unc_str(raw, expected_key)
}

/// Строгая проверка пути: грамматика + принадлежность доверенной разрешённой папке.
/// `Err` — стабильный код для веба (файл не найден проверяется отдельно).
fn validate_unc_path(raw: &str, servers: &[String]) -> Result<PathBuf, &'static str> {
    if servers.len() > MAX_SERVERS_COUNT || servers.iter().any(|s| s.chars().count() > 400) {
        return Err("invalid_path");
    }
    if raw.is_empty() || raw.chars().count() > MAX_PATH_LEN || raw.trim() != raw {
        return Err("invalid_path");
    }
    if raw.chars().any(|c| c.is_control() || is_bidi_char(c)) {
        return Err("invalid_path");
    }
    // Хвостовой разделитель — законная запись папки; открываем без него.
    let value = raw.trim_end_matches('\\');
    if value.len() <= 2 {
        return Err("invalid_path");
    }
    let Some(rest) = value.strip_prefix("\\\\") else {
        return Err("invalid_path");
    };
    // Пространство имён устройства (`\\?\`, `\\.\`) — не пользовательский путь.
    if rest.starts_with("?\\") || rest.starts_with(".\\") {
        return Err("invalid_path");
    }
    let segments: Vec<&str> = rest.split('\\').collect();
    if !validate_segments(&segments) {
        return Err("invalid_path");
    }
    let key = path_key(segments[0], segments[1]);
    let allowed = servers
        .iter()
        .filter_map(|value| parse_file_server(value))
        .any(|(allowed_server, allowed_share)| path_key(allowed_server, allowed_share) == key);
    if !allowed {
        return Err("server_not_allowed");
    }
    Ok(PathBuf::from(value))
}

/// Файл такого типа нельзя запускать напрямую — только показать в папке (W15-02, W15-07).
/// Политика allowlist-first: прямое открытие разрешено только для расширений из
/// `SAFE_OPEN_EXTENSIONS`. Fail-closed на не-UTF-8, пустые имена, `:`, хвостовые
/// `.`/` `, управляющие и BiDi-символы, а также файлы без расширения.
pub(crate) fn is_reveal_only(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return true;
    };
    if name.is_empty()
        || name.contains(':')
        || name.ends_with('.')
        || name.ends_with(' ')
        || name.chars().any(|c| c.is_control() || is_bidi_char(c))
    {
        return true;
    }
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return true;
    };
    if stem.is_empty() || extension.is_empty() {
        return true;
    }
    !SAFE_OPEN_EXTENSIONS
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(extension))
}

/// Проверяет, содержит ли сегмент Windows Shell Namespace Junction / CLSID-суффикс (`.{GUID}`).
fn has_clsid_suffix(segment: &str) -> bool {
    let Some((_, ext)) = segment.rsplit_once('.') else {
        return false;
    };
    ext.contains('{') || ext.contains('}')
}

/// Проверяет, встречается ли CLSID-суффикс (`.{GUID}`) в любом компоненте пути.
fn has_clsid_segment(path: &Path) -> bool {
    path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .map(has_clsid_suffix)
            .unwrap_or(true)
    })
}

/// Определяет, нужно ли блокировать прямое системное открытие UNC-пути (#1917):
/// fail-closed — прямое открытие без `SAFE_OPEN_EXTENSIONS` разрешено строго для подтверждённых
/// директорий (`is_dir == true`) без Windows Shell CLSID-суффиксов (`.{GUID}`).
/// Любые не-директории (файлы, специальные reparse points) проходят строгий allowlist `is_reveal_only`.
pub(crate) fn should_block_direct_open(path: &Path, is_dir: bool) -> bool {
    if has_clsid_segment(path) {
        return true;
    }
    !is_dir && is_reveal_only(path)
}

fn now_unix_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Проверяет Ed25519-подпись снимка файловых серверов, срок действия,
/// монотонность `iat` (защита от отката) и валидность каждой шары (W15-01).
fn verify_policy_snapshot(
    public_key: &[u8; 32],
    snapshot: &FileServersPolicySnapshot,
    now_sec: u64,
    min_iat: u64,
) -> Result<(Vec<String>, u64, u64), &'static str> {
    if snapshot.payload.is_empty() || snapshot.payload.len() > MAX_POLICY_PAYLOAD_LEN {
        return Err("invalid_policy");
    }
    let sig_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(snapshot.signature.trim())
        .map_err(|_| "invalid_policy")?;
    if sig_bytes.len() != 64 {
        return Err("invalid_policy");
    }
    UnparsedPublicKey::new(&ED25519, public_key)
        .verify(snapshot.payload.as_bytes(), &sig_bytes)
        .map_err(|_| "invalid_policy_signature")?;

    let payload_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(snapshot.payload.trim())
        .map_err(|_| "invalid_policy")?;
    let parsed: PolicyPayload =
        serde_json::from_slice(&payload_bytes).map_err(|_| "invalid_policy")?;
    if parsed.v != 1 || parsed.exp < now_sec || parsed.iat < min_iat {
        return Err("policy_expired");
    }
    if parsed.servers.len() > MAX_SERVERS_COUNT {
        return Err("invalid_policy");
    }
    let mut clean = Vec::with_capacity(parsed.servers.len());
    for raw in parsed.servers {
        if let Some((server, share)) = parse_file_server(&raw) {
            clean.push(format!("\\\\{server}\\{share}"));
        }
    }
    Ok((clean, parsed.iat, parsed.exp))
}

/// Читает локальную корпоративную политику файловых серверов из реестра Windows
/// (`HKLM\SOFTWARE\Policies\Nodus`, значение `FileServers`, REG_MULTI_SZ или REG_SZ).
/// При наличии GPO-политики она имеет приоритет как локально доверенный источник.
#[cfg(windows)]
fn read_gpo_file_servers() -> Option<Vec<String>> {
    use windows::core::w;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
        REG_MULTI_SZ, REG_SZ, REG_VALUE_TYPE,
    };

    let mut hkey = HKEY::default();
    let status = unsafe {
        RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\Policies\\Nodus"),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
    };
    if status.is_err() {
        return None;
    }

    let mut reg_type = REG_VALUE_TYPE::default();
    let mut byte_len: u32 = 0;
    let query_size = unsafe {
        RegQueryValueExW(
            hkey,
            w!("FileServers"),
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
    };
    if query_size.is_err() || byte_len == 0 || byte_len > 65_536 {
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        return None;
    }
    let mut buf = vec![0u8; byte_len as usize];
    let query_data = unsafe {
        RegQueryValueExW(
            hkey,
            w!("FileServers"),
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr()),
            Some(&mut byte_len),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if query_data.is_err() {
        return None;
    }

    let words: Vec<u16> = buf[..byte_len as usize]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|chunk| u16::from_le_bytes(*chunk))
        .collect();
    let raw_items: Vec<String> = if reg_type == REG_MULTI_SZ {
        words
            .split(|&w| w == 0)
            .filter(|slice| !slice.is_empty())
            .map(String::from_utf16_lossy)
            .collect()
    } else if reg_type == REG_SZ {
        let trimmed: Vec<u16> = words.into_iter().take_while(|&w| w != 0).collect();
        String::from_utf16_lossy(&trimmed)
            .split([';', '\n', '\r'])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    } else {
        return None;
    };

    let clean: Vec<String> = raw_items
        .into_iter()
        .take(MAX_SERVERS_COUNT)
        .filter_map(|item| {
            let (server, share) = parse_file_server(&item)?;
            Some(format!("\\\\{server}\\{share}"))
        })
        .collect();
    Some(clean)
}

#[cfg(not(windows))]
fn read_gpo_file_servers() -> Option<Vec<String>> {
    None
}

/// Возвращает актуальный доверенный allowlist файловых серверов:
/// 1) локальная GPO-политика реестра `HKLM\SOFTWARE\Policies\Nodus\FileServers` (если задана);
/// 2) иначе подписанный сервером снимок из `ShellState` (если не истёк).
fn resolve_trusted_servers(app: &AppHandle) -> Vec<String> {
    if let Some(gpo) = read_gpo_file_servers() {
        return gpo;
    }
    let state = app.state::<ShellState>();
    let inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    if inner.file_servers_policy_exp < now_unix_sec() {
        return Vec::new();
    }
    inner.file_servers_policy.clone()
}

/// Синхронизировать подписанный сервером снимок разрешённых файловых серверов (W15-01).
#[tauri::command]
pub fn sync_file_servers_policy(
    app: AppHandle,
    snapshot: FileServersPolicySnapshot,
) -> Result<(), String> {
    let (public_key, min_iat, epoch) = {
        let state = app.state::<ShellState>();
        let inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(pk) = inner.policy_public_key else {
            return Err("policy_key_missing".into());
        };
        (pk, inner.file_servers_policy_iat, inner.policy_epoch)
    };
    let (servers, iat, exp) =
        verify_policy_snapshot(&public_key, &snapshot, now_unix_sec(), min_iat)
            .map_err(|code| code.to_string())?;
    let state = app.state::<ShellState>();
    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    // Повторная проверка под тем же локом закрывает TOCTOU между параллельными sync / clear_session_ui.
    if inner.policy_public_key != Some(public_key)
        || inner.policy_epoch != epoch
        || iat < inner.file_servers_policy_iat
    {
        return Err("policy_stale".into());
    }
    inner.file_servers_policy = servers;
    inner.file_servers_policy_iat = iat;
    inner.file_servers_policy_exp = exp;
    Ok(())
}

async fn run_command(app: AppHandle, raw: String, open: bool) -> Result<(), String> {
    let servers = resolve_trusted_servers(&app);
    // Сеть/проводник — блокирующие вызовы: не держим async-поток Tauri.
    tauri::async_runtime::spawn_blocking(move || {
        let path = validate_unc_path(&raw, &servers).map_err(|code| code.to_string())?;
        let key =
            canonical_key(path.to_string_lossy().as_ref()).ok_or("invalid_path".to_string())?;
        let path = canonical_unc_path(&path, &key).map_err(|code| code.to_string())?;
        match std::fs::metadata(&path) {
            Ok(meta) => {
                if open && should_block_direct_open(&path, meta.is_dir()) {
                    return Err("reveal_only".into());
                }
                if open {
                    app.opener()
                        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
                        .map_err(|_| "open_failed".to_string())
                } else {
                    app.opener()
                        .reveal_item_in_dir(&path)
                        .map_err(|_| "reveal_failed".to_string())
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err("not_found".into()),
            Err(_) => Err("path_unavailable".into()),
        }
    })
    .await
    .map_err(|_| "internal_error".to_string())?
}

/// Открыть файл с разрешённого файлового сервера системным приложением (W15-01: без `servers` от JS).
#[tauri::command]
pub async fn open_unc_path(app: AppHandle, path: String) -> Result<(), String> {
    run_command(app, path, true).await
}

/// Показать файл в проводнике с выделением (W15-01: без `servers` от JS).
#[tauri::command]
pub async fn reveal_unc_path(app: AppHandle, path: String) -> Result<(), String> {
    run_command(app, path, false).await
}

#[cfg(test)]
mod tests {
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    use super::*;

    fn servers() -> Vec<String> {
        vec!["\\\\FS01\\Projects".into()]
    }

    #[test]
    fn accepts_file_inside_allowed_share() {
        let path = "\\\\FS01\\Projects\\Дом 12\\план.pdf";
        expect_ok(path);
        // Регистр сервера и папки не важен (Windows).
        expect_ok("\\\\fs01\\projects\\план.pdf");
        // Хвостовой разделитель — законная запись папки.
        expect_ok("\\\\FS01\\Projects\\Дом 12\\");
    }

    fn expect_ok(path: &str) {
        let result = validate_unc_path(path, &servers());
        assert!(result.is_ok(), "{path}: {result:?}");
    }

    #[test]
    fn rejects_foreign_share() {
        for path in ["\\\\FS02\\Projects\\план.pdf", "\\\\FS01\\Secret\\план.pdf"] {
            assert_eq!(
                validate_unc_path(path, &servers()),
                Err("server_not_allowed"),
                "{path}"
            );
        }
    }

    #[test]
    fn rejects_loopback_and_admin_shares() {
        for server_share in [
            "\\\\localhost\\Projects",
            "\\\\sub.localhost\\Projects",
            "\\\\127.0.0.1\\Projects",
            "\\\\127.1\\Projects",
            "\\\\2130706433\\Projects",
            "\\\\0x7f000001\\Projects",
            "\\\\0177.0.0.1\\Projects",
            "\\\\0\\Projects",
            "\\\\0.0.0.0\\Projects",
            "\\\\0--1.ipv6-literal.net\\Projects",
            "\\\\0-0-0-0-0-0-0-1.ipv6-literal.net\\Projects",
            "\\\\FS01\\C$",
            "\\\\FS01\\ADMIN$",
            "\\\\FS01\\IPC$",
            "\\\\FS01\\PRINT$",
        ] {
            assert!(parse_file_server(server_share).is_none(), "{server_share}");
            let full = format!("{server_share}\\doc.pdf");
            assert_eq!(
                validate_unc_path(&full, &[server_share.into()]),
                Err("invalid_path"),
                "{full}"
            );
        }
    }

    #[test]
    fn rejects_bad_grammar_and_bidi() {
        for path in [
            "https://example.com/план.pdf",
            "\\\\FS01\\Projects\\..\\Secret\\план.pdf",
            "\\\\FS01\\Projects\\.\\.hidden.pdf",
            "\\\\FS01\\Projects\\план\u{0}.pdf",
            "\\\\FS01\\Projects\\план\u{202E}fdp.exe",
            "\\\\FS01\\Projects\\CON.txt",
            "\\\\FS01\\Projects\\CON .txt",
            "\\\\FS01\\Projects\\COM1\\план.pdf",
            "\\\\FS01\\Projects\\план.pdf ",
            "\\\\FS01\\Projects\\план.pdf.",
            "\\\\?\\UNC\\FS01\\Projects\\план.pdf",
            "\\\\.\\FS01\\Projects\\план.pdf",
            "//FS01/Projects/план.pdf",
        ] {
            assert_eq!(
                validate_unc_path(path, &servers()),
                Err("invalid_path"),
                "{path}"
            );
        }
    }

    #[test]
    fn canonical_unc_revalidates_segments_after_stripping_verbatim() {
        assert_eq!(
            validate_canonical_unc_str(r"\\?\UNC\FS01\Projects\doc.pdf", "fs01\\projects"),
            Ok(PathBuf::from(r"\\FS01\Projects\doc.pdf"))
        );
        // Хвостовые точки/пробелы, BiDi и имена устройств после canonicalize отклоняются.
        for bad in [
            r"\\?\UNC\FS01\Projects\file.pdf.",
            r"\\?\UNC\FS01\Projects\file.pdf ",
            "\\\\?\\UNC\\FS01\\Projects\\doc\u{202E}fdp.exe",
            r"\\?\UNC\FS01\Projects\CON .txt",
            r"\\?\UNC\FS02\Projects\doc.pdf",
        ] {
            assert_eq!(
                validate_canonical_unc_str(bad, "fs01\\projects"),
                Err("path_not_allowed"),
                "{bad}"
            );
        }
    }

    #[test]
    fn empty_allowlist_opens_nothing() {
        assert_eq!(
            validate_unc_path("\\\\FS01\\Projects\\план.pdf", &[]),
            Err("server_not_allowed")
        );
        assert_eq!(
            validate_unc_path("\\\\FS01\\Projects\\план.pdf", &["\\\\FS01".into()]),
            Err("server_not_allowed")
        );
    }

    #[test]
    fn allowlist_is_bounded() {
        let too_many = vec!["\\\\FS01\\Projects".to_string(); 51];
        assert_eq!(
            validate_unc_path("\\\\FS01\\Projects\\план.pdf", &too_many),
            Err("invalid_path")
        );
    }

    #[test]
    fn canonical_key_is_unc_only() {
        assert_eq!(
            canonical_key("\\\\FS01\\Projects\\Дом 12\\план.pdf").as_deref(),
            Some("fs01\\projects")
        );
        assert_eq!(canonical_key("\\\\?\\UNC\\FS01\\Projects\\план.pdf"), None);
        assert_eq!(canonical_key("C:\\Projects\\план.pdf"), None);
    }

    #[test]
    fn share_length_is_counted_in_chars() {
        assert!(valid_share("Общая папка отдела проектирования и изысканий"));
    }

    #[test]
    fn reveal_only_enforces_strict_allowlist() {
        for name in [
            "setup.exe",
            "run.BAT",
            "script.ps1",
            "link.lnk",
            "site.url",
            "installer.msi",
            "macro.vbs",
            "book.xlsm",
            "letter.docm",
            "script.py",
            "server.rdp",
            "page.html",
            "vector.svg",
            "script.sh",
            "note.one",
            "legacy.doc",
            "archive.zip",
            "без-точки",
            "doc.pdf.",
            "doc.pdf ",
            "doc\u{202E}fdp.exe",
            "evil.exe:Zone.Identifier",
            "doc.pdf:hidden",
        ] {
            assert!(is_reveal_only(Path::new(name)), "{name}");
        }
        assert!(is_reveal_only(Path::new("")));
        for name in [
            "план.pdf",
            "смета.xlsx",
            "письмо.docx",
            "чертёж.dwg",
            "модель.rvt",
            "фото.png",
        ] {
            assert!(!is_reveal_only(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn unc_subfolders_open_directly_while_files_without_safe_ext_stay_reveal_only() {
        // Сетевые подпапки (`is_dir == true`) открываются в Проводнике напрямую (#1917).
        for folder in [
            "\\\\FS01\\Projects\\2026\\Объект А",
            "\\\\FS01\\Projects\\2026\\Объект А\\",
            "\\\\FS01\\Projects\\archive.v1.2",
        ] {
            expect_ok(folder);
            assert!(
                !should_block_direct_open(Path::new(folder), true),
                "folder should open directly: {folder}"
            );
        }
        // Fail-closed: любая не-директория (`is_dir == false`, вкл. файл или reparse point)
        // без безопасного расширения переводится в reveal_only.
        assert!(should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\2026\\Объект А"),
            false
        ));
        assert!(should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\script.bat"),
            false
        ));
        assert!(should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\archive.v1.2"),
            false
        ));
        assert!(!should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\file.pdf"),
            false
        ));
        // Windows Shell Namespace Junction / CLSID (`.{GUID}`) блокируется даже для директорий.
        assert!(should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\Отчёт.{0AFACED1-E828-11D1-9187-B532F1E9575D}"),
            true
        ));
        assert!(should_block_direct_open(
            Path::new("\\\\FS01\\Projects\\Evil.{0AFACED1-E828-11D1-9187-B532F1E9575D}\\plan.pdf"),
            false
        ));
    }

    #[test]
    fn policy_snapshot_verifies_ed25519_and_rejects_tampering_or_rollback() {
        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let pub_key: [u8; 32] = pair.public_key().as_ref().try_into().unwrap();

        let make = |servers: &[&str], iat: u64, exp: u64| {
            let json = serde_json::json!({ "v": 1, "servers": servers, "iat": iat, "exp": exp })
                .to_string();
            let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json.as_bytes());
            let sig = pair.sign(payload.as_bytes());
            let signature = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sig.as_ref());
            FileServersPolicySnapshot { payload, signature }
        };

        let ok = make(&["\\\\FS01\\Projects", "\\\\127.0.0.1\\C$"], 200, 500);
        let (servers, iat, exp) = verify_policy_snapshot(&pub_key, &ok, 300, 100).unwrap();
        assert_eq!(servers, vec!["\\\\FS01\\Projects".to_string()]);
        assert_eq!(iat, 200);
        assert_eq!(exp, 500);

        // Откат на более старый iat отклоняется.
        let older = make(&["\\\\FS01\\Projects"], 150, 500);
        assert_eq!(
            verify_policy_snapshot(&pub_key, &older, 300, 200),
            Err("policy_expired")
        );

        // Истёкший снимок отклоняется.
        assert_eq!(
            verify_policy_snapshot(&pub_key, &ok, 501, 0),
            Err("policy_expired")
        );

        // Подмена payload с чужой подписью отклоняется.
        let mut tampered = ok.clone();
        tampered.payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"v":1,"servers":["\\\\EVIL\\Share"],"iat":999,"exp":9999}"#);
        assert_eq!(
            verify_policy_snapshot(&pub_key, &tampered, 300, 0),
            Err("invalid_policy_signature")
        );
    }
}
