//! Фильтр контекстного меню WebView2 (#1131).
//!
//! Из штатного меню правого клика удаляются пункты движка браузера —
//! «Направление письма», «Эмодзи», «Другие инструменты», «Проверить» и
//! «Импорт паролей» (решения владельца, #1131, #1679) — подсказки орфографии
//! (`spellcheck`, `spellcheck-…`), правка текста и буфер обмена остаются.
//! Официальный сценарий «Removing menu items from a default context menu»
//! (Microsoft Learn, Customize context menus in WebView2): правка коллекции
//! `MenuItems` в `ContextMenuRequested` без `Handled` — WebView2 показывает
//! дефолтное меню без удалённых пунктов.
//! Tauri 2 / wry своей настройки не дают (wry #30), поэтому нативный
//! обработчик — по образцу download_progress.rs (#1069).
//!
//! Опознание пунктов — по стабильным внутренним именам (не локализованным
//! подписям); безымянные пункты (WebView2 отдаёт «other» — WebView2Feedback
//! #4002 советует опознавать такие по commandId) ловятся по Chromium-командам
//! из chrome/app/chrome_command_ids.h:
//! - `IDC_WRITING_DIRECTION_MENU = 57328` (дети — 57311/41122/41123);
//! - `IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_IMPORT_PASSWORDS = 52999`.
//!
//! Фильтр ставится на главное вебвью (портал); мини-UI попапов — свои
//! поверхности без полей ввода сообщений. Веб глушит меню целиком только на
//! оболочках без этого фильтра (гейт по `shellVersion`, #1081/#1131).

use tauri::{AppHandle, Manager};
use webview2_com::{
    CoTaskMemPWSTR, ContextMenuRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ContextMenuItem, ICoreWebView2ContextMenuItemCollection,
        ICoreWebView2ContextMenuRequestedEventArgs, ICoreWebView2_11,
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
    },
};
use windows_core::{Interface, PWSTR};

/// Внутренние имена убираемых пунктов (зарегистрированы у Runtime;
/// `Label` локализован и ненадёжен). Безымянные варианты тех же команд
/// дополнительно ловятся по `REMOVED_COMMAND_IDS` ниже.
const REMOVED_ITEM_NAMES: &[&str] = &[
    "writingDirection",
    "emoji",
    "moreTools",
    "inspectElement",
    "importPasswords",
];

/// commandId Chromium из `chrome/app/chrome_command_ids.h` для пунктов,
/// которые Runtime отдаёт безымянными (`other` / пустое имя):
/// - `57328` — `IDC_WRITING_DIRECTION_MENU` (проба #1131);
/// - `52999` — `IDC_CONTENT_CONTEXT_AUTOFILL_FALLBACK_PASSWORDS_IMPORT_PASSWORDS` (#1679).
const REMOVED_COMMAND_IDS: &[i32] = &[57328, 52999];

/// Определяет, нужно ли убрать пункт из стандартного меню WebView2.
fn should_remove_item(name: &str, command_id: i32) -> bool {
    REMOVED_ITEM_NAMES.contains(&name) || REMOVED_COMMAND_IDS.contains(&command_id)
}

/// Повесить фильтр на главное окно. Ошибка (нет окна, старый Runtime без
/// `ICoreWebView2_11`) — лог без падения: меню остаётся полным, включая
/// «Направление письма» (известное ограничение старых Runtime — гейт веба
/// по версии оболочки его не закрывает; принято критерием приёмки #4
/// issue #1131).
pub(crate) fn install(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        log::warn!("context-menu: главного окна нет — фильтр не установлен");
        return;
    };
    let _ = win.with_webview(move |webview| {
        let result = unsafe { attach(&webview) };
        if let Err(error) = result {
            log::warn!("context-menu: фильтр не установлен: {error}");
        }
    });
}

/// Приватная часть установки (WebView2 COM, вызывается на потоке окна).
unsafe fn attach(webview: &tauri::webview::PlatformWebview) -> windows_core::Result<()> {
    let core = webview.controller().CoreWebView2()?;
    let core11: ICoreWebView2_11 = core.cast()?;
    let handler = ContextMenuRequestedEventHandler::create(Box::new(
        |_sender, args: Option<ICoreWebView2ContextMenuRequestedEventArgs>| {
            let Some(args) = args else {
                return Ok(());
            };
            remove_engine_items(&args);
            Ok(())
        },
    ));
    let mut token = 0i64;
    core11.add_ContextMenuRequested(&handler, &mut token)?;
    Ok(())
}

/// commandId пункта; -1 при отказе.
fn menu_item_command_id(item: &ICoreWebView2ContextMenuItem) -> i32 {
    let mut id = 0i32;
    if unsafe { item.CommandId(&mut id) }.is_err() {
        return -1;
    }
    id
}

/// Удалить пункты движка из коллекции. `Handled` не ставим — WebView2
/// показывает штатное меню без удалённых пунктов.
fn remove_engine_items(args: &ICoreWebView2ContextMenuRequestedEventArgs) {
    let Ok(items) = (unsafe { args.MenuItems() }) else {
        return;
    };
    let mut count = 0u32;
    if unsafe { items.Count(&mut count) }.is_err() {
        return;
    }
    // С конца: удаление сдвигает элементы после текущего индекса.
    for index in (0..count).rev() {
        let Ok(item) = (unsafe { items.GetValueAtIndex(index) }) else {
            continue;
        };
        let name = menu_item_name(&item);
        let command_id = menu_item_command_id(&item);
        if should_remove_item(&name, command_id) {
            let _ = unsafe { items.RemoveValueAtIndex(index) };
            log::debug!("context-menu: пункт удалён из меню (name={name}, cid={command_id})");
        }
    }
    drop_orphan_separators(&items);
}

/// Вид пункта; при отказе — COMMAND (0): такой пункт совпадением не считается.
fn menu_item_kind(item: &ICoreWebView2ContextMenuItem) -> COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND {
    let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND(0);
    if unsafe { item.Kind(&mut kind) }.is_err() {
        return COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND(0);
    }
    kind
}

/// Осиротевшие разделители после удаления пунктов: в начале меню, подряд
/// идущие и хвостовой — иначе внизу меню висит пустая линия (#1131,
/// замечание владельца).
fn drop_orphan_separators(items: &ICoreWebView2ContextMenuItemCollection) {
    let mut count = 0u32;
    if unsafe { items.Count(&mut count) }.is_err() {
        return;
    }
    let mut index = 0u32;
    let mut last_kept = 0i32;
    let mut have_kept = false;
    while index < count {
        let Ok(item) = (unsafe { items.GetValueAtIndex(index) }) else {
            break;
        };
        let kind = menu_item_kind(&item).0;
        if kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR.0
            && (!have_kept || last_kept == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR.0)
        {
            let _ = unsafe { items.RemoveValueAtIndex(index) };
            count -= 1;
            continue; // на этом месте теперь следующий пункт
        }
        last_kept = kind;
        have_kept = true;
        index += 1;
    }
    if have_kept {
        if let Ok(last) = unsafe { items.GetValueAtIndex(count - 1) } {
            if menu_item_kind(&last) == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR {
                let _ = unsafe { items.RemoveValueAtIndex(count - 1) };
            }
        }
    }
}

/// Стабильное имя пункта (не локализованная подпись); пустая строка, если
/// Runtime не отдал имя.
fn menu_item_name(item: &ICoreWebView2ContextMenuItem) -> String {
    let mut raw = PWSTR::null();
    if unsafe { item.Name(&mut raw) }.is_err() {
        return String::new();
    }
    CoTaskMemPWSTR::from(raw).to_string()
}

#[cfg(test)]
mod tests {
    use super::should_remove_item;

    #[test]
    fn removes_engine_and_import_passwords_items_by_name_or_command_id() {
        assert!(should_remove_item("writingDirection", 0));
        assert!(should_remove_item("emoji", 0));
        assert!(should_remove_item("moreTools", 0));
        assert!(should_remove_item("inspectElement", 0));
        assert!(should_remove_item("importPasswords", 0));
        // Безымянные пункты с Runtime-именем "other" ловятся по Chromium commandId.
        assert!(should_remove_item("other", 57328));
        assert!(should_remove_item("other", 52999));
        assert!(should_remove_item("", 52999));
    }

    #[test]
    fn preserves_spellcheck_and_editing_items() {
        assert!(!should_remove_item("spellcheck", 57329));
        assert!(!should_remove_item("copy", 50101));
        assert!(!should_remove_item("paste", 50102));
        assert!(!should_remove_item("cut", 50100));
        assert!(!should_remove_item("other", 12345));
    }
}
