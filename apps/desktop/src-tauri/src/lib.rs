mod activity;
mod anchor;
mod autostart;
mod autostart_win;
mod badge;
mod bridge;
mod context_menu;
mod deep_link;
mod diagnostics;
mod diagnostics_win;
mod download_progress;
mod download_registry;
mod downloads;
mod fade;
mod fade_policy;
mod focus;
mod layout;
mod popup_animator;
mod popup_stack;
mod popups;
mod portal;
mod portal_config;
mod reanchor;
mod state;
mod system_presence;
mod taskbar_watch;
mod timer_widget;
mod tray_menu;
mod ui_watchdog;
mod unc_paths;
mod updates;
mod window_activation;
mod window_zorder;

use std::sync::Mutex;

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, Url, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_opener::OpenerExt;

use state::ShellState;

/// Аргументы браузерного процесса WebView2 — ОДНИ для всех окон (окна делят
/// data directory, разные аргументы = отказ создания окна). Заменяют дефолт
/// wry, но НЕ отключают SmartScreen (W15-07). HideCursorWhileTyping
/// (Chromium 152+, «скрывать указатель при вводе») в HWND-хостинге WebView2
/// гасит каретку при наборе (#309; WebView2Feedback #5687/#5708).
pub(crate) const WEBVIEW2_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,HideCursorWhileTyping --autoplay-policy=no-user-gesture-required";

/// DOM-id кнопки максимизации панели оболочки (ADR-0055): по нему snap-плагин
/// навешивает HTMAXBUTTON-оверлей. Одно имя для mini-UI и портала — контрактом
/// владеет web-сторона (панель рисует она), Rust только ссылается.
pub(crate) const SNAP_MAXIMIZE_BUTTON_ID: &str = "portal-window-maximize";

/// Что оболочка помнит между запусками (#722, ADR-0039): размер и позицию
/// обычного окна, maximized и fullscreen. Видимость НЕ восстанавливаем —
/// окно всегда показывается при старте (скрытость в трей не должна
/// пережить выход); декораций в состоянии нет — окно безрамочное
/// безусловно (ADR-0055). Дефолт первого запуска задаёт билдер окна
/// (1280×800 по центру, меню развёрнуто): без сохранённого состояния
/// плагин ничего не двигает.
const WINDOW_STATE_FLAGS: tauri_plugin_window_state::StateFlags =
    tauri_plugin_window_state::StateFlags::SIZE
        .union(tauri_plugin_window_state::StateFlags::POSITION)
        .union(tauri_plugin_window_state::StateFlags::MAXIMIZED)
        .union(tauri_plugin_window_state::StateFlags::FULLSCREEN);

/// Точка сборки оболочки (ADR-0019): тонкий клиент портала. Порядок плагинов:
/// single-instance первым (канон плагина); до старта ставим Rust panic hook
/// (#1577), чтобы любая паника гарантированно сбрасывалась в `nodus-desktop.log`.
pub fn run() {
    diagnostics::install_panic_hook();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Второй инстанс: пробрасываем deep link в живую оболочку;
            // дубли автозапуска (`--autostart`/`--restart`) поглощаем тихо,
            // чтобы не выдёргивать свёрнутое в трей окно поверх работы (#1493).
            if let Some(link) = argv.iter().find(|a| a.starts_with("nodus://")) {
                bridge::route_deep_link(app, link);
            } else if autostart::is_background_autostart_argv(&argv) {
                log::info!("второй инстанс автозапуска проигнорирован: оболочка уже работает");
            } else {
                show_main_for(app, "single_instance");
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        // JS-перехват `<a target="_blank">` выключен (#644): плагин глушил
        // клики — его `open_url` отклоняется ACL портала, и ошибка не видна.
        // Ссылки обрабатывает само приложение (use-link-interception) через
        // разрешённый мост open_external; новые окна — on_new_window ниже.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin({
            // В release ограничиваем шум и исключаем TRACE/DEBUG сторонних крейтов (W15-06).
            let builder = tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("nodus-desktop.log".into()),
                    }),
                ])
                // Активный файл ≤ 4 МБ + до 2 архивных (итого ≤ 12 МБ): при
                // ротации хвост перед сбоем сохраняется (#1577).
                .max_file_size(4_000_000)
                .rotation_strategy(RotationStrategy::KeepSome(2));
            #[cfg(not(debug_assertions))]
            let builder = builder
                .level(log::LevelFilter::Warn)
                .level_for("nodus_desktop_lib", log::LevelFilter::Info);
            #[cfg(debug_assertions)]
            let builder = builder
                .level(log::LevelFilter::Info)
                .level_for("nodus_desktop_lib", log::LevelFilter::Debug);
            builder.build()
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Состояние главного окна между запусками (#722, ADR-0039):
        // восстановление идёт на on_window_ready — до `show()` в
        // create_main_window (окно создаётся скрытым), поэтому мигания нет;
        // сохранение — на выходе приложения и по move/resize.
        //
        // Только `main`: лейблы попапов (`popup-N`, `hide-all`) переиспользуются
        // между запусками, а их геометрию считает раскладчик — восстановление
        // чужого окна ляжет поверх `reposition_all` (валидатор #722).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE_FLAGS)
                .with_filter(|label| label == "main")
                .build(),
        )
        // Буфер обмена (ADR-0055): rust-side write_text для команды моста
        // copy_text; JS-биндинги плагина не разрешены никакой capability —
        // веб-контент буфер не читает и не пишет в обход моста.
        .plugin(tauri_plugin_clipboard_manager::init())
        // Win11 Snap Layouts (ADR-0055): оверлей HTMAXBUTTON над кнопкой
        // максимизации панели. Кнопку рисует страница (mini-UI сейчас,
        // портал в следующих фазах) — id фиксирован контрактом панели;
        // правит `update_snap_bounds`/`detach_snap_bounds` скрипт инъекции
        // плагина (права — shell-ui локально, detach — runtime-capability
        // портала: навигация с экрана подключения гасит осиротевший оверлей).
        .plugin(
            tauri_plugin_snap_layout::init()
                .button_id(SNAP_MAXIMIZE_BUTTON_ID)
                .build(),
        )
        .manage(ShellState::default())
        .manage(Mutex::new(popups::PopupStack::default()))
        .setup(|app| {
            let handle = app.handle().clone();
            create_main_window(&handle)?;
            // Отслеживание TaskbarCreated (перезапуск explorer.exe) для восстановления
            // оверлей-бейджа панели задач (#1425).
            taskbar_watch::install(&handle);
            // Прогресс скачиваний (#1069, #1358): проценты из WebView2 для
            // единой веб-панели «Загрузки» — wry отдаёт только старт/финиш.
            download_progress::install(&handle);
            // Правый клик (#1131): из штатного меню WebView2 выкидывается
            // только «Направление письма» — подсказки орфографии остаются.
            // Веб глушит меню целиком лишь на оболочках без этого фильтра.
            context_menu::install(&handle);
            // Реестр загрузок (#1038, раздел 5): помнит последние 100 между
            // запусками; битый файл = пустой реестр (лог, не паника).
            download_registry::load_registry(&handle);
            let launch_mode = autostart::detect_launch_mode();
            log::info!(
                "старт оболочки v{} (режим: {})",
                handle.package_info().version,
                launch_mode
            );
            // Диагностика крашей и зависаний (#1577): маркер сессии, сводка
            // окружения, подписка WebView2 ProcessFailed и сторож UI-потока.
            diagnostics::record_session_start(&handle, launch_mode);
            diagnostics_win::install_main(&handle);
            ui_watchdog::start(handle.clone());
            autostart::reconcile_on_startup(&handle);
            tray_menu::setup(&handle)?;
            deep_link::setup(&handle)?;
            // Активность пользователя (клик/клавиша, без движения мыши) —
            // арбитр угасания попапов (#254, модель Telegram).
            activity::start();
            // Системная активность всего ПК (5 мин простоя) и блокировка экрана
            // (`Win+L`) — источник статуса «В сети / Отошёл» (#1316).
            system_presence::start(handle.clone());
            // Точка обновления в долгих сессиях: периодическая проверка
            // (стартовая и on_portal_ready уже позади, #263).
            updates::start_periodic_check(handle.clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Закрытие главного окна = скрыть в трей (соединение и состояние живут).
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let was_minimized = window.is_minimized().unwrap_or(false);
                let was_maximized = window.is_maximized().unwrap_or(false);
                // Нативное скрытие `ShowWindow(SW_HIDE)` вместо `window.hide()` (#1977):
                // обходим баг `tao 0.38.0` в `apply_diff` (снятие `WS_VISIBLE` через
                // `SetWindowLongW` + двойной показ при возврате развёрнутого окна из трея).
                window_activation::hide_main_to_tray(window);
                log::info!(
                    "main скрыт в трей (was_minimized={was_minimized} was_maximized={was_maximized})"
                );
                bridge::push_to_portal(
                    window.app_handle(),
                    "shell-visibility",
                    &serde_json::json!({ "visible": false }),
                );
                // Сразу сбрасываем кэш фокуса оболочки (#1516): при скрытии в трей
                // ОС может не доставить Focused(false), и тогда при следующем показе
                // дедупликация оставила бы залипший `shell_focused = Some(true)`.
                emit_shell_focus(window.app_handle(), false);
                // Главное окно ушло в трей — попапы мягко возвращаются к низу экрана (#1502).
                layout::reposition_for_avoid_change(window.app_handle());
            }
            // Плашка таймера (#1049): метка `popup-*`, но не личный стек —
            // своя уборка раньше общей ветки попапов.
            WindowEvent::Destroyed if window.label() == timer_widget::LABEL => {
                timer_widget::on_destroyed(window.app_handle());
            }
            WindowEvent::Destroyed if window.label().starts_with("popup-") => {
                popups::on_popup_destroyed(window.app_handle(), window.label());
            }
            // Фокус/свёрнутость главного окна (#770, ADR-0038): WebView2 может
            // считать вкладку видимой и сохранять hasFocus при minimize —
            // портал получает правду от оболочки. Свёрнутое окно = не фокус.
            WindowEvent::Focused(focused) if window.label() == "main" => {
                let minimized = window.is_minimized().unwrap_or(false);
                emit_shell_focus(window.app_handle(), *focused && !minimized);
                // Возврат фокуса после свёрнутости/трея — переприменяем оверлей (#1425).
                if *focused && !minimized {
                    badge::reapply(window.app_handle());
                }
                // Смена активного приложения: при возврате в Nodus с открытым чатом
                // попапы плавно поднимаются над компоузером, при уходе — опускаются (#1502).
                layout::reposition_for_avoid_change(window.app_handle());
            }
            WindowEvent::Resized(_) if window.label() == "main" => {
                let minimized = window.is_minimized().unwrap_or(false);
                let restored_from_minimize = {
                    let state = window.app_handle().state::<ShellState>();
                    let mut inner = state.inner.lock().expect("shell state");
                    let was = inner.was_minimized;
                    inner.was_minimized = minimized;
                    was && !minimized
                };
                emit_shell_focus(
                    window.app_handle(),
                    window.is_focused().unwrap_or(false) && !minimized,
                );
                if restored_from_minimize {
                    badge::reapply(window.app_handle());
                }
                layout::schedule_window_moved_reposition(window.app_handle());
            }
            WindowEvent::Moved(_) if window.label() == "main" => {
                layout::schedule_window_moved_reposition(window.app_handle());
            }
            // Хват плашки таймера (#1049): Moved-шлейф перетаскивания —
            // после затихания (debounce) окно примагничивается к ближайшему
            // разрешённому ребру/углу периметра.
            WindowEvent::Moved(_) if window.label() == timer_widget::LABEL => {
                timer_widget::on_moved(window.app_handle());
            }
            // Смена DPI монитора (W15-17): пересчитываем геометрию плашки таймера и стека попапов.
            WindowEvent::ScaleFactorChanged { .. }
                if window.label() == timer_widget::LABEL || window.label() == "main" =>
            {
                timer_widget::reposition(window.app_handle());
                layout::reposition_all(window.app_handle());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            portal::get_connection_state,
            portal::submit_portal_address,
            portal::retry_connection,
            portal::change_server,
            updates::run_updater,
            updates::get_update_state,
            updates::apply_update,
            bridge::notify_popup,
            bridge::log_popup_diagnostic,
            bridge::set_unread_badge,
            bridge::flash_taskbar,
            bridge::open_external,
            unc_paths::open_unc_path,
            unc_paths::reveal_unc_path,
            unc_paths::sync_file_servers_policy,
            bridge::clear_session_ui,
            bridge::dismiss_popups,
            bridge::set_popup_avoid_rect,
            bridge::set_ui_theme,
            bridge::get_ui_theme,
            bridge::get_shell_info,
            bridge::shell_ready,
            bridge::window_minimize,
            bridge::window_toggle_maximize,
            bridge::window_close,
            bridge::window_start_dragging,
            bridge::window_is_maximized,
            bridge::window_focus,
            bridge::copy_text,
            popups::popup_get_data,
            popups::popup_ready,
            popups::popup_close,
            popups::popup_set_expanded,
            popups::popup_set_height,
            popups::popup_set_hover,
            popups::popup_close_all,
            popups::popup_submit_reply,
            popups::popup_open,
            bridge::set_suppress_popups_on_busy,
            download_registry::downloads_list,
            download_registry::download_reveal,
            download_registry::download_open,
            download_registry::downloads_clear,
            timer_widget::set_timer_widget_state,
            timer_widget::timer_widget_set_size,
            timer_widget::timer_widget_drag_to,
            timer_widget::timer_widget_drag_end,
            timer_widget::timer_widget_action,
        ])
        .build(tauri::generate_context!())
        .expect("оболочка Nodus упала")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                ui_watchdog::stop();
                diagnostics::mark_clean_exit(app, "exit");
            }
        });
}

/// Главное окно: локальный мини-UI (экран подключения) с мостом и гвардом
/// навигации; портал подключается поверх через `navigate` (portal.rs).
fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let version = app.package_info().version.to_string();
    let nav_app = app.clone();
    let new_window_app = app.clone();
    let download_app = app.clone();
    let win =
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .title(display_name(app))
            .inner_size(1280.0, 800.0)
            // Snap Layouts: окно обязано влезать в четверть зоны снапа на
            // 1920-экранах (~960×540) — больше панели окна нет (безрамочность).
            .min_inner_size(640.0, 520.0)
            // Безрамочное окно (ADR-0055): строку панели рисует страница
            // (mini-UI/портал), кнопки окна — через мост.
            .decorations(false)
            .center()
            .visible(false)
            // HTML5 drag&drop файлов (#716): tauri по умолчанию подменяет
            // drop-обработчик WebView2 своим (DragDropEvent) — на Windows
            // нативные DOM-события дропа не приходят, и чат не принимает файл
            // из Проводника. Метод документирован ровно для этого
            // (tauri 2.12.1: WebviewWindowBuilder::disable_drag_drop_handler).
            .disable_drag_drop_handler()
            .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
            .initialization_script(bridge::initialization_script(&version))
            .on_navigation(move |url| navigation_allowed(&nav_app, url))
            // Страховка (#644): если ссылка всё же запросила новое окно
            // (правый клик «открыть в новом окне», библиотечный window.open) —
            // открываем системным приложением, окно WebView2 не создаём.
            .on_new_window(move |url, _features| {
                open_in_system(&new_window_app, &url);
                NewWindowResponse::Deny
            })
            // Скачивания (#647, #1358, W15-08): разрешаем только origin подключённого
            // портала, `blob:` того же origin и ограниченный `data:image/png;base64,`,
            // соблюдая лимит параллельных загрузок. Остальное отменяем (`return false`).
            .on_download(move |_webview, event| {
                match event {
                    tauri::webview::DownloadEvent::Requested { url, destination } => {
                        if !downloads::is_download_url_allowed(&download_app, &url)
                            || !downloads::can_start_download()
                        {
                            log::warn!("загрузка отклонена политикой origin/лимита");
                            downloads::mark_rejected(url.as_str());
                            return false;
                        }
                        downloads::notify_started(&download_app, &url, destination);
                    }
                    tauri::webview::DownloadEvent::Finished { url, path, success } => {
                        let app = download_app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            downloads::notify_finished(&app, &url, path, success);
                        });
                    }
                    _ => {}
                }
                true
            })
            .build()?;
    let _ = win.show();
    Ok(())
}

/// Открыть ссылку системным приложением: браузер (http/https), почта
/// (mailto), телефон (tel). Прочие схемы игнорируются — security-рамка
/// ADR-0019 (никаких file:// и произвольных протоколов).
fn open_in_system(app: &AppHandle, url: &Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        return;
    }
    if let Err(e) = app.opener().open_url(url.to_string(), None::<&str>) {
        log::warn!("ссылка не открыта: {e}");
    }
}

/// Локальный мини-UI оболочки на Windows (W15-04): строго `http://tauri.localhost`
/// без порта и без userinfo — wry перехватывает только этот локальный origin.
fn is_local_ui_url(url: &Url) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

/// Гвард навигации: локальный мини-UI разрешён только до перехода в `Phase::Ready`
/// (W15-04); origin портала — всегда; всё прочее уходит в системный браузер.
fn navigation_allowed(app: &AppHandle, url: &Url) -> bool {
    if is_local_ui_url(url) && !portal::is_ready(app) {
        return true;
    }
    // `file:` внешнему обработчику не отдаём (open_in_system пускает только
    // http/https/mailto/tel), mailto:/tel: — по-прежнему уходят в систему.
    if let Some(root) = portal::portal_root(app) {
        if let Ok(root_url) = Url::parse(&root) {
            let same_origin = url.scheme() == root_url.scheme()
                && url.host_str() == root_url.host_str()
                && url.port_or_known_default() == root_url.port_or_known_default();
            if same_origin {
                return true;
            }
        }
    }
    open_in_system(app, url);
    false
}

/// Имя приложения для видимых мест (заголовок окна, трей) — из `productName`
/// конфига Tauri, один источник правды. Бета-сборка (`tauri.beta.conf.json`)
/// называет себя «Nodus Beta» и живёт отдельной личностью приложения: свой
/// identifier → свой WebView2-профиль, свой конфиг портала, свой single-instance
/// (продуктовая оболочка продолжает работать рядом).
pub(crate) fn display_name(app: &AppHandle) -> String {
    app.config()
        .product_name
        .clone()
        .unwrap_or_else(|| "Nodus".into())
}

/// Показать главное окно с диагностической меткой причины (#1698):
/// атомарно на главном потоке отменяет сторожа фокуса попапов, выводит окно
/// из трея/свёрнутого состояния с сохранением `MAXIMIZED`, переводит его в
/// системный foreground и уведомляет портал.
pub(crate) fn show_main_for(app: &AppHandle, reason: &'static str) {
    window_activation::show_main(app, reason);
}

/// Поднять и активировать главное окно, а сразу следом на том же главном потоке
/// выполнить `after` (доставка `open-conversation` после `shell-focus`/`shell-visibility`, #1844).
pub(crate) fn show_main_then(
    app: &AppHandle,
    reason: &'static str,
    after: window_activation::AfterShowMain,
) {
    window_activation::show_main_then(app, reason, Some(after));
}

/// Показать главное окно (совместимая обёртка без явной причины).
pub fn show_main(app: &AppHandle) {
    show_main_for(app, "show_main");
}

/// Безусловная синхронизация видимости и фокуса главного окна при `shell_ready`
/// (#1516): после старта, F5 или перезагрузки портала в трее/свёрнутом состоянии
/// веб-стор внимания начинает с оптимистичных флагов, а кэш `shell_focused` мог
/// уже хранить `Some(false)` и не пропустить повторный переход.
pub fn sync_shell_attention(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = visible && win.is_focused().unwrap_or(false) && !minimized;
    {
        let state = app.state::<ShellState>();
        let mut inner = state.inner.lock().expect("shell state");
        inner.shell_focused = Some(focused);
    }
    bridge::push_to_portal(
        app,
        "shell-visibility",
        &serde_json::json!({ "visible": visible }),
    );
    bridge::push_to_portal(
        app,
        "shell-focus",
        &serde_json::json!({ "focused": focused }),
    );
}

/// Отправить модели внимания портала фокус главного окна (#770, ADR-0038):
/// только переходы (Focused/Resized приходят сериями), свёрнутое окно — не
/// фокус (WebView2 может сохранять `document.hasFocus` в minimize).
pub(crate) fn emit_shell_focus(app: &AppHandle, focused: bool) {
    let state = app.state::<ShellState>();
    let mut inner = state.inner.lock().expect("shell state");
    if inner.shell_focused == Some(focused) {
        return;
    }
    inner.shell_focused = Some(focused);
    drop(inner);
    bridge::push_to_portal(
        app,
        "shell-focus",
        &serde_json::json!({ "focused": focused }),
    );
}

#[cfg(test)]
mod navigation_tests {
    use super::is_local_ui_url;
    use tauri::Url;

    /// Таблица гварда навигации (#716, W15-04): на Windows локальный UI `wry` —
    /// строго `http://tauri.localhost` без порта и без userinfo.
    #[test]
    fn local_ui_url_checks_scheme_before_host() {
        let allowed = [
            "http://tauri.localhost/index.html",
            "http://tauri.localhost/",
        ];
        for raw in allowed {
            assert!(
                is_local_ui_url(&Url::parse(raw).unwrap()),
                "должен пройти: {raw}"
            );
        }
        let denied = [
            "https://tauri.localhost/index.html",
            "http://tauri.localhost:8443/index.html",
            "http://user@tauri.localhost/index.html",
            "tauri://tauri.localhost/index.html",
            "file://tauri.localhost/share/evil.html",
            "file:///C:/Windows/evil.html",
            "http://tauri.localhost.evil.com/",
            "https://example.com/",
            "data:text/html,<script>1</script>",
        ];
        for raw in denied {
            assert!(
                !is_local_ui_url(&Url::parse(raw).unwrap()),
                "должен отклониться: {raw}"
            );
        }
    }
}
