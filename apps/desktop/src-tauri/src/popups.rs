use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, IsWindow, SetForegroundWindow, SetWindowLongPtrW,
    GWL_EXSTYLE,
};

use crate::activity;
use crate::bridge::{self, PopupPayload, PopupReply};
use crate::fade_policy::FadePolicy;

// >500 строк — обоснование (I5): «стек попапов» — одна когерентная
// ответственность (жизненный цикл окна: очередь/вытеснение/ready-gate
// показа, угасание, поле ответа, IPC мини-UI), ~95 строк — inline-тесты;
// разрез на файлы размазал бы мьютекс стека и инварианты once-показа.

/// Геометрия попапа (логические px). Ширина фиксирована дизайном; ВЫСОТА —
/// по факту контента: мини-UI измеряет карточку и сообщает её командой
/// `popup_set_height` (#406). Константы: стартовая высота скрытого окна до
/// измерения и границы валидации (защита от мусора в IPC).
/// Окно прозрачное — скругления несёт карточка; скролл запрещён в UI.
pub(crate) const POPUP_W: f64 = 360.0;
/// Стартовая высота скрытого окна (до `popup_set_height`): окно показывается
/// только после измерения и `popup_ready`, поэтому кадров «обрезано» нет.
pub(crate) const POPUP_H: f64 = 88.0;
pub(crate) const POPUP_MIN_H: f64 = 64.0;
pub(crate) const POPUP_MAX_H: f64 = 400.0;
pub(crate) const HIDE_ALL_H: f64 = 28.0;
pub(crate) const MARGIN: f64 = 14.0;
pub(crate) const GAP: f64 = 5.0;
/// Максимум в столбик (фидбек 08.10, модель Telegram: «не более трёх, каждое
/// следующее заменяет старейшее как очередь»).
pub(crate) const MAX_STACK: u32 = 3;
/// Метка окна «Скрыть все» над стеком (Telegram HideAllButton).
pub(crate) const HIDE_ALL_LABEL: &str = "popup-hide-all";
/// Сколько ждать `popup_ready` от мини-UI попапа до принудительного показа
/// (#305): окно показывается ТОЛЬКО после применения темы и первого кадра
/// (иначе прозрачное непрогретое окно composite-ится чёрным, а гонка каналов
/// темы успевала накинуть тёмные токены в светлой теме портала). Вебваlew
/// не поднялся за таймаут — показываем как есть: потерянное уведомление
/// хуже одного некрасивого кадра.
pub(crate) const READY_FALLBACK_MS: u64 = 1200;

pub(crate) struct ActivePopup {
    pub(crate) label: String,
    pub(crate) slot: u32,
    /// Монотонный номер показа — жёсткий порядок «новейший внизу»
    /// (Instant имеет грубое разрешение на Windows, counter — нет).
    pub(crate) counter: u64,
    /// Ключ гашения источника: conversationId беседы ИЛИ letterId письма
    /// (#618) — портал гасит попапы по открытии источника (Telegram).
    pub(crate) dismiss_key: String,
    /// Срочное (#867, ADR-0019 «urgent — до реакции»): не угасает по таймеру
    /// активности и не вытесняется обычными попапами — висит до реакции.
    pub(crate) urgent: bool,
    /// Приоритет в стеке (#1624): порядок снизу вверх (`Urgent` → `High` → `Medium`)
    /// и правило вытеснения. Синхронизирован с `urgent` (`priority == Urgent`).
    pub(crate) priority: crate::bridge::PopupPriority,
    /// id попапа (messageId беседы / notificationId письма): дедуп повторов
    /// (#880) — повтор срочного с тем же id не создаёт второе окно.
    pub(crate) popup_id: String,
    /// seq сообщения-причины (#771): гашение по watermark прочтения.
    pub(crate) message_seq: Option<u64>,
    /// Сколько сообщений схлопнулось в этот попап (#1460; в UI — бейдж `+N`).
    pub(crate) count: u32,
    /// Момент последнего сообщения в этом попапе (мс, `activity::monotonic_ms`)
    /// — база окна схлопывания одного потока (`COLLAPSE_WINDOW_MS`, #1460).
    pub(crate) last_message_ms: u64,
    /// Фактическая высота окна (логические px): мини-UI измерил контент и
    /// прислал `popup_set_height`. Стек раскладывается по ЭТИМ высотам —
    /// никаких захардкоженных «88/124», которые разъезжаются с ui-scale.
    pub(crate) height: f64,
    /// Политика угасания (#998): пауза от первого ввода после появления,
    /// затем таяние; hover/поле ответа сбрасывают отсчёт.
    pub(crate) fade: FadePolicy,
    /// Курсор на попапе: угасание на паузе, яркость восстановлена.
    pub(crate) hover: bool,
    /// Открыто поле ответа: не гасим (пользователь печатает).
    pub(crate) replying: bool,
    /// Окно показано (popup_ready или fallback): повторный show не нужен.
    pub(crate) shown: bool,
    /// Кто был системным foreground перед активацией окна в режиме ответа
    /// (HWND, #709): после Esc/закрытия фокус возвращается туда — «забрали у
    /// Word, вернули Word», а не оставили клавиатуру в неактивируемом окне.
    pub(crate) activated_from: Option<isize>,
    /// HWND окна попапа (0 — ещё не создано). Нужен гварду клавиатурного
    /// фокуса: `GetGUIThreadInfo().hwndFocus` сравнивается с top-level предком
    /// окна, держащего клавиатуру (`focus.rs`, #709).
    pub(crate) hwnd: isize,
    /// Payload для pull-модели: окно забирает данные само после загрузки
    /// (push-событие проигрывало бы гонку со скоростью монтирования React).
    pub(crate) payload: serde_json::Value,
}

/// Стек попапов: слоты 0..3 от право-низа вверх + очередь переполнения.
/// Поведение (фидбек владельца 08.10, модель Telegram Desktop):
/// - на экране ≤3; новое при полном стеке ЗАКРЫВАЕТ старейший спокойный
///   (hover/поле ответа не трогаем) и занимает его место;
/// - пользователь неактивен (нет кликов/клавиш) — попапы не угасают никогда;
/// - первое нажатие после появления — пауза (~1 c, полностью яркий), затем
///   медленное угасание (~3 c; конфиг и точный смысл — `fade.rs`, #998),
///   CSS transition в окне; hover возвращает яркость и держит паузу;
/// - над стеком плашка «Скрыть все».
#[derive(Default)]
pub(crate) struct PopupStack {
    pub(crate) counter: u64,
    pub(crate) active: Vec<ActivePopup>,
    pub(crate) pending: VecDeque<PopupPayload>,
    /// Окно «Скрыть все» живёт (флаг под мьютексом — гонка двух
    /// reposition_all успевала создать ОКНО-ДУБЛЬ, висевшее поверх стека).
    pub(crate) hide_all_live: bool,
    /// Создание плашки уже в полёте (async-билд WebView2): повторные
    /// reposition_all не плодят скрытые окна-дубли (#408).
    pub(crate) hide_all_creating: bool,
    /// Плашка «Скрыть все» показана (ready/fallback) — как shown у попапов.
    pub(crate) hide_all_shown: bool,
    /// HWND плашки (0 — окна нет): гвард фокуса (#709) учитывает и её.
    pub(crate) hide_all_hwnd: isize,
    /// Перестановка от зоны обхода `ChatComposer` отложена из-за `hover`/`replying`
    /// (#1502): применится плавно сразу после ухода мыши / закрытия ответа.
    pub(crate) avoid_reposition_deferred: bool,
}

/// Потолок срочных попапов в очереди ожидания (#1624).
pub(crate) const MAX_URGENT_PENDING: usize = 20;
/// Потолок важных (`high`) попапов в очереди ожидания (ровно 1 доп. стек, #1624).
pub(crate) const MAX_HIGH_PENDING: usize = 3;
/// Потолок свежих `medium` попапов при откладывании из-за блокировки/презентации (#1844).
pub(crate) const MAX_MEDIUM_DEFERRED: usize = 3;

impl PopupStack {
    pub(crate) fn free_slot(&self) -> Option<u32> {
        (0..MAX_STACK).find(|k| !self.active.iter().any(|p| p.slot == *k))
    }

    /// Старейший спокойный попап с приоритетом `<= incoming` и не `Urgent` (#1624):
    /// сначала вытесняются `Medium`, затем `High`; младший приоритет никогда не
    /// вытесняет старший, а `Urgent` не вытесняется никогда.
    pub(crate) fn eviction_victim_for(
        &self,
        incoming: crate::bridge::PopupPriority,
    ) -> Option<String> {
        self.active
            .iter()
            .filter(|p| {
                !p.hover
                    && !p.replying
                    && !p.urgent
                    && p.priority != crate::bridge::PopupPriority::Urgent
                    && p.priority <= incoming
            })
            .min_by_key(|p| (p.priority, p.counter))
            .map(|p| p.label.clone())
    }

    /// Обёртка совместимости для тестов: вытеснение на уровне `High`.
    #[cfg(test)]
    pub(crate) fn eviction_victim(&self) -> Option<String> {
        self.eviction_victim_for(crate::bridge::PopupPriority::High)
    }

    /// Ставит попап в короткую приоритетную очередь `pending` без Битрикс-лавины (#1624):
    /// - `Urgent`: до `MAX_URGENT_PENDING` (срочные не теряем);
    /// - `High`: до `MAX_HIGH_PENDING` (3), при переполнении вытесняет старейший `High`
    ///   ради свежести;
    /// - `Medium`: в очередь не попадает (`false` → `StackPlacement::Dropped`).
    pub(crate) fn enqueue_pending(&mut self, payload: PopupPayload) -> bool {
        match payload.effective_priority() {
            crate::bridge::PopupPriority::Urgent => {
                let urgent_count = self
                    .pending
                    .iter()
                    .filter(|p| p.effective_priority() == crate::bridge::PopupPriority::Urgent)
                    .count();
                if urgent_count >= MAX_URGENT_PENDING {
                    return false;
                }
                self.pending.push_back(payload);
                true
            }
            crate::bridge::PopupPriority::High => {
                let high_indices: Vec<usize> = self
                    .pending
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| p.effective_priority() == crate::bridge::PopupPriority::High)
                    .map(|(i, _)| i)
                    .collect();
                if high_indices.len() >= MAX_HIGH_PENDING {
                    if let Some(&oldest_high) = high_indices.first() {
                        self.pending.remove(oldest_high);
                    }
                }
                self.pending.push_back(payload);
                true
            }
            crate::bridge::PopupPriority::Medium => false,
        }
    }

    /// Откладывает попап в очередь `pending`, когда показ временно запрещён
    /// (демонстрация/запись экрана или `Win+L`, #1844): в отличие от переполнения
    /// активного стека (`enqueue_pending`), здесь сохраняем до `MAX_MEDIUM_DEFERRED` (3)
    /// самых свежих `Medium` (с вытеснением старейшего `Medium`), чтобы групповые чаты
    /// и письма не терялись бесследно за время презентации.
    pub(crate) fn enqueue_deferred(&mut self, payload: PopupPayload) -> bool {
        if payload.effective_priority() != crate::bridge::PopupPriority::Medium {
            return self.enqueue_pending(payload);
        }
        let medium_indices: Vec<usize> = self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, p)| p.effective_priority() == crate::bridge::PopupPriority::Medium)
            .map(|(i, _)| i)
            .collect();
        if medium_indices.len() >= MAX_MEDIUM_DEFERRED {
            if let Some(&oldest_medium) = medium_indices.first() {
                self.pending.remove(oldest_medium);
            }
        }
        self.pending.push_back(payload);
        true
    }

    /// Извлекает следующий попап из очереди с максимальным приоритетом (внутри
    /// одного уровня — FIFO; `Urgent` всегда выходит раньше `High`, #1624).
    pub(crate) fn pop_next_pending(&mut self) -> Option<PopupPayload> {
        let mut best_idx: Option<(usize, crate::bridge::PopupPriority)> = None;
        for (idx, item) in self.pending.iter().enumerate() {
            let prio = item.effective_priority();
            match best_idx {
                None => best_idx = Some((idx, prio)),
                Some((_, best_prio)) if prio > best_prio => best_idx = Some((idx, prio)),
                _ => {}
            }
        }
        best_idx.and_then(|(idx, _)| self.pending.remove(idx))
    }

    /// Синхронно удаляет из `active` и `pending` все попапы цели до `up_to_seq` (#1624)
    /// и возвращает `(label, activated_from)` удалённых активных записей.
    pub(crate) fn remove_for_target(
        &mut self,
        key: &str,
        up_to_seq: Option<u64>,
    ) -> Vec<(String, Option<isize>)> {
        self.pending
            .retain(|p| !dismissable_payload(p, key, up_to_seq));
        let mut removed = Vec::new();
        self.active.retain(|p| {
            if dismissable_active(p, key, up_to_seq) {
                removed.push((p.label.clone(), p.activated_from));
                false
            } else {
                true
            }
        });
        removed
    }

    /// Проверяет, осталась ли запись `label` в `active` (защита от гонки
    /// `dismiss_for_target` во время асинхронной сборки WebView2, #1624).
    pub(crate) fn is_still_active(&self, label: &str) -> bool {
        self.active.iter().any(|p| p.label == label)
    }

    /// Подготовка попапа к открытию источника (`popup_open`, #1698): снимает
    /// режим ответа и обнуляет `activated_from`, чтобы последующее закрытие
    /// попапа или `dismiss_for_target` не попытались вернуть foreground чужой программе.
    pub(crate) fn prepare_open(&mut self, label: &str) {
        if let Some(p) = self.active.iter_mut().find(|p| p.label == label) {
            p.replying = false;
            p.activated_from = None;
        }
    }
    /// Дедуп повторов (#880): попап с этим id уже висит или в очереди —
    /// второе окно не создаём (повтор срочного лишь мигает таскбаром).
    pub(crate) fn contains_id(&self, id: &str) -> bool {
        self.active.iter().any(|p| p.popup_id == id) || self.pending.iter().any(|p| p.id == id)
    }
    /// Первый показ этого label? Помечает показ, true — окно надо показать
    /// (#305): show дергают ровно один раз — popup_ready ИЛИ fallback-таймер,
    /// кто раньше; остальным вызовам отказ (и уже закрытым окнам тоже).
    pub(crate) fn mark_shown(&mut self, label: &str) -> bool {
        if label == HIDE_ALL_LABEL {
            if !self.hide_all_live || self.hide_all_shown {
                return false;
            }
            self.hide_all_shown = true;
            return true;
        }
        match self.active.iter_mut().find(|p| p.label == label) {
            Some(p) if !p.shown => {
                p.shown = true;
                true
            }
            _ => false,
        }
    }
}

/// Payload попапа в JSON для pull-модели: тема прикладывается здесь же —
/// мини-UI применяет её ДО рендера карточки, видимые кадры всегда в теме
/// портала (#305). `count` — число схлопнутых сообщений (#1460).
pub(crate) fn payload_to_json(
    payload: &PopupPayload,
    theme: &str,
    count: u32,
) -> serde_json::Value {
    serde_json::json!({
        "id": payload.id,
        "conversationId": payload.conversation_id,
        "letterId": payload.letter_id,
        "taskId": payload.task_id,
        "projectId": payload.project_id,
        "threadRootId": payload.thread_root_id,
        "title": payload.title,
        "avatarUrl": payload.avatar_url,
        "preview": payload.preview,
        "previewAttachment": payload.preview_attachment.unwrap_or(false),
        "messageSeq": payload.message_seq,
        "urgent": payload.urgent,
        "canReply": payload.can_reply,
        "count": count,
        // Длительность таяния — из того же конфига, что и таймер закрытия
        // Rust (#998): CSS мини-UI не держит вторую константу.
        "fadeMs": crate::fade::fade_ms(),
        "theme": theme,
    })
}

/// Обновляет уже существующее окно попапа in-place без пересоздания WebView2 (#1460).
/// Если окно ещё не смонтировано, оно всё равно получит свежий `payload` из pull-модели
/// (`popup_get_data`), поэтому потерь при гонке с маунтом нет.
fn push_in_place_update(app: &AppHandle, update: &crate::popup_stack::PopupInPlaceUpdate) {
    let Some(win) = app.get_webview_window(&update.label) else {
        return;
    };
    if let Ok(raw) = serde_json::to_string(&update.payload_json) {
        let json = raw
            .replace('\u{2028}', "\\u2028")
            .replace('\u{2029}', "\\u2029");
        let js = format!("window.__popupUpdate&&window.__popupUpdate({json})");
        let _ = win.eval(js.as_str());
    }
    if update.reset_fade {
        let _ = win.eval("window.__popupFade&&window.__popupFade('reset')");
    }
}

pub(crate) fn stack(app: &AppHandle) -> std::sync::MutexGuard<'_, PopupStack> {
    app.state::<Mutex<PopupStack>>().inner().lock().unwrap()
}

/// Семафор сериализации `build_popup_window` (W15-18): при шторме уведомлений
/// строится ровно одно WebView2-окно за раз, а вытесненные/прочитанные записи
/// отсекаются проверкой `is_still_active` ДО вызова билдера.
pub(crate) async fn acquire_build_permit() -> tokio::sync::SemaphorePermit<'static> {
    static SEM: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
    SEM.get_or_init(|| tokio::sync::Semaphore::new(1))
        .acquire()
        .await
        .expect("build semaphore never closed")
}

/// Поднять отложенные в `pending` попапы, когда экран разблокировался или завершилась
/// полноэкранная презентация (W15-11).
pub(crate) fn flush_pending_if_allowed(app: &AppHandle) {
    if !crate::system_presence::can_show_popups() {
        return;
    }
    let to_show: Vec<crate::bridge::PopupPayload> = {
        let mut s = stack(app);
        let free = (MAX_STACK as usize).saturating_sub(s.active.len());
        let mut items = Vec::new();
        for _ in 0..free {
            let Some(next) = s.pop_next_pending() else {
                break;
            };
            items.push(next);
        }
        items
    };
    if to_show.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for payload in to_show {
            show(&app, payload);
        }
    });
}

/// Показать попап. Вызывать ТОЛЬКО из async-команд: на Windows билдер окна
/// в синхронном контексте дедлокит WebView2 (см. bridge::notify_popup).
pub(crate) fn show(app: &AppHandle, payload: crate::bridge::PopupPayload) {
    // Диагностика (#811): каждый шаг жизни попапа — в лог оболочки
    // (%LOCALAPPDATA%\by.nodus.desktop\logs\nodus-desktop.log). Только метки
    // окон/слоты/очередь — без текста сообщения и имени автора.
    let dismiss_key = payload.dismiss_key().to_string();
    log::info!(
        "popups::show: id={} dismissKey={} urgent={}",
        payload.id,
        dismiss_key,
        payload.urgent
    );
    // Приватность (W15-11, #1844): во время блокировки экрана (`Win+L`/RDP) или
    // демонстрации/записи экрана не создаём `always-on-top` окна — откладываем
    // в приоритетную очередь `pending` (включая короткий буфер из 3 свежих `Medium`).
    if !crate::system_presence::can_show_popups() {
        let mut s = stack(app);
        if !s.contains_id(&payload.id) {
            s.enqueue_deferred(payload);
        }
        log::info!("popups::show: экран заблокирован или презентация — отложено в pending");
        return;
    }
    let placement = {
        let mut s = stack(app);
        crate::popup_stack::place_popup(
            &mut s,
            payload,
            bridge::ui_theme(),
            activity::monotonic_ms(),
        )
    };
    let (label, slot) = match placement {
        crate::popup_stack::StackPlacement::Duplicate => {
            log::info!("popups::show: id уже в стеке/очереди — дедуп, без дубля");
            return;
        }
        crate::popup_stack::StackPlacement::UpdatedInPlace(update) => {
            log::info!(
                "popups::show: схлопнут in-place в {} (reset_fade={}, priority_changed={})",
                update.label,
                update.reset_fade,
                update.priority_changed
            );
            push_in_place_update(app, &update);
            if update.priority_changed {
                crate::layout::reposition_all(app);
            }
            return;
        }
        crate::popup_stack::StackPlacement::Queued => {
            log::info!("popups::show: стек занят активным пользователем — попап в очереди");
            return;
        }
        crate::popup_stack::StackPlacement::Dropped => {
            log::info!("popups::show: стек занят более приоритетными попапами — medium пропущен");
            return;
        }
        crate::popup_stack::StackPlacement::CreateNew {
            label,
            slot,
            close_label,
            absorbed_update,
        } => {
            if let Some(victim) = close_label {
                log::info!("popups::show: освобождение слота, закрываем {}", victim);
                if let Some(w) = app.get_webview_window(&victim) {
                    let _ = w.close();
                }
            }
            if let Some(update) = absorbed_update {
                push_in_place_update(app, &update);
            }
            (label, slot)
        }
    };
    // Сериализованная сборка окна под семафором (W15-18): при шторме уведомлений
    // вытесненные или уже прочитанные записи отсекаются ДО `WebviewWindowBuilder::build`.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _permit = acquire_build_permit().await;
        if !stack(&app).is_still_active(&label) {
            log::info!(
                "popups::show: запись {} снята до сборки WebView2 — пропускаем билд",
                label
            );
            return;
        }
        let position = crate::anchor::initial_position(&app);
        let win = build_popup_window(&app, &label, POPUP_H, position);
        if !stack(&app).is_still_active(&label) {
            log::info!(
                "popups::show: запись {} уже погашена за время сборки WebView2 — закрываем без показа",
                label
            );
            if let Some(w) = win {
                let _ = w.close();
            }
            return;
        }
        crate::layout::reposition_all(&app);
        match &win {
            Some(_) => log::info!(
                "popups::show: окно создано label={} slot={} (показ после popup_ready)",
                label,
                slot
            ),
            None => log::error!(
                "popups::show: окно НЕ создано label={} slot={} — попап не показан",
                label,
                slot
            ),
        }
        if win.is_some() {
            spawn_ready_fallback(&app, &label);
        }
        crate::fade::spawn_fade_ticker(&app);
    });
}

/// Показать окно, если оно ещё не показано (первый вызов из popup_ready или
/// fallback-таймера выигрывает, остальные — тихий no-op).
pub(crate) fn show_if_ready(app: &AppHandle, label: &str) {
    let should = stack(app).mark_shown(label);
    if !should {
        return;
    }
    if let Some(win) = app.get_webview_window(label) {
        show_without_activation(&win, label);
        log::info!("popups::show_if_ready: окно показано label={label}");
    } else {
        log::warn!("popups::show_if_ready: окна нет label={label} (закрыто до показа)");
    }
}

/// Страховка ready-gate (#305, W15-18): `tokio::time::sleep` вместо спавна OS-потока.
pub(crate) fn spawn_ready_fallback(app: &AppHandle, label: &str) {
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(READY_FALLBACK_MS)).await;
        show_if_ready(&app, &label);
    });
}

/// Сигнал готовности от мини-UI попапа/плашки: данные получены, тема
/// применена, первый кадр отрисован — окно можно показывать (#305).
#[tauri::command]
pub fn popup_ready(app: AppHandle, window: WebviewWindow) {
    // Плашка таймера (#1049): своя готовность — показ без гейтов фокуса.
    if crate::timer_widget::is_widget(window.label()) {
        crate::timer_widget::ready(&app);
        return;
    }
    show_if_ready(&app, window.label());
}

/// Общий билдер popup-окон (карточка + плашка «Скрыть все»). Окно
/// НЕАКТИВИРУЕМОЕ: неактивируемость держит tao — `.focusable(false)` кладёт
/// `WS_EX_NOACTIVATE` в ex-style и сохраняет его при каждой перезаписи стиля
/// (#709). Ручной бит после билда НЕ работает: `win.show()` → `apply_diff`
/// стирает его (tao-0.37.1 `window_state.rs:412-431`). Стиль закрывает только
/// ПОЛЬЗОВАТЕЛЬСКУЮ активацию: webview-ребёнок попапа всё равно забирает
/// клавиатуру программно, поэтому каждый показ проверяет и чинит `focus.rs`.
/// Для печати в поле ответа окно временно делается фокусируемым
/// (`popup_set_expanded` → `set_focusable`).
/// `position` — логические px правого нижнего угла рабочей области (#588):
/// окно создаётся уже на своём месте, не на системном каскаде.
pub(crate) fn build_popup_window(
    app: &AppHandle,
    label: &str,
    height: f64,
    position: Option<(f64, f64)>,
) -> Option<WebviewWindow> {
    // Захватываем эпоху сторожей И активное окно ДО создания WebView2 (#1516, #1698):
    // если за время сборки WebView2 пользователь кликнет по другому попапу и поднимет
    // `main`, устаревшая эпоха не позволит новому сторожу вернуть foreground чужой программе.
    let guard_epoch = crate::focus::current_guard_epoch();
    let pre_theft = {
        let fg = foreground_hwnd();
        (fg != 0).then_some(fg)
    };
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Nodus")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focused(false)
        // Неактивируемое окно: tao сам держит WS_EX_NOACTIVATE (ex-style
        // пересобирается из WindowFlags при каждом apply_diff, #709).
        .focusable(false)
        .inner_size(POPUP_W, height)
        .visible(false)
        // Прозрачное окно: скруглённые углы и тень рисует карточка (CSS).
        .transparent(true)
        .shadow(false)
        .additional_browser_args(crate::WEBVIEW2_BROWSER_ARGS);
    if let Some((x, y)) = position {
        builder = builder.position(x, y);
    }
    let win = match builder.build() {
        Ok(win) => win,
        Err(e) => {
            log::error!("попап не создан: {e}");
            stack(app).active.retain(|p| p.label != label);
            return None;
        }
    };
    // Тема попапа = тема ПРИЛОЖЕНИЯ (портал сообщил через set_ui_theme).
    crate::bridge::apply_ui_theme(&win);
    // HWND — гварду фокуса (#709): создание контроллера WebView2 и первый кадр
    // мини-UI — известные моменты, когда кросс-процессный `Chrome_WidgetWin_1`
    // забирает клавиатуру у главного окна. Регистрируем окно в стеке ДО
    // проверки, иначе гвард не узнает «свой» попап.
    if let Ok(handle) = win.hwnd() {
        let mut s = stack(app);
        if label == HIDE_ALL_LABEL {
            s.hide_all_hwnd = handle.0 as isize;
        } else if let Some(p) = s.active.iter_mut().find(|p| p.label == label) {
            p.hwnd = handle.0 as isize;
        }
    }
    crate::focus::reclaim_with_pre_theft_for_epoch(
        app,
        "создание попапа",
        pre_theft,
        Some(guard_epoch),
    );
    crate::focus::arm_guard(app, "сторож после создания", pre_theft, guard_epoch);
    Some(win)
}

/// WS_EX_NOACTIVATE на топ-левел окно попапа (GWL_EXSTYLE).
const WS_EX_NOACTIVATE: isize = 0x0800_0000;

/// Есть ли в ex-style окна `WS_EX_NOACTIVATE` (`None` — окно недоступно).
fn has_noactivate(win: &WebviewWindow) -> Option<bool> {
    let hwnd = win.hwnd().ok()?;
    let style = unsafe { GetWindowLongPtrW(HWND(hwnd.0), GWL_EXSTYLE) };
    Some(style & WS_EX_NOACTIVATE != 0)
}

/// Аварийный ремонт ex-style: ручной бит живёт только до следующего
/// `apply_diff` (tao пересобирает стиль целиком) — применяется лишь если
/// `show_without_activation` обнаружил потерю флага (#709).
fn set_noactivate(win: &WebviewWindow, on: bool) {
    let Ok(hwnd) = win.hwnd() else { return };
    let hwnd = HWND(hwnd.0);
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = if on {
            style | WS_EX_NOACTIVATE
        } else {
            style & !WS_EX_NOACTIVATE
        };
        if next != style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
    }
}

fn hwnd_of(win: &WebviewWindow) -> Option<isize> {
    win.hwnd().ok().map(|hwnd| hwnd.0 as isize)
}

fn foreground_hwnd() -> isize {
    unsafe { GetForegroundWindow().0 as isize }
}

fn is_window(hwnd: isize) -> bool {
    unsafe { IsWindow(Some(HWND(hwnd as *mut std::ffi::c_void))).as_bool() }
}

/// Показать попап, НЕ забирая системный фокус — и не отдавая клавиатуру его
/// webview-ребёнку.
///
/// Слой 1 — неактивируемость: `.focusable(false)` в билдере, tao держит
/// `WS_EX_NOACTIVATE` в ex-style сам (tao-0.37.1 `window_state.rs:293-295`).
/// Проверка ниже — страховка от регрессии tao: без бита `ShowWindow(SW_SHOW)`
/// (`window_state.rs:459-466`) снова активирует topmost-окно поверх чужой
/// программы и «убивает» каретку пользователя (#709).
///
/// Слой 2 — клавиатурный фокус: `WS_EX_NOACTIVATE` запрещает только
/// пользовательскую активацию, а кросс-процессный `Chrome_WidgetWin_1` от
/// WebView2 забирает фокус программно и делает попап активным окном ПОТОКА
/// (`GetForegroundWindow()` при этом остаётся главным). Проверка и ремонт —
/// `focus::reclaim_now`; сторож добирает позднюю кражу (`focus::arm_guard`).
///
/// Показ и проверки — ТОЛЬКО на главном потоке (`run_on_main_thread`): с
/// фонового потока `win.show()` лишь постит сообщение в event loop и
/// возвращается (проверка ex-style читала бы старый стиль), а `SetFocus`
/// с чужого потока вообще не работает («the window must be attached to the
/// calling thread's message queue»).
pub(crate) fn show_without_activation(win: &WebviewWindow, label: &str) {
    let win = win.clone();
    let app = win.app_handle().clone();
    let label = label.to_string();
    let _ = app.run_on_main_thread(move || {
        let Ok(hwnd) = win.hwnd() else { return };
        let popup = HWND(hwnd.0);
        let guard_epoch = crate::focus::current_guard_epoch();
        let previous = unsafe { GetForegroundWindow() };
        let _ = win.show();
        // Потеря ex-style — аварийный ремонт; клавиатурный слой проверяем
        // ВСЕГДА, а не только по этой ветке (прошлый #709 выходил здесь).
        if has_noactivate(&win) == Some(false) {
            log::error!("попап: WS_EX_NOACTIVATE потерян после show() — аварийный ремонт");
            set_noactivate(&win, true);
            // Окно всё же стало foreground — вернуть фокус прежнему владельцу.
            if unsafe { GetForegroundWindow() } == popup && !previous.0.is_null() {
                unsafe {
                    let _ = SetForegroundWindow(previous);
                }
            }
        }
        crate::focus::log_snapshot(win.app_handle(), &label, "показ");
        // `previous` — foreground ДО показа: единственный достоверный ответ на
        // «откуда украли клавиатуру» (поле ответа, портал или чужое приложение),
        // иначе возврат/сторож выдернули бы фокус в `main` (#709, #1516).
        let pre_theft = (!previous.0.is_null()).then_some(previous.0 as isize);
        if crate::focus::is_guard_epoch_current(guard_epoch) {
            crate::focus::reclaim_now(win.app_handle(), "показ попапа", pre_theft);
            crate::focus::arm_guard(
                win.app_handle(),
                "сторож после показа",
                pre_theft,
                guard_epoch,
            );
        }
    });
}

/// Куда вернуть фокус после сворачивания/закрытия попапа. Возврат — ТОЛЬКО
/// когда foreground сейчас наше попап-окно: если пользователь уже ушёл в
/// другое приложение, его фокус не трогаем.
/// Приоритет: прежний владелец (его мы и обделили) → главное окно, если видимо.
fn restore_target(
    foreground: isize,
    popup: isize,
    previous: Option<isize>,
    main: isize,
    main_visible: bool,
) -> Option<isize> {
    if foreground == 0 || foreground != popup {
        return None;
    }
    if let Some(previous) = previous {
        if previous != 0 && previous != popup {
            return Some(previous);
        }
    }
    if main_visible && main != 0 {
        return Some(main);
    }
    None
}

/// Вернуть фокус из активированного попапа (режим ответа): `previous` —
/// `activated_from`, снятый при раскрытии поля ответа.
fn restore_focus(app: &AppHandle, win: &WebviewWindow, previous: Option<isize>) {
    let Some(popup) = hwnd_of(win) else { return };
    let (main, main_visible) = match app.get_webview_window("main") {
        Some(main) => (
            hwnd_of(&main).unwrap_or(0),
            main.is_visible().unwrap_or(false),
        ),
        None => (0, false),
    };
    let previous = previous.filter(|hwnd| is_window(*hwnd));
    let Some(target) = restore_target(foreground_hwnd(), popup, previous, main, main_visible)
    else {
        return;
    };
    if target == main {
        // Главное окно уже foreground: `SetForegroundWindow` для него — no-op
        // (как и tao `set_focus()`, window.rs:139-150), поэтому клавиатура
        // оставалась бы нигде. SetFocus возвращает её в главный webview
        // (wry сам зовёт MoveFocus на WM_SETFOCUS) — #709, второй слой.
        unsafe {
            let _ = SetForegroundWindow(HWND(target as *mut std::ffi::c_void));
        }
        crate::focus::focus_main(app);
    } else {
        let fg = foreground_hwnd();
        log::info!(
            "restore_focus: возврат foreground в чужое окно 0x{:x} ({}) после закрытия попапа {} (прежний fg=0x{:x})",
            target,
            crate::focus::window_class(target),
            win.label(),
            fg
        );
        unsafe {
            let _ = SetForegroundWindow(HWND(target as *mut std::ffi::c_void));
        }
    }
}

/// Принадлежит ли `hwnd` одному из живых окон стека попапов (или плашке «Скрыть все»).
/// Нужен `layout::resolve_avoid_phys`, чтобы клик «Ответить» в пуше поверх окна Nodus
/// не воспринимался как уход в чужое приложение и не ронял столбик вниз (#1502).
pub(crate) fn is_own_popup_hwnd(app: &AppHandle, hwnd: isize) -> bool {
    if hwnd == 0 {
        return false;
    }
    let s = stack(app);
    (s.hide_all_live && s.hide_all_hwnd == hwnd) || s.active.iter().any(|p| p.hwnd == hwnd)
}

/// Живые попапы для гварда клавиатурного фокуса (#709): (HWND, режим ответа).
/// Только чтение стека — вызывается и с фонового потока сторожа. Слот
/// скачивания (#1038) — тоже своё окно с webview-ребёнком: гвард обязан
/// узнавать его, иначе показ карточки оставлял бы клавиатуру в ней.
pub(crate) fn focus_targets(app: &AppHandle) -> Vec<(isize, bool)> {
    let s = stack(app);
    let mut targets: Vec<(isize, bool)> = s
        .active
        .iter()
        .filter(|p| p.hwnd != 0)
        .map(|p| (p.hwnd, p.replying))
        .collect();
    if s.hide_all_live && s.hide_all_hwnd != 0 {
        targets.push((s.hide_all_hwnd, false));
    }
    drop(s);
    // Плашка таймера (#1049): тоже своё окно с webview-ребёнком — гвард
    // обязан узнавать его, иначе показ плашки оставлял бы в ней клавиатуру.
    if let Some(hwnd) = crate::timer_widget::widget_hwnd() {
        targets.push((hwnd, false));
    }
    targets
}

pub fn on_popup_destroyed(app: &AppHandle, label: &str) {
    let next: Option<PopupPayload> = {
        let mut s = stack(app);
        if label == HIDE_ALL_LABEL {
            // Обнуляем stale HWND и флаги плашки «Скрыть все» при уничтожении окна (W15-14).
            s.hide_all_hwnd = 0;
            s.hide_all_live = false;
            s.hide_all_shown = false;
            None
        } else {
            s.active.retain(|p| p.label != label);
            if s.active.len() < MAX_STACK as usize && crate::system_presence::can_show_popups() {
                s.pop_next_pending()
            } else {
                None
            }
        }
    };
    // Хвост (док очереди строит ОКНО, reposition двигает/создаёт капсулу) —
    // ТОЛЬКО из async-контекста: сюда приходит синхронный обработчик
    // WindowEvent::Destroyed (event loop, main thread) — создание окна здесь
    // дедлокит WebView2 (gotcha «Десктоп», docs/gotchas/desktop.md).
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Уничтожение окна с webview-ребёнком часто оставляет очередь ввода
        // вообще без фокуса (`focus = 0`), хотя foreground остался порталом —
        // каретка умирает уже после закрытия попапа (winit #4345, #709).
        crate::focus::reclaim(&app, "закрытие попапа");
        if let Some(payload) = next {
            show(&app, payload); // show завершает reposition_all
        } else {
            crate::layout::reposition_all(&app);
        }
    });
}

/// Погасить попапы источника: портал зовёт при открытии беседы ИЛИ письма
/// (#618) — ключ один и тот же (модель Telegram unlinkHistory: открыл
/// источник, его уведомления больше не висят).
///
/// #771: `up_to_seq` — прочтение на другом устройстве. Гасим только попапы
/// сообщений `seq <= upToSeq`; более новое непрочитанное остаётся. `None` —
/// прежнее поведение (открыл источник — гаснет вся беседа).
pub fn dismiss_for_target(app: &AppHandle, key: &str, up_to_seq: Option<u64>) {
    // Синхронно удаляем из `active` и `pending` под мьютексом (#1624), чтобы
    // `popups::show` в процессе сборки WebView2 не показал уже прочитанный попап.
    let removed = stack(app).remove_for_target(key, up_to_seq);
    if removed.is_empty() {
        return;
    }
    // Если среди закрываемых был попап в режиме ответа, державший системный
    // foreground — возвращаем фокус прежнему владельцу ДО `close()` (как в `popup_close_all`).
    let foreground = foreground_hwnd();
    for (label, previous) in &removed {
        if let Some(w) = app.get_webview_window(label) {
            if hwnd_of(&w) == Some(foreground) {
                restore_focus(app, &w, *previous);
                break;
            }
        }
    }
    for (label, _) in &removed {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.close();
        }
    }
    crate::layout::reposition_all(app);
}

/// Попап источника подпадает под гашение (#771): без watermark — все, с
/// watermark — только сообщения не новее него. Попап без seq (письмо/старое
/// событие) при явном watermark не гасим: «более новое» неизвестно.
fn dismissable_payload(p: &PopupPayload, key: &str, up_to_seq: Option<u64>) -> bool {
    p.dismiss_key() == key
        && match up_to_seq {
            None => true,
            Some(limit) => p.message_seq.is_some_and(|seq| seq <= limit),
        }
}

fn dismissable_active(p: &ActivePopup, key: &str, up_to_seq: Option<u64>) -> bool {
    p.dismiss_key == key
        && match up_to_seq {
            None => true,
            Some(limit) => p.message_seq.is_some_and(|seq| seq <= limit),
        }
}

/// «Скрыть все»: синхронно очищает стек `active` и очередь `pending` (W15-10, W15-14),
/// чтобы идущие в полёте билды попапов отсекались проверкой `is_still_active`.
#[tauri::command]
pub fn popup_close_all(app: AppHandle) {
    let removed: Vec<(String, Option<isize>)> = {
        let mut s = stack(&app);
        s.pending.clear();
        s.hide_all_live = false;
        s.hide_all_shown = false;
        s.hide_all_hwnd = 0;
        s.active
            .drain(..)
            .map(|p| (p.label, p.activated_from))
            .collect()
    };
    let foreground = foreground_hwnd();
    for (label, previous) in &removed {
        let Some(win) = app.get_webview_window(label) else {
            continue;
        };
        if hwnd_of(&win) == Some(foreground) {
            restore_focus(&app, &win, *previous);
            break;
        }
    }
    for (label, _) in removed {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.close();
        }
    }
    if let Some(w) = app.get_webview_window(HIDE_ALL_LABEL) {
        let _ = w.close();
    }
}

/// Курсор на попапе (mouseenter/leave из UI): пауза угасания + возврат
/// яркости; уход курсора запускает свежую паузу (#998).
#[tauri::command]
pub fn popup_set_hover(app: AppHandle, window: WebviewWindow, hover: bool) {
    let label = window.label().to_string();
    {
        let mut s = stack(&app);
        if let Some(p) = s.active.iter_mut().find(|p| p.label == label) {
            p.hover = hover;
            p.fade.reset(); // пауза/уход — отсчёт с полной яркости
        }
    }
    // Яркость возвращаем сразу, не дожидаясь тика: короткий hover мог
    // проскочить между тиками и оставить карточку наполовину погасшей.
    let _ = window.eval("window.__popupFade&&window.__popupFade('reset')");
    if !hover {
        // Если за время hover зона обхода `ChatComposer` изменилась,
        // плавно довыравниваем столбик после ухода курсора (#1502).
        crate::layout::flush_deferred_avoid_reposition(&app);
    }
}

/// Payload попапа — pull-моделью после загрузки окна (без гонки со маунтом).
/// Плашке «Скрыть все» данных не надо — отдаём только тему (#305).
#[tauri::command]
pub fn popup_get_data(app: AppHandle, window: WebviewWindow) -> Option<serde_json::Value> {
    let label = window.label();
    // Плашка таймера (#1049): состояние портала + тема + док геометрии.
    if crate::timer_widget::is_widget(label) {
        return crate::timer_widget::data_for_ui(&app);
    }
    if label == HIDE_ALL_LABEL {
        return Some(serde_json::json!({ "theme": bridge::ui_theme() }));
    }
    stack(&app)
        .active
        .iter()
        .find(|p| p.label == label)
        .map(|p| p.payload.clone())
}

/// Закрыть попап — вызывает само окно (крестик/Esc/после действия).
/// Если окно было активировано режимом ответа, фокус возвращается прежнему
/// владельцу ДО close(): после уничтожения окна это уже не определить.
#[tauri::command]
pub fn popup_close(app: AppHandle, window: WebviewWindow) {
    let previous = stack(&app)
        .active
        .iter()
        .find(|p| p.label == window.label())
        .and_then(|p| p.activated_from);
    restore_focus(&app, &window, previous);
    let _ = window.close();
}

/// Фактическая высота окна от мини-UI (#406): карточка измерила контент
/// (заголовок+превью+поле ответа) и прислала ВЕРХНЮЮ границу окна в
/// логических px. Высота хранится на попапе, стек раскладывается по ней —
/// рост поля ответа поднимает верхние попапы кумулятивно, без «дыр».
/// Валидация на границе IPC: конечное число в разумных пределах.
#[tauri::command]
pub fn popup_set_height(app: AppHandle, window: WebviewWindow, height: f64) -> Result<(), String> {
    let label = window.label().to_string();
    if !height.is_finite() || !(POPUP_MIN_H..=POPUP_MAX_H).contains(&height) {
        return Err("invalid_payload".into());
    }
    let changed = {
        let mut s = stack(&app);
        match s.active.iter_mut().find(|p| p.label == label) {
            Some(p) => {
                let next = height.clamp(POPUP_MIN_H, POPUP_MAX_H);
                let changed = (p.height - next).abs() > 0.25;
                p.height = next;
                changed
            }
            None => false,
        }
    };
    if changed {
        crate::layout::reposition_all(&app);
    }
    Ok(())
}

/// Режим ответа: пауза угасания и фокус окна (печать требует активности).
/// Высоту окна задаёт НЕ эта команда, а `popup_set_height` по измерению
/// мини-UI: константы «88/124» разъезжались с реальным ui-scale (#406).
/// Открыли поле — `set_focusable(true)` + фокус; закрытие — обратно
/// `set_focusable(false)` и возврат фокуса прежнему foreground-окну (#709).
#[tauri::command]
pub fn popup_set_expanded(app: AppHandle, window: WebviewWindow, expanded: bool) {
    let label = window.label().to_string();
    let previous = {
        let mut s = stack(&app);
        match s.active.iter_mut().find(|p| p.label == label) {
            Some(p) => {
                p.replying = expanded;
                p.fade.reset(); // печать — пауза; после закрытия поля свежий отсчёт
                if expanded {
                    // Запоминаем, у кого забираем фокус (клик по неактивируемому
                    // попапу foreground не меняет — это чужая программа/портал).
                    // Повторный expand уже активированного окна владельца не
                    // перезаписывает: foreground там — сам попап.
                    let foreground = foreground_hwnd();
                    let popup = hwnd_of(&window).unwrap_or(0);
                    if foreground != 0 && foreground != popup {
                        p.activated_from = Some(foreground);
                    }
                }
                p.activated_from
            }
            None => None,
        }
    };
    // Поле ответа — пауза: возвращаем полную яркость сразу (как hover).
    let _ = window.eval("window.__popupFade&&window.__popupFade('reset')");
    // `focusable` — единственный механизм, который tao удерживает сам:
    // ручной WS_EX_NOACTIVATE стирается apply_diff при show()/смене флагов.
    if expanded {
        // Пользователь сам открыл поле ответа — отменяем фоновые сторожа показа,
        // чтобы они не утащили фокус обратно в чужую программу на переходном кадре (#1698).
        crate::focus::cancel_guards();
    }
    let _ = window.set_focusable(expanded);
    if expanded {
        let _ = window.set_focus();
    } else {
        restore_focus(&app, &window, previous);
    }
    crate::layout::reposition_all(&app);
}

#[tauri::command]
pub fn popup_submit_reply(
    app: AppHandle,
    window: WebviewWindow,
    payload: PopupReply,
) -> Result<(), String> {
    // Граница контракта на Rust-стороне (security-аудит #254): попап-UI
    // доверенный, но зеркало обязано валидировать само.
    if payload.text.trim().is_empty()
        || payload.text.chars().count() > 4000
        || payload.id.len() > 200
        || !bridge::is_valid_conversation(&payload.conversation_id)
    {
        return Err("invalid_payload".into());
    }
    bridge::push_to_portal(&app, "popup-reply", &payload);
    // Ответ отправлен — окно закрывается; фокус возвращаем ДО close().
    let previous = stack(&app)
        .active
        .iter()
        .find(|p| p.label == window.label())
        .and_then(|p| p.activated_from);
    restore_focus(&app, &window, previous);
    let _ = window.close();
    Ok(())
}

// Восемь параметров — это IPC-контракт `invoke('popup_open', {...})` из окна
// попапа (#1416): каждая цель — отдельный именованный аргумент. Свёртка в
// структуру изменила бы контракт фронта; линт выключен осознанно.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn popup_open(
    app: AppHandle,
    window: WebviewWindow,
    conversation_id: Option<String>,
    thread_root_id: Option<String>,
    letter_id: Option<String>,
    task_id: Option<String>,
    project_id: Option<String>,
    message_id: Option<String>,
) -> Result<(), String> {
    // Цель — ровно одна: беседа, письмо (#618), задача или проект (#1416).
    let bad_thread = thread_root_id
        .as_deref()
        .is_some_and(|t| !bridge::is_valid_conversation(t));
    // Сообщение-причина клика (#1072): портал прыгает к нему; длина — как
    // у id попапа (у правок префикс «edit:» + uuid).
    let bad_message = message_id.as_deref().is_some_and(|m| m.len() > 200);
    if bad_message || bad_thread {
        log::warn!(
            "popup_open отклонён: label={} bad_thread={} bad_message={}",
            window.label(),
            bad_thread,
            bad_message
        );
        return Err("invalid_payload".into());
    }
    enum OpenTarget<'a> {
        Conversation(&'a str),
        Letter(&'a str),
        Task(&'a str),
        Project(&'a str),
    }
    let target = match (
        conversation_id.as_deref(),
        letter_id.as_deref(),
        task_id.as_deref(),
        project_id.as_deref(),
    ) {
        (Some(c), None, None, None) if bridge::is_valid_conversation(c) => {
            OpenTarget::Conversation(c)
        }
        (None, Some(l), None, None) if bridge::is_valid_conversation(l) => OpenTarget::Letter(l),
        (None, None, Some(t), None) if bridge::is_valid_conversation(t) => OpenTarget::Task(t),
        (None, None, None, Some(p)) if bridge::is_valid_conversation(p) => OpenTarget::Project(p),
        _ => {
            log::warn!(
                "popup_open отклонён: label={} invalid_target",
                window.label()
            );
            return Err("invalid_payload".into());
        }
    };
    let target_kind = match target {
        OpenTarget::Conversation(_) => "conversation",
        OpenTarget::Letter(_) => "letter",
        OpenTarget::Task(_) => "task",
        OpenTarget::Project(_) => "project",
    };
    let fg_before = foreground_hwnd();
    log::info!(
        "popup_open: label={} target={} fg_before=0x{:x}({})",
        window.label(),
        target_kind,
        fg_before,
        crate::focus::window_class(fg_before)
    );
    // Очищаем `activated_from`/`replying` и отменяем активные сторожа фокуса ДО
    // подъёма `main` (#1698), чтобы закрытие попапа не вернуло foreground чужой программе.
    stack(&app).prepare_open(window.label());
    crate::focus::cancel_guards();
    // Поднимаем/активируем `main` и СРАЗУ ПОСЛЕ `shell-focus` + `shell-visibility`
    // доставляем событие навигации в портал (#1844), исключая гонку фокуса при закрытии попапа.
    let (event_name, event_payload): (&'static str, serde_json::Value) = match target {
        OpenTarget::Letter(id) => ("open-letter", serde_json::json!({ "letterId": id })),
        OpenTarget::Task(id) => ("open-task", serde_json::json!({ "taskId": id })),
        OpenTarget::Project(id) => ("open-project", serde_json::json!({ "projectId": id })),
        OpenTarget::Conversation(id) => (
            "open-conversation",
            serde_json::json!({
                "conversationId": id,
                "threadRootId": thread_root_id,
                "messageId": message_id,
            }),
        ),
    };
    let popup_window = window.clone();
    crate::show_main_then(
        &app,
        "popup_open",
        Box::new(move |app_handle| {
            bridge::push_to_portal(app_handle, event_name, &event_payload);
            // Закрываем попап ПОСЛЕ подъёма/активации `main` и доставки навигации (#1977),
            // чтобы разрушение окна попапа не обгоняло `SetForegroundWindow` и не лишало
            // процесс права foreground в момент клика.
            if let Err(e) = popup_window.close() {
                log::warn!(
                    "popup_open: закрытие попапа {} не удалось: {e}",
                    popup_window.label()
                );
            }
        }),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(id: &str, conversation_id: &str) -> PopupPayload {
        PopupPayload {
            id: id.into(),
            conversation_id: Some(conversation_id.into()),
            letter_id: None,
            task_id: None,
            project_id: None,
            thread_root_id: None,
            title: "Автор".into(),
            avatar_url: None,
            preview: "текст".into(),
            preview_attachment: None,
            urgent: false,
            priority: None,
            can_reply: true,
            message_seq: None,
            in_active_chat: None,
        }
    }

    /** Попап письма (#618): цель — letterId, ключ гашения — он же. */
    fn letter_payload(id: &str, letter_id: &str) -> PopupPayload {
        PopupPayload {
            conversation_id: None,
            letter_id: Some(letter_id.into()),
            can_reply: false,
            ..payload(id, "unused")
        }
    }

    fn occupy(s: &mut PopupStack, n: u32) {
        for k in 0..n {
            let slot = s.free_slot().expect("свободный слот");
            s.counter += 1;
            s.active.push(ActivePopup {
                label: format!("popup-{k}"),
                slot,
                counter: k as u64,
                dismiss_key: format!("conv-{k}"),
                urgent: false,
                priority: crate::bridge::PopupPriority::High,
                popup_id: format!("m-{k}"),
                message_seq: None,
                count: 1,
                last_message_ms: 0,
                fade: FadePolicy::new(0),
                height: POPUP_H,
                hover: false,
                replying: false,
                shown: false,
                activated_from: None,
                hwnd: 0,
                payload: serde_json::Value::Null,
            });
        }
    }

    #[test]
    fn полное_меньше_трёх() {
        let mut s = PopupStack::default();
        occupy(&mut s, 2);
        assert!(s.free_slot().is_some());
        occupy(&mut s, 1);
        assert!(s.free_slot().is_none(), "максимум 3 в столбик");
    }

    #[test]
    fn вытеснение_берёт_старейший_спокойный() {
        let mut s = PopupStack::default();
        occupy(&mut s, 3);
        // Первый — под печать, второй — под курсором: жертва третий.
        s.active[0].replying = true;
        s.active[1].hover = true;
        assert_eq!(s.eviction_victim().as_deref(), Some("popup-2"));
        // Все заняты пользователем — жертв нет.
        s.active[2].hover = true;
        assert!(s.eviction_victim().is_none());
    }

    /** Срочный не вытесняется обычными (#880): висит до реакции. */
    #[test]
    fn срочный_не_вытесняется() {
        let mut s = PopupStack::default();
        occupy(&mut s, 3);
        // Старейший — срочный: жертва следующий спокойный, не он.
        s.active[0].urgent = true;
        assert_eq!(s.eviction_victim().as_deref(), Some("popup-1"));
        // Все срочные — жертв нет (стек не сдвигается обычным сообщением).
        s.active[1].urgent = true;
        s.active[2].urgent = true;
        assert!(s.eviction_victim().is_none());
    }

    /** Дедуп повторов (#880): тот же id в стеке или очереди — без дубля. */
    #[test]
    fn дедуп_по_id_в_стеке_и_очереди() {
        let mut s = PopupStack::default();
        occupy(&mut s, 1); // popup_id = "m-0"
        assert!(s.contains_id("m-0"), "висящий попап дедуплицируется");
        assert!(!s.contains_id("m-9"), "чужой id не дедуплицируется");
        s.pending.push_back(payload("m-7", "conv-7"));
        assert!(s.contains_id("m-7"), "очередь тоже дедуплицируется");
    }

    #[test]
    fn очередь_и_dismiss() {
        let mut s = PopupStack::default();
        s.pending.push_back(payload("m1", "conv-1"));
        s.pending.push_back(payload("m2", "conv-2"));
        s.pending.retain(|p| p.dismiss_key() != "conv-1");
        assert_eq!(s.pending.pop_front().map(|p| p.id), Some("m2".into()));
    }

    #[test]
    fn гашение_по_seq_не_трогает_новые() {
        let mut s = PopupStack::default();
        let mut old = payload("m1", "conv-1");
        old.message_seq = Some(3);
        let mut new = payload("m2", "conv-1");
        new.message_seq = Some(7);
        let mut other = payload("m3", "conv-2");
        other.message_seq = Some(2);
        s.pending.push_back(old);
        s.pending.push_back(new);
        s.pending.push_back(other);

        // Watermark 5: старый попап беседы гаснет, новый и чужая беседа — нет.
        s.pending
            .retain(|p| !dismissable_payload(p, "conv-1", Some(5)));
        assert_eq!(
            s.pending.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["m2", "m3"]
        );

        // Без watermark — прежнее поведение: вся беседа.
        s.pending
            .retain(|p| !dismissable_payload(p, "conv-1", None));
        assert_eq!(s.pending.len(), 1);

        // Активный попап: тот же фильтр по seq.
        occupy(&mut s, 2);
        s.active[0].dismiss_key = "conv-x".into();
        s.active[1].dismiss_key = "conv-x".into();
        s.active[0].message_seq = Some(2);
        s.active[1].message_seq = Some(9);
        let kept: Vec<&str> = s
            .active
            .iter()
            .filter(|p| !dismissable_active(p, "conv-x", Some(5)))
            .map(|p| p.label.as_str())
            .collect();
        assert_eq!(
            kept,
            vec!["popup-1"],
            "попап с seq 2 гаснет, seq 9 остаётся"
        );
    }

    /** Письмо (#618): ключ гашения попапов — letterId, чат не задет. */
    #[test]
    fn письмо_гасится_своим_ключом() {
        let mut s = PopupStack::default();
        s.pending.push_back(letter_payload("l1", "letter-9"));
        s.pending.push_back(payload("m1", "conv-1"));
        // Открытие письма гасит только попапы письма, чат остаётся.
        s.pending.retain(|p| p.dismiss_key() != "letter-9");
        assert_eq!(s.pending.pop_front().map(|p| p.id), Some("m1".into()));
    }

    #[test]
    fn показ_ровно_один_раз() {
        let mut s = PopupStack::default();
        occupy(&mut s, 1);
        // Первый сигнал (ready или fallback — кто раньше) показывает.
        assert!(s.mark_shown("popup-0"));
        assert!(!s.mark_shown("popup-0"), "повторный show — no-op");
        // Закрытого попапа нет в стеке — показывать нечего.
        assert!(!s.mark_shown("popup-9"));
    }

    /** Возврат фокуса (#709): трогаем только наш попап, приоритет — прежний
     *  владелец; main — лишь резерв, когда прежнего владельца уже нет. */
    #[test]
    fn фокус_возвращается_только_из_нашего_попапа() {
        // Чужое окно в фокусе — не трогаем (пользователь уже переключился).
        assert_eq!(restore_target(500, 100, Some(400), 200, true), None);
        // Наш попап был foreground: возвращаем прежнего владельца (чужое окно).
        assert_eq!(restore_target(100, 100, Some(400), 200, true), Some(400));
        // Прежний владелец неизвестен — главное окно, если видимо.
        assert_eq!(restore_target(100, 100, None, 200, true), Some(200));
        assert_eq!(restore_target(100, 100, None, 200, false), None);
        // previous == popup — мусор, не «возвращаем в себя».
        assert_eq!(restore_target(100, 100, Some(100), 200, true), Some(200));
        // Нет foreground (локскрин/смена сессии) — ничего.
        assert_eq!(restore_target(0, 100, Some(400), 200, true), None);
    }

    #[test]
    fn плашка_скрыть_все_показ_один_раз() {
        let mut s = PopupStack::default();
        // Плашки нет — сигнал тихий (окно ещё не создано/уже закрыто).
        assert!(!s.mark_shown(HIDE_ALL_LABEL));
        s.hide_all_live = true;
        assert!(s.mark_shown(HIDE_ALL_LABEL));
        assert!(!s.mark_shown(HIDE_ALL_LABEL));
    }

    #[test]
    fn payload_несёт_тему() {
        let json = payload_to_json(&payload("m1", "conv-1"), "light", 1);
        assert_eq!(json["theme"], "light");
        assert_eq!(json["conversationId"], "conv-1");
        assert_eq!(json["count"], 1);
        assert!(json["letterId"].is_null());
    }

    #[test]
    fn payload_письма_несёт_цель() {
        let json = payload_to_json(&letter_payload("l1", "letter-9"), "dark", 1);
        assert_eq!(json["letterId"], "letter-9");
        assert!(json["conversationId"].is_null());
        assert_eq!(json["canReply"], false);
    }

    #[test]
    fn payload_задачи_и_проекта_несёт_цели() {
        let mut t = letter_payload("t1", "ignored");
        t.letter_id = None;
        t.task_id = Some("task-42".into());
        let tj = payload_to_json(&t, "light", 1);
        assert_eq!(tj["taskId"], "task-42");
        assert!(tj["projectId"].is_null());

        let mut p = letter_payload("p1", "ignored");
        p.letter_id = None;
        p.project_id = Some("proj-7".into());
        let pj = payload_to_json(&p, "dark", 1);
        assert_eq!(pj["projectId"], "proj-7");
        assert!(pj["taskId"].is_null());
    }

    /// Подготовка к открытию источника (#1698): снимает режим ответа и
    /// `activated_from` только у кликнутого попапа, не трогая соседние.
    #[test]
    fn prepare_open_сбрасывает_replying_и_activated_from() {
        let mut s = PopupStack::default();
        occupy(&mut s, 2);
        s.active[0].replying = true;
        s.active[0].activated_from = Some(0x555);
        s.active[1].replying = true;
        s.active[1].activated_from = Some(0x666);

        s.prepare_open("popup-0");

        assert!(!s.active[0].replying);
        assert_eq!(s.active[0].activated_from, None);
        assert!(s.active[1].replying);
        assert_eq!(s.active[1].activated_from, Some(0x666));
    }

    /// Отложенная очередь при демонстрации/записи экрана или `Win+L` (#1844):
    /// сохраняет до 3 свежих `Medium` с вытеснением старейшего, не трогая `High`/`Urgent`.
    #[test]
    fn enqueue_deferred_хранит_свежие_medium_и_не_теснит_high() {
        let mut s = PopupStack::default();
        let make = |id: &str, prio: crate::bridge::PopupPriority| {
            let mut p = payload(id, "conv-1");
            p.priority = Some(prio);
            p
        };

        assert!(s.enqueue_deferred(make("h1", crate::bridge::PopupPriority::High)));
        for id in ["m1", "m2", "m3", "m4"] {
            assert!(s.enqueue_deferred(make(id, crate::bridge::PopupPriority::Medium)));
        }

        // Приоритет выдачи сохранён: сначала High, затем 3 самых свежих Medium (m1 вытеснен).
        let ids: Vec<String> = std::iter::from_fn(|| s.pop_next_pending().map(|p| p.id)).collect();
        assert_eq!(ids, vec!["h1", "m2", "m3", "m4"]);
    }
}
