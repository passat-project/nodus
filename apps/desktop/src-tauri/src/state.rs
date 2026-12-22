use std::sync::Mutex;

/// Фаза подключения к порталу — источник истины экрана «Адрес портала».
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    /// Адреса нет (первый запуск или после смены сервера).
    #[default]
    Idle,
    Connecting,
    /// Сервер не отвечает — офлайн-заглушка с повтором.
    Offline,
    /// Версия оболочки ниже minShellVersion сервера.
    NeedsUpdate,
    /// Портал подключён, главное окно навигировано на него.
    Ready,
}

/// Глобальное состояние оболочки. Mutex-внутренность: команды приходят из
/// разных потоков (IPC портала, IPC мини-UI, меню трея); лок не держится
/// через await (канон асинхронных команд).
#[derive(Default)]
pub struct ShellState {
    pub inner: Mutex<ShellInner>,
}

#[derive(Default)]
pub struct ShellInner {
    pub phase: Phase,
    /// Нормализованный origin портала (`https://host[:port]`): цель навигации,
    /// источник updater-эндпоинта и эталон для гварда навигации.
    pub portal_root: Option<String>,
    pub server_name: Option<String>,
    pub min_shell_version: Option<String>,
    /// Deep link, пришедший до готовности портала (холодный старт/офлайн):
    /// доставляется в веб-приложение по сигналу `shell_ready`.
    pub pending_deep_link: Option<String>,
    /// Последнее отправленное порталу состояние фокуса главного окна
    /// (`shell-focus`, #770): дедуп событий Focused/Resized — окно шлёт их
    /// сериями, а модель внимания хочет только переходы.
    pub shell_focused: Option<bool>,
    /// Одноразовый пропуск автоподключения на экране «Адрес портала» (#1503):
    /// выставляется командой «Сменить сервер» (в т.ч. после рестарта по маркеру
    /// `pendingChange`), чтобы зашитый `NODUS_PORTAL_URL` не перехватывал форму.
    pub skip_auto_connect: bool,
    /// Монотонный номер попытки подключения к порталу (#1503): защищает от
    /// гонки между in-flight `fetch_config().await` и командой «Сменить сервер» /
    /// новой попыткой подключения (устаревший ответ не выдаёт capability и не
    /// перезаписывает `ShellState`).
    pub connect_epoch: u64,
    /// Была ли уже выдана runtime-capability моста в этом процессе (#1503,
    /// ADR-0019): как только capability выдана, смена сервера обязана делать
    /// `app.restart()`, даже если окно ещё не завершило навигацию в `Phase::Ready`.
    pub capability_granted: bool,
    /// Прямоугольник видимого `ChatComposer` в CSS-px главного окна (#1502):
    /// `None` — активных полей ввода нет, попапы прижаты к низу монитора.
    pub popup_avoid_rect: Option<crate::bridge::PopupAvoidRect>,
    /// Последнее применённое состояние бейджа непрочитанных (#1425): кэшируется
    /// для переприменения при возврате окна из трея, получении фокуса, готовности
    /// портала и перезапуске панели задач Windows (`TaskbarCreated`).
    pub badge: Option<crate::badge::BadgeState>,
    /// Было ли главное окно свёрнуто в предыдущем событии `Resized` (#1425):
    /// позволяет переприменять оверлей панели задач ровно на выходе из minimize.
    pub was_minimized: bool,
    /// Публичный ключ Ed25519 сервера портала (получен Rust с `/api/v1/desktop/config`):
    /// используется для криптографической проверки снимка разрешённых файловых серверов.
    pub policy_public_key: Option<[u8; 32]>,
    /// Доверенный allowlist файловых серверов (`\\server\share`) текущей сессии,
    /// прошедший проверку Ed25519-подписи сервера (без доверия IPC-аргументам JS).
    pub file_servers_policy: Vec<String>,
    /// Момент выпуска последнего принятого снимка (unix sec) для защиты от отката.
    pub file_servers_policy_iat: u64,
    /// Срок истечения последнего принятого снимка (unix sec).
    pub file_servers_policy_exp: u64,
    /// Монотонная эпоха политики серверов (инкрементируется при сбросе сессии и смене сервера):
    /// отсекает in-flight `sync_file_servers_policy`, стартовавший до `clear_session_ui`/`change_server`.
    pub policy_epoch: u64,
}
