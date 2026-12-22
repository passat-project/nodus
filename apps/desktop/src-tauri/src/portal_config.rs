//! Конфигурация адреса портала (`portal.json`) и правила выбора сервера при старте (#1503).
//!
//! Два источника адреса:
//! 1. `NODUS_PORTAL_URL` — адрес по умолчанию, зашитый при сборке релиза (CI env
//!    окружения `desktop-signing`, не хранится в публичном репозитории).
//! 2. `portal.json` в каталоге конфига приложения — сохранённый адрес.
//!
//! Приоритет при обычном старте:
//! - Явно выбранный пользователем вручную сервер (`manual: true`) имеет приоритет —
//!   кнопка «Сменить сервер» работает даже в корпоративной сборке с зашитым адресом.
//! - Старый `portal.json` без поля `manual` (`false`, оставшийся от ранних версий с
//!   устаревшим адресом) автоматически перекрывается зашитым `NODUS_PORTAL_URL`,
//!   поэтому обновление поверх старой установки исцеляет адрес без удаления данных.
//! - Если `NODUS_PORTAL_URL` не зашит (универсальная или beta-сборка), используется
//!   сохранённый `address` из `portal.json` вне зависимости от флага `manual`.

use std::fs;

use tauri::{AppHandle, Manager, Url};

/// Адрес портала по умолчанию, зашитый в сборку через CI env `NODUS_PORTAL_URL`.
const BAKED_PORTAL_URL: Option<&str> = option_env!("NODUS_PORTAL_URL");

/// Формат файла `portal.json`. Новые поля имеют `#[serde(default)]` для полной
/// обратной совместимости со старыми файлами вида `{ "address": "https://…" }`.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedPortalConfig {
    /// Нормализованный origin портала (`https://host[:port]`).
    #[serde(default)]
    pub(crate) address: Option<String>,
    /// Пользователь явно выбрал нестандартный сервер через форму ввода.
    #[serde(default)]
    pub(crate) manual: bool,
    /// Одноразовый маркер «после рестарта показать форму выбора без автоподключения».
    #[serde(default)]
    pub(crate) pending_change: bool,
}

/// Итог вычисления стартового состояния экрана подключения.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StartupResolution {
    /// Адрес для немедленного автоподключения (`None` — открыть форму ввода).
    pub(crate) auto_connect: Option<String>,
    /// Зашитый адрес по умолчанию (подсказка и кнопка возврата в форме).
    pub(crate) default_address: Option<String>,
    /// Последний сохранённый адрес (для удобства правки в форме).
    pub(crate) last_address: Option<String>,
    /// Нужно ли снять одноразовый маркер `pending_change` на диске.
    pub(crate) consume_pending_change: bool,
}

fn config_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("portal.json"))
}

/// Проверяет, разрешён ли локальный `http://` на loopback для текущей сборки
/// (debug-сборка или отдельный beta-идентификатор приложения).
pub(crate) fn allow_http_loopback(app: &AppHandle) -> bool {
    cfg!(debug_assertions) || app.config().identifier.ends_with(".beta")
}

/// Извлекает IP-адрес из `url.host_str()`, корректно снимая квадратные скобки IPv6 (`[::1]`).
fn parse_host_ip(host: &str) -> Option<std::net::IpAddr> {
    let bare = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    bare.parse::<std::net::IpAddr>().ok()
}

/// Является ли хост строгим loopback-адресом (`localhost`, `127.0.0.1`..`127.255.255.255`, `[::1]`).
fn is_loopback_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    parse_host_ip(host).is_some_and(|ip| ip.is_loopback())
}

/// Валидация и нормализация адреса портала с явной политикой `http://` на loopback:
/// - регистронезависимая схема `http://` / `https://` (без схемы — `https://`);
/// - в release `http://` запрещён; в dev/beta `http://` допустим только на loopback;
/// - запрещены userinfo, путь (кроме `/`), query, fragment, `tauri.localhost` и `*.localhost`.
pub fn normalize_address_with_policy(
    input: &str,
    allow_http_on_loopback: bool,
) -> Result<String, &'static str> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.contains('@') || trimmed.chars().any(char::is_whitespace) {
        return Err("invalid_address");
    }
    let lower_prefix = trimmed.get(..8).unwrap_or(trimmed).to_ascii_lowercase();
    let candidate = if lower_prefix.starts_with("http://") || lower_prefix.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains("://") {
        return Err("invalid_address");
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&candidate).map_err(|_| "invalid_address")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("invalid_address");
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || (url.path() != "/" && !url.path().is_empty())
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid_address");
    }
    let Some(host) = url.host_str() else {
        return Err("invalid_address");
    };
    if parse_host_ip(host).is_none() {
        let lower = host.to_ascii_lowercase();
        // Локальные поддомены `*.localhost` (включая `tauri.localhost`) не могут быть сервером портала.
        if lower.is_empty() || lower.ends_with(".localhost") {
            return Err("invalid_address");
        }
        if lower != "localhost" && !lower.contains('.') {
            return Err("invalid_address");
        }
    }
    if url.scheme() == "http" && (!allow_http_on_loopback || !is_loopback_host(&url)) {
        return Err("insecure_http");
    }
    Ok(url.origin().ascii_serialization())
}

/// Нормализованный зашитый адрес сборки с явной политикой `http://` на loopback.
pub(crate) fn baked_portal_url_with_policy(allow_http_on_loopback: bool) -> Option<String> {
    let raw = BAKED_PORTAL_URL?.trim();
    if raw.is_empty() {
        return None;
    }
    match normalize_address_with_policy(raw, allow_http_on_loopback) {
        Ok(root) => Some(root),
        Err(_) => {
            log::warn!("зашитый NODUS_PORTAL_URL невалиден, игнорируем: {raw}");
            None
        }
    }
}

/// Читает `portal.json` из каталога конфигурации приложения.
pub(crate) fn read_saved_config(app: &AppHandle) -> Option<SavedPortalConfig> {
    let file = config_file(app)?;
    let raw = fs::read_to_string(file).ok()?;
    serde_json::from_str::<SavedPortalConfig>(&raw).ok()
}

/// Записывает `portal.json` в каталог конфигурации приложения.
pub(crate) fn write_saved_config(app: &AppHandle, config: &SavedPortalConfig) {
    let Some(file) = config_file(app) else { return };
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(json) = serde_json::to_string(config) {
        let _ = fs::write(&file, json);
    }
}

/// Чистая функция выбора стартового адреса с явной политикой `http://` на loopback.
pub(crate) fn resolve_startup_with_policy(
    saved: Option<&SavedPortalConfig>,
    baked: Option<&str>,
    skip_auto_connect: bool,
    allow_http_on_loopback: bool,
) -> StartupResolution {
    let default_address = baked
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| normalize_address_with_policy(s, allow_http_on_loopback).ok());
    let saved_address = saved
        .and_then(|c| c.address.as_deref())
        .and_then(|s| normalize_address_with_policy(s, allow_http_on_loopback).ok());
    let pending_change = saved.is_some_and(|c| c.pending_change);
    let manual = saved.is_some_and(|c| c.manual);

    if skip_auto_connect || pending_change {
        return StartupResolution {
            auto_connect: None,
            default_address,
            last_address: saved_address,
            consume_pending_change: pending_change,
        };
    }

    let auto_connect = match (&default_address, &saved_address, manual) {
        // Пользователь явно выбрал сервер вручную — уважаем его выбор даже при зашитом URL.
        (_, Some(addr), true) => Some(addr.clone()),
        // Зашитый адрес сборки перекрывает отсутствие конфига, битый/пустой адрес и старый `portal.json` без `manual`.
        (Some(def), _, _) => Some(def.clone()),
        // Универсальная сборка без зашитого URL — берём сохранённый адрес как раньше.
        (None, Some(addr), false) => Some(addr.clone()),
        (None, None, _) => None,
    };

    StartupResolution {
        auto_connect,
        default_address,
        last_address: saved_address,
        consume_pending_change: false,
    }
}

/// Собирает конфиг для сохранения после ручного ввода адреса в форме с явной политикой `http://`.
pub(crate) fn config_for_submit_with_policy(
    root: &str,
    baked: Option<&str>,
    allow_http_on_loopback: bool,
) -> SavedPortalConfig {
    let baked_norm = baked
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| normalize_address_with_policy(s, allow_http_on_loopback).ok());
    let is_default = baked_norm.as_deref() == Some(root);
    SavedPortalConfig {
        address: Some(root.to_string()),
        manual: !is_default,
        pending_change: false,
    }
}

#[cfg(test)]
pub(crate) fn resolve_startup(
    saved: Option<&SavedPortalConfig>,
    baked: Option<&str>,
    skip_auto_connect: bool,
) -> StartupResolution {
    resolve_startup_with_policy(saved, baked, skip_auto_connect, cfg!(debug_assertions))
}

#[cfg(test)]
pub(crate) fn config_for_submit(root: &str, baked: Option<&str>) -> SavedPortalConfig {
    config_for_submit_with_policy(root, baked, cfg!(debug_assertions))
}

/// Собирает конфиг для рестарта при команде «Сменить сервер…» из открытого портала.
pub(crate) fn config_for_restart_change(last_address: Option<String>) -> SavedPortalConfig {
    SavedPortalConfig {
        address: last_address,
        manual: false,
        pending_change: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn первый_запуск_с_зашитым_адресом_подключается_автоматически() {
        let res = resolve_startup(None, Some("https://portal.example.com"), false);
        assert_eq!(
            res.auto_connect.as_deref(),
            Some("https://portal.example.com")
        );
        assert_eq!(
            res.default_address.as_deref(),
            Some("https://portal.example.com")
        );
        assert_eq!(res.last_address, None);
        assert!(!res.consume_pending_change);
    }

    #[test]
    fn старый_portal_json_без_manual_автоматически_мигрирует_на_зашитый_адрес() {
        let old: SavedPortalConfig =
            serde_json::from_str(r#"{"address":"https://old-tunnel.example.com"}"#).unwrap();
        assert!(!old.manual);
        assert!(!old.pending_change);

        let res = resolve_startup(Some(&old), Some("https://portal.example.com"), false);
        assert_eq!(
            res.auto_connect.as_deref(),
            Some("https://portal.example.com")
        );
        assert_eq!(
            res.last_address.as_deref(),
            Some("https://old-tunnel.example.com")
        );
    }

    #[test]
    fn ручной_выбор_сервера_переживает_перезапуск_даже_при_зашитом_адресе() {
        let cfg = config_for_submit(
            "https://staging.example.com",
            Some("https://portal.example.com"),
        );
        assert!(cfg.manual);
        assert!(!cfg.pending_change);

        let res = resolve_startup(Some(&cfg), Some("https://portal.example.com"), false);
        assert_eq!(
            res.auto_connect.as_deref(),
            Some("https://staging.example.com")
        );
        assert_eq!(
            res.default_address.as_deref(),
            Some("https://portal.example.com")
        );
    }

    #[test]
    fn выбор_сервера_по_умолчанию_снимает_флаг_manual() {
        let cfg = config_for_submit(
            "https://portal.example.com",
            Some("https://portal.example.com"),
        );
        assert!(!cfg.manual);
    }

    #[test]
    fn pending_change_после_рестарта_открывает_форму_без_автоподключения() {
        let cfg = config_for_restart_change(Some("https://portal.example.com".into()));
        let res = resolve_startup(Some(&cfg), Some("https://portal.example.com"), false);
        assert_eq!(res.auto_connect, None);
        assert_eq!(
            res.default_address.as_deref(),
            Some("https://portal.example.com")
        );
        assert_eq!(
            res.last_address.as_deref(),
            Some("https://portal.example.com")
        );
        assert!(res.consume_pending_change);
    }

    #[test]
    fn skip_auto_connect_в_памяти_держит_форму_открытой_при_повторном_опросе() {
        let res = resolve_startup(None, Some("https://portal.example.com"), true);
        assert_eq!(res.auto_connect, None);
        assert_eq!(
            res.default_address.as_deref(),
            Some("https://portal.example.com")
        );
        assert!(!res.consume_pending_change);
    }

    #[test]
    fn сборка_без_зашитого_адреса_работает_как_раньше() {
        let empty = resolve_startup(None, Some(""), false);
        assert_eq!(empty.auto_connect, None);
        assert_eq!(empty.default_address, None);

        let old: SavedPortalConfig =
            serde_json::from_str(r#"{"address":"http://127.0.0.1:4173"}"#).unwrap();
        let saved = resolve_startup(Some(&old), None, false);
        assert_eq!(saved.auto_connect.as_deref(), Some("http://127.0.0.1:4173"));
    }

    #[test]
    fn политика_http_и_нормализация_адреса_работают_строго() {
        // В release (allow_http_on_loopback = false) любой http:// запрещён.
        assert_eq!(
            normalize_address_with_policy("http://127.0.0.1:4173", false),
            Err("insecure_http")
        );
        assert_eq!(
            normalize_address_with_policy("http://portal.example.com", true),
            Err("insecure_http")
        );
        // В dev/beta loopback http:// допустим (включая IPv6 [::1] и регистр схемы HTTP://).
        assert_eq!(
            normalize_address_with_policy("HTTP://127.0.0.1:4173", true),
            Ok("http://127.0.0.1:4173".into())
        );
        assert_eq!(
            normalize_address_with_policy("http://[::1]:4173", true),
            Ok("http://[::1]:4173".into())
        );
        assert_eq!(
            normalize_address_with_policy("HTTPS://portal.example.com", false),
            Ok("https://portal.example.com".into())
        );
        // Поддомены *.localhost, tauri.localhost, notlocalhost и пути отклоняются.
        for bad in [
            "https://tauri.localhost",
            "https://evil.localhost",
            "https://notlocalhost",
            "https://portal.example.com/path",
            "https://user@portal.example.com",
            "ftp://portal.example.com",
        ] {
            assert_eq!(
                normalize_address_with_policy(bad, true),
                Err("invalid_address"),
                "{bad}"
            );
        }
    }
}
