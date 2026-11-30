use tauri::AppHandle;
use tauri::Url;
use tauri_plugin_deep_link::DeepLinkExt;

/// Разобранный deep link приложения (`nodus://…`).
#[derive(Debug, PartialEq)]
pub enum PortalLink {
    /// `nodus://chat/<uuid>` — беседа (клик по попапу, прежние ссылки).
    Conversation(String),
    /// `nodus://open?url=<адрес>` — ссылку на портал открыли в другой
    /// программе, и её передал браузер (#1126). Адресу не доверяем: пропускает
    /// только свой origin портала — [`open_url_target`].
    OpenUrl(String),
}

/// Предел сырого deep link и адреса в `nodus://open` (с запасом над
/// контрактом события `openUrlEventSchema`: маршрут ≤ 2048 символов).
const MAX_RAW_LEN: usize = 16_384;
const MAX_TARGET_LEN: usize = 4096;

/// Разбор `nodus://chat/<uuid>` и `nodus://open?url=…`. Чужая схема, пустой
/// идентификатор, адрес без параметра `url` — `None`.
pub fn parse(raw: &str) -> Option<PortalLink> {
    if raw.len() > MAX_RAW_LEN {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "nodus" {
        return None;
    }
    match url.host_str()? {
        "chat" => {
            let id = url.path().trim_start_matches('/').to_string();
            (!id.is_empty()).then_some(PortalLink::Conversation(id))
        }
        "open" => url
            .query_pairs()
            .find(|(key, _)| key == "url")
            .map(|(_, target)| PortalLink::OpenUrl(target.into_owned())),
        _ => None,
    }
}

/// Адрес из `nodus://open?url=…` → маршрут для портала (путь с запросом и
/// якорем). Пропускается только http(s)-адрес СВОЕГО портала: та же схема,
/// хост и порт, что у подключённого origin, без user-info и без `/api/`.
/// Остальное — `None`: ссылку составила чужая страница, а в окне с мостом
/// оболочки должен открываться только портал (security-рамка ADR-0019).
pub fn open_url_target(target: &str, portal_root: &str) -> Option<String> {
    if target.chars().count() > MAX_TARGET_LEN {
        return None;
    }
    let url = Url::parse(target).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let root = Url::parse(portal_root).ok()?;
    if url.scheme() != root.scheme()
        || url.host_str() != root.host_str()
        || url.port_or_known_default() != root.port_or_known_default()
    {
        return None;
    }
    let path = url.path();
    // `/api/` — граница сервера; `//` — scheme-relative запись чужого хоста.
    if path.starts_with("/api/") || path.starts_with("//") {
        return None;
    }
    let mut route = path.to_string();
    if let Some(query) = url.query() {
        route.push('?');
        route.push_str(query);
    }
    if let Some(fragment) = url.fragment() {
        route.push('#');
        route.push_str(fragment);
    }
    Some(route)
}

/// Схема deep link из конфига Tauri (`plugins.deep-link.desktop.schemes`).
/// `None` — регистрацию НЕ делаем: бета-сборка (`tauri.beta.conf.json`) не
/// должна перехватывать `nodus://` у установленной оболочки, а своей схемы ей
/// не нужно (маршрутизация в `bridge::route_deep_link` знает только `nodus://`).
/// Секции нет вовсе — канонический `nodus` (поведение продукта не меняется).
fn scheme_from_config(plugin: Option<&serde_json::Value>) -> Option<String> {
    let schemes = plugin
        .and_then(|value| value.get("desktop"))
        .and_then(|value| value.get("schemes"))
        .and_then(|value| value.as_array());
    match schemes {
        None => Some("nodus".to_string()),
        // Пустой список — явное «deep link не нужен».
        Some(list) if list.is_empty() => None,
        Some(list) => Some(
            list.first()
                .and_then(|scheme| scheme.as_str())
                .unwrap_or("nodus")
                .to_string(),
        ),
    }
}

fn configured_scheme(app: &AppHandle) -> Option<String> {
    scheme_from_config(app.config().plugins.0.get("deep-link"))
}

/// Схема deep link (плагин deep-link): холодный старт + регистрация схемы
/// в реестре (ремень+подтяжки для portable/dev-запусков; установщик тоже
/// регистрирует). Разбор и доставка — bridge::route_deep_link.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    match configured_scheme(app) {
        Some(scheme) => {
            if let Err(e) = app.deep_link().register(&scheme) {
                log::warn!("схема {scheme}:// не зарегистрирована: {e}");
            }
        }
        None => log::info!("схема deep link отключена конфигом (schemes: [])"),
    }
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            crate::bridge::route_deep_link(app, url.as_str());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{open_url_target, parse, scheme_from_config, PortalLink};
    use serde_json::json;

    const CONV: &str = "00000000-0000-4000-8000-0000000000c1";
    const ROOT: &str = "https://nodus.by";
    /// `handoffDeepLink` из browser-handoff.ts: адрес кодируется целиком.
    fn open_link(target: &str) -> String {
        format!("nodus://open?url={}", encode_uri_component(target))
    }
    /// Минимальный `encodeURIComponent` для теста.
    fn encode_uri_component(value: &str) -> String {
        let mut out = String::new();
        for byte in value.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                out.push(char::from(byte));
            } else {
                out.push_str(&format!("%{byte:02X}"));
            }
        }
        out
    }

    /// Формы `nodus://open`: адрес читается из параметра `url` percent-декодированным.
    #[test]
    fn open_link_carries_decoded_url() {
        let target = "https://nodus.by/chat/direct/00000000-0000-4000-8000-000000000001?message=25";
        assert_eq!(
            parse(&open_link(target)),
            Some(PortalLink::OpenUrl(target.into()))
        );
        // Дубликат параметра — берётся первый.
        assert_eq!(
            parse(&format!(
                "{}&url=https%3A%2F%2Fevil.example%2F",
                open_link(target)
            )),
            Some(PortalLink::OpenUrl(target.into()))
        );
    }

    /// Чужие схемы, хосты без обработчика, пустой идентификатор и `open` без
    /// адреса не маршрутизируются.
    #[test]
    fn foreign_and_empty_links_are_rejected() {
        assert_eq!(
            parse(&format!("nodus://chat/{CONV}")),
            Some(PortalLink::Conversation(CONV.into()))
        );
        for raw in [
            "https://nodus.by/chat/x",
            "nodus://chat/",
            "nodus://chat",
            "nodus://open",
            "nodus://open?uri=https%3A%2F%2Fnodus.by%2Ftasks",
            "nodus://unknown/abc",
            "",
            &"n".repeat(16_385),
        ] {
            assert_eq!(parse(raw), None, "{raw}");
        }
    }

    /// Свой origin — маршрут без origin: путь, запрос и якорь сохраняются.
    #[test]
    fn own_origin_becomes_route() {
        assert_eq!(
            open_url_target("https://nodus.by/", ROOT).as_deref(),
            Some("/")
        );
        assert_eq!(
            open_url_target("https://nodus.by/tasks/abc?cards=task:1&x=2#top", ROOT).as_deref(),
            Some("/tasks/abc?cards=task:1&x=2#top")
        );
        // Порт задан явно и совпадает с портом origin по умолчанию.
        assert_eq!(
            open_url_target("https://nodus.by:443/", ROOT).as_deref(),
            Some("/")
        );
        // Другой подключённый origin (песочница, локальная сеть).
        assert_eq!(
            open_url_target("http://192.168.1.5:3000/tasks", "http://192.168.1.5:3000").as_deref(),
            Some("/tasks")
        );
    }

    /// Чужой origin, подмены хоста, user-info, API и не-http схемы — отказ:
    /// ссылку составила чужая страница.
    #[test]
    fn foreign_targets_are_rejected() {
        for target in [
            "https://evil.example/tasks",
            "https://nodus.by.evil.example/tasks",
            "https://evil.example/?next=https://nodus.by",
            "http://nodus.by/tasks",
            "https://nodus.by:8443/tasks",
            "https://user@nodus.by/tasks",
            "https://user:pass@nodus.by/tasks",
            // Обратный слэш браузер читает как `/`: выходит `//evil.example`.
            "https://nodus.by/\\evil.example/",
            "/\\evil.example/",
            "//evil.example/",
            "https://nodus.by/api/v1/users",
            "https://nodus.by/api/",
            "https://nodus.by//evil.example/",
            "javascript:alert(1)",
            "file://nodus.by/etc/passwd",
            "nodus://open?url=https://nodus.by",
            "HTTPS://NODUS.BY/api/v1/x",
            "not a url",
            "https://nodus.by/\\api",
        ] {
            assert_eq!(open_url_target(target, ROOT), None, "{target}");
        }
    }

    /// Без origin портала (оболочка ещё не подключена) адрес не проходит.
    #[test]
    fn missing_portal_root_rejects() {
        assert_eq!(open_url_target("https://nodus.by/tasks", ""), None);
        assert_eq!(open_url_target("https://nodus.by/tasks", "мусор"), None);
    }

    /// Предел длины адреса — как у события моста (грузить в eval произвольную
    /// длину нельзя).
    #[test]
    fn oversized_target_is_rejected() {
        let base = "https://nodus.by/tasks?q=";
        assert!(
            open_url_target(&format!("{base}{}", "x".repeat(4096 - base.len())), ROOT).is_some()
        );
        assert_eq!(
            open_url_target(&format!("{base}{}", "x".repeat(4097 - base.len())), ROOT),
            None
        );
    }

    /// Схема берётся из конфига плагина: продукт — `nodus`; пустой список —
    /// отключение (бета не должна перехватывать `nodus://`); мусор в первом
    /// элементе — продуктовый фолбэк, чтобы опечатка не убивала deep link.
    #[test]
    fn схема_читается_из_конфига_плагина() {
        assert_eq!(
            scheme_from_config(Some(&json!({"desktop": {"schemes": ["nodus"]}}))).as_deref(),
            Some("nodus")
        );
        // Секции/ключей нет — поведение продукта по умолчанию.
        assert_eq!(scheme_from_config(None).as_deref(), Some("nodus"));
        assert_eq!(
            scheme_from_config(Some(&json!({}))).as_deref(),
            Some("nodus")
        );
        assert_eq!(
            scheme_from_config(Some(&json!({"desktop": {}}))).as_deref(),
            Some("nodus")
        );
        // Явное отключение — регистрацию не делаем (бета-сборка).
        assert_eq!(
            scheme_from_config(Some(&json!({"desktop": {"schemes": []}}))),
            None
        );
        // Мусор вместо схемы — фолбэк, а не тихое отключение.
        assert_eq!(
            scheme_from_config(Some(&json!({"desktop": {"schemes": [42]}}))).as_deref(),
            Some("nodus")
        );
    }
}
