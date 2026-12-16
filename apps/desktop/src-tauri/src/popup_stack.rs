//! Приоритетная политика стека десктопных попапов (#1460, #1624): чистые решения
//! без Tauri, проверяемые unit-тестами без окон и WebView2.
//!
//! Правила поверх базового стека `MAX_STACK = 3`:
//! 1. **Внутри открытого чата наверху (`in_active_chat == Some(true)`):**
//!    повторное не-срочное сообщение того же чата обновляет уже висящий попап
//!    in-place (свежий текст + счётчик `+N`), не плодя второе окно. При `hover`
//!    или `replying` текст не подменяется — растёт только счётчик.
//! 2. **Вне чата (`in_active_chat != Some(true)`):** пока есть свободные слоты,
//!    до 3 сообщений (даже из одного чата) показываются отдельными карточками
//!    (модель Telegram Desktop).
//! 3. **При переполнении 3 слотов:**
//!    - сначала схлопывается дубликат чата, занявшего ≥ 2 не-срочных слотов
//!      (старейший спокойный вливается в самый свежий того же чата с `max(priority)`
//!      и `max(message_seq)`), освобождая слот новому чату;
//!    - иначе вытесняется спокойный не-срочный попап с минимальным `(priority, counter)`
//!      и `priority <= incoming_priority` (`Medium` не выбивает `High`/`Urgent`,
//!      `High` не выбивает `Urgent`);
//!    - если вытеснить некого (все 3 `Urgent` или под `hover`/`replying`):
//!      `Urgent` → `pending` (до 20), `High` → `pending` (до 3 свежих, вытесняя
//!      старейший `High`), `Medium` → `Dropped` (без Битрикс-лавины).

use std::collections::HashMap;

use crate::bridge::{PopupPayload, PopupPriority};
use crate::fade_policy::FadePolicy;
use crate::popups::{payload_to_json, ActivePopup, PopupStack};

/// Обновление уже открытого попапа без пересоздания окна WebView2.
pub(crate) struct PopupInPlaceUpdate {
    pub(crate) label: String,
    pub(crate) payload_json: serde_json::Value,
    pub(crate) reset_fade: bool,
    /// Повысился ли приоритет карточки (например, `Medium → High` при @упоминании
    /// в открытом чате): при `true` нужно перестроить порядок столбика `reposition_all` (#1624).
    pub(crate) priority_changed: bool,
}

/// Действие, которое должен исполнить `popups::show` после решения политики стека.
pub(crate) enum StackPlacement {
    /// Повтор уже висящего или ждущего `id` — ничего не делаем.
    Duplicate,
    /// Сообщение схлопнулось в существующий попап этого же чата.
    UpdatedInPlace(PopupInPlaceUpdate),
    /// Стек полон активными/срочными — попап ушёл в короткую очередь ожидания.
    Queued,
    /// Стек полон более приоритетными попапами — `Medium` не копится в очереди (#1624).
    Dropped,
    /// Освобождён (или был свободен) слот для создания нового окна попапа.
    CreateNew {
        label: String,
        slot: u32,
        /// Окно, которое нужно закрыть (вытесненное или схлопнутый дубликат).
        close_label: Option<String>,
        /// Попап, впитавший счётчик закрытого дубликата (нужно обновить его UI).
        absorbed_update: Option<PopupInPlaceUpdate>,
    },
}

/// Максимум двух опциональных `message_seq` (чтобы прочтение раннего сообщения
/// не гасило схлопнутый попап с непрочитанным хвостом).
fn max_seq(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.max(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

/// Обновляет только счётчик и `messageSeq` в сохранённом JSON-payload попапа
/// (не трогая заголовок, превью и цель ответа под курсором/печатью).
fn patch_payload_count(payload: &mut serde_json::Value, count: u32, message_seq: Option<u64>) {
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("count".into(), serde_json::json!(count));
        if let Some(seq) = message_seq {
            obj.insert("messageSeq".into(), serde_json::json!(seq));
        }
    }
}

/// Ищет индекс активного не-срочного попапа той же беседы для немедленного
/// схлопывания: срабатывает ТОЛЬКО при `in_active_chat == Some(true)` (#1624).
/// Вне чата сообщения занимают до 3 отдельных карточек, пока есть свободные слоты.
fn find_collapse_index(active: &[ActivePopup], payload: &PopupPayload) -> Option<usize> {
    if payload.urgent || payload.conversation_id.is_none() {
        return None;
    }
    if !payload.in_active_chat.unwrap_or(false) {
        return None;
    }
    let key = payload.dismiss_key();
    // Берём самый свежий не-срочный попап этой беседы.
    active
        .iter()
        .enumerate()
        .filter(|(_, p)| !p.urgent && p.priority != PopupPriority::Urgent && p.dismiss_key == key)
        .max_by_key(|(_, p)| p.counter)
        .map(|(idx, _)| idx)
}

/// Ищет пару `(victim_idx, absorber_idx)` для освобождения слота при полном стеке:
/// выбирает источник (`dismiss_key`) с наибольшим числом не-срочных попапов (≥ 2),
/// у которого есть хотя бы один спокойный (`!hover && !replying`) дубликат.
/// Старейший спокойный (`victim`) вливается в самый свежий другой попап того же
/// источника (`absorber`), освобождая слот новому чату без потери счётчика и приоритета.
fn find_duplicate_collapse(active: &[ActivePopup]) -> Option<(usize, usize)> {
    let mut by_key: HashMap<&str, Vec<usize>> = HashMap::new();
    for (idx, p) in active.iter().enumerate() {
        if !p.urgent && p.priority != PopupPriority::Urgent && !p.dismiss_key.is_empty() {
            by_key.entry(p.dismiss_key.as_str()).or_default().push(idx);
        }
    }
    // Выбираем самый «шумный» источник (больше слотов; при равенстве — с более старым дубликатом).
    let mut best: Option<(usize, u64, usize, usize)> = None;
    for indices in by_key.values() {
        if indices.len() < 2 {
            continue;
        }
        let Some(&victim_idx) = indices
            .iter()
            .filter(|&&i| !active[i].hover && !active[i].replying)
            .min_by_key(|&&i| active[i].counter)
        else {
            continue;
        };
        let Some(&absorber_idx) = indices
            .iter()
            .filter(|&&i| i != victim_idx)
            .max_by_key(|&&i| active[i].counter)
        else {
            continue;
        };
        let count = indices.len();
        let victim_counter = active[victim_idx].counter;
        let better = match best {
            None => true,
            Some((best_count, best_counter, _, _)) => {
                count > best_count || (count == best_count && victim_counter < best_counter)
            }
        };
        if better {
            best = Some((count, victim_counter, victim_idx, absorber_idx));
        }
    }
    best.map(|(_, _, victim_idx, absorber_idx)| (victim_idx, absorber_idx))
}

/// Принимает решение о размещении нового попапа в стеке и атомарно мутирует `PopupStack`.
pub(crate) fn place_popup(
    s: &mut PopupStack,
    payload: PopupPayload,
    theme: &str,
    now_ms: u64,
) -> StackPlacement {
    // Дедуп повторов (#880): тот же messageId/notificationId уже на экране или в очереди.
    if s.contains_id(&payload.id) {
        return StackPlacement::Duplicate;
    }

    let incoming_priority = payload.effective_priority();

    // 1. Внутри открытого чата наверху — всегда схлопывание в 1 карточку (#1624).
    if let Some(idx) = find_collapse_index(&s.active, &payload) {
        let target = &mut s.active[idx];
        let prev_priority = target.priority;
        target.count = target.count.saturating_add(1);
        target.last_message_ms = now_ms;
        target.message_seq = max_seq(target.message_seq, payload.message_seq);
        target.priority = target.priority.max(incoming_priority);
        let priority_changed = target.priority != prev_priority;
        target.urgent = target.priority == PopupPriority::Urgent;
        let reset_fade = !target.hover && !target.replying;
        if reset_fade {
            target.popup_id = payload.id.clone();
            let mut next_json = payload_to_json(&payload, theme, target.count);
            if let Some(seq) = target.message_seq {
                if let Some(obj) = next_json.as_object_mut() {
                    obj.insert("messageSeq".into(), serde_json::json!(seq));
                }
            }
            target.payload = next_json;
            target.fade = FadePolicy::new(now_ms);
        } else {
            // Под курсором или при открытом ответе текст и цель не меняем — только счётчик.
            patch_payload_count(&mut target.payload, target.count, target.message_seq);
        }
        return StackPlacement::UpdatedInPlace(PopupInPlaceUpdate {
            label: target.label.clone(),
            payload_json: target.payload.clone(),
            reset_fade,
            priority_changed,
        });
    }

    // 2. Если стек полон — освобождаем слот: сначала схлопыванием дубликатов одного
    //    чата (приоритет разных людей), затем вытеснением по минимальному (priority, counter).
    let mut close_label: Option<String> = None;
    let mut absorbed_update: Option<PopupInPlaceUpdate> = None;
    if s.free_slot().is_none() {
        if let Some((victim_idx, absorber_idx)) = find_duplicate_collapse(&s.active) {
            let victim_label = s.active[victim_idx].label.clone();
            let victim_count = s.active[victim_idx].count;
            let victim_seq = s.active[victim_idx].message_seq;
            let victim_priority = s.active[victim_idx].priority;
            {
                let absorber = &mut s.active[absorber_idx];
                absorber.count = absorber.count.saturating_add(victim_count);
                absorber.message_seq = max_seq(absorber.message_seq, victim_seq);
                absorber.priority = absorber.priority.max(victim_priority);
                absorber.urgent = absorber.priority == PopupPriority::Urgent;
                patch_payload_count(&mut absorber.payload, absorber.count, absorber.message_seq);
                absorbed_update = Some(PopupInPlaceUpdate {
                    label: absorber.label.clone(),
                    payload_json: absorber.payload.clone(),
                    reset_fade: false,
                    priority_changed: false,
                });
            }
            s.active.retain(|p| p.label != victim_label);
            close_label = Some(victim_label);
        } else if let Some(victim) = s.eviction_victim_for(incoming_priority) {
            s.active.retain(|p| p.label != victim);
            close_label = Some(victim);
        } else if s.enqueue_pending(payload) {
            return StackPlacement::Queued;
        } else {
            return StackPlacement::Dropped;
        }
    }

    // 3. Создаём запись нового попапа в свободном слоте.
    let slot = s.free_slot().expect("свободный слот гарантирован выше");
    s.counter += 1;
    let counter = s.counter;
    let label = format!("popup-{counter}");
    let payload_json = payload_to_json(&payload, theme, 1);
    let dismiss_key = payload.dismiss_key().to_string();
    s.active.push(ActivePopup {
        label: label.clone(),
        slot,
        counter,
        dismiss_key,
        urgent: incoming_priority == PopupPriority::Urgent,
        priority: incoming_priority,
        popup_id: payload.id,
        message_seq: payload.message_seq,
        count: 1,
        last_message_ms: now_ms,
        fade: FadePolicy::new(now_ms),
        height: crate::popups::POPUP_H,
        hover: false,
        replying: false,
        shown: false,
        activated_from: None,
        hwnd: 0,
        payload: payload_json,
    });
    StackPlacement::CreateNew {
        label,
        slot,
        close_label,
        absorbed_update,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(id: &str, conv: &str, seq: u64, preview: &str) -> PopupPayload {
        PopupPayload {
            id: id.into(),
            conversation_id: Some(conv.into()),
            letter_id: None,
            task_id: None,
            project_id: None,
            thread_root_id: None,
            title: format!("Чат {conv}"),
            avatar_url: None,
            preview: preview.into(),
            preview_attachment: None,
            urgent: false,
            priority: Some(PopupPriority::High),
            can_reply: true,
            message_seq: Some(seq),
            in_active_chat: None,
        }
    }

    fn msg_prio(
        id: &str,
        conv: &str,
        seq: u64,
        priority: PopupPriority,
        preview: &str,
    ) -> PopupPayload {
        let mut p = msg(id, conv, seq, preview);
        p.priority = Some(priority);
        p.urgent = priority == PopupPriority::Urgent;
        p
    }

    #[test]
    fn вне_чата_три_сообщения_одного_чата_занимают_три_отдельные_карточки() {
        let mut s = PopupStack::default();
        assert!(matches!(
            place_popup(&mut s, msg("m1", "c1", 1, "Привет"), "light", 1_000),
            StackPlacement::CreateNew { .. }
        ));
        assert!(matches!(
            place_popup(&mut s, msg("m2", "c1", 2, "Ты тут?"), "light", 5_000),
            StackPlacement::CreateNew { .. }
        ));
        assert!(matches!(
            place_popup(&mut s, msg("m3", "c1", 3, "Алло"), "light", 10_000),
            StackPlacement::CreateNew { .. }
        ));
        assert_eq!(s.active.len(), 3);
    }

    #[test]
    fn при_hover_или_ответе_в_активном_чате_текст_не_подменяется_растёт_только_счётчик() {
        let mut s = PopupStack::default();
        let mut m1 = msg("m1", "c1", 1, "Исходный");
        m1.in_active_chat = Some(true);
        place_popup(&mut s, m1, "light", 1_000);
        s.active[0].replying = true;

        let mut m2 = msg("m2", "c1", 5, "Новый");
        m2.in_active_chat = Some(true);
        let res = place_popup(&mut s, m2, "light", 10_000);
        match res {
            StackPlacement::UpdatedInPlace(u) => {
                assert_eq!(u.payload_json["preview"], "Исходный");
                assert_eq!(u.payload_json["id"], "m1");
                assert_eq!(u.payload_json["count"], 2);
                assert_eq!(u.payload_json["messageSeq"], 5);
                assert!(!u.reset_fade);
            }
            _ => panic!("ожидалось обновление счётчика"),
        }
        assert_eq!(s.active[0].popup_id, "m1");
        assert_eq!(s.active[0].message_seq, Some(5));
    }

    #[test]
    fn в_активном_чате_наверху_всегда_схлопывается_в_одну_карточку() {
        let mut s = PopupStack::default();
        let mut m1 = msg("m1", "c1", 1, "Первое");
        m1.in_active_chat = Some(true);
        place_popup(&mut s, m1, "light", 1_000);

        let mut m2 = msg("m2", "c1", 2, "Через две минуты");
        m2.in_active_chat = Some(true);
        let res = place_popup(&mut s, m2, "light", 130_000);
        assert!(matches!(res, StackPlacement::UpdatedInPlace(_)));
        assert_eq!(s.active.len(), 1);
        assert_eq!(s.active[0].count, 2);
    }

    #[test]
    fn приоритет_разных_людей_схлопывает_дубликаты_шумного_чата() {
        let mut s = PopupStack::default();
        place_popup(&mut s, msg("v1", "vasya", 1, "Этап 1"), "light", 1_000);
        place_popup(&mut s, msg("v2", "vasya", 2, "Этап 2"), "light", 2_000);
        place_popup(&mut s, msg("v3", "vasya", 3, "Этап 3"), "light", 3_000);
        assert_eq!(s.active.len(), 3);

        // Приходит Петя: старейший попап Васи (v1) вливается в свежий (v3), слот — Пете.
        let r_petya = place_popup(&mut s, msg("p1", "petya", 1, "От Пети"), "light", 4_000);
        match r_petya {
            StackPlacement::CreateNew {
                close_label,
                absorbed_update,
                ..
            } => {
                assert_eq!(close_label.as_deref(), Some("popup-1"));
                let upd = absorbed_update.expect("счётчик Васи должен обновиться");
                assert_eq!(upd.label, "popup-3");
                assert_eq!(upd.payload_json["count"], 2);
            }
            _ => panic!("Петя обязан получить слот"),
        }
        assert_eq!(s.active.len(), 3);

        // Приходит Маша: второй дубликат Васи (v2) вливается в v3 (count=3), слот — Маше!
        let r_masha = place_popup(&mut s, msg("ma1", "masha", 1, "От Маши"), "light", 5_000);
        match r_masha {
            StackPlacement::CreateNew {
                close_label,
                absorbed_update,
                ..
            } => {
                assert_eq!(close_label.as_deref(), Some("popup-2"));
                let upd = absorbed_update.expect("счётчик Васи должен стать 3");
                assert_eq!(upd.label, "popup-3");
                assert_eq!(upd.payload_json["count"], 3);
            }
            _ => panic!("Маша обязана получить слот"),
        }
        let mut keys: Vec<&str> = s.active.iter().map(|p| p.dismiss_key.as_str()).collect();
        keys.sort();
        assert_eq!(keys, vec!["masha", "petya", "vasya"]);
    }

    #[test]
    fn высокий_вытесняет_средний_а_средний_не_вытесняет_высокий_и_не_копит_очередь() {
        let mut s = PopupStack::default();
        // 1 срочное + 2 личных (high) занимают весь стек.
        place_popup(
            &mut s,
            msg_prio("u1", "c1", 1, PopupPriority::Urgent, "Срочно"),
            "light",
            1_000,
        );
        place_popup(
            &mut s,
            msg_prio("h1", "c2", 1, PopupPriority::High, "Личка 1"),
            "light",
            2_000,
        );
        place_popup(
            &mut s,
            msg_prio("h2", "c3", 1, PopupPriority::High, "Личка 2"),
            "light",
            3_000,
        );

        // Шквал из 20 medium-сообщений из групп: все дропаются, urgent/high нетронуты, pending пуста!
        for i in 0..20 {
            let res = place_popup(
                &mut s,
                msg_prio(
                    &format!("m{i}"),
                    &format!("grp-{i}"),
                    1,
                    PopupPriority::Medium,
                    "Группа",
                ),
                "light",
                4_000 + i,
            );
            assert!(matches!(res, StackPlacement::Dropped));
        }
        assert!(s.pending.is_empty());
        assert_eq!(s.active.len(), 3);

        // Теперь стек: 1 срочное + 1 high + 1 medium → приходит новый high: вытесняется именно medium!
        let mut s2 = PopupStack::default();
        place_popup(
            &mut s2,
            msg_prio("u1", "c1", 1, PopupPriority::Urgent, "Срочно"),
            "light",
            1_000,
        );
        place_popup(
            &mut s2,
            msg_prio("h1", "c2", 1, PopupPriority::High, "Личка"),
            "light",
            2_000,
        );
        place_popup(
            &mut s2,
            msg_prio("m1", "c3", 1, PopupPriority::Medium, "Группа"),
            "light",
            3_000,
        );

        let res = place_popup(
            &mut s2,
            msg_prio("h2", "c4", 1, PopupPriority::High, "Личка 2"),
            "light",
            4_000,
        );
        match res {
            StackPlacement::CreateNew { close_label, .. } => {
                assert_eq!(
                    close_label.as_deref(),
                    Some("popup-3"),
                    "должен вытесниться medium, не более старый high"
                );
            }
            _ => panic!("high должен вытеснить medium"),
        }
    }

    #[test]
    fn при_трёх_срочных_очередь_держит_три_свежих_high_и_выдаёт_urgent_раньше_high() {
        let mut s = PopupStack::default();
        place_popup(
            &mut s,
            msg_prio("u1", "c1", 1, PopupPriority::Urgent, "U1"),
            "light",
            1_000,
        );
        place_popup(
            &mut s,
            msg_prio("u2", "c2", 1, PopupPriority::Urgent, "U2"),
            "light",
            2_000,
        );
        place_popup(
            &mut s,
            msg_prio("u3", "c3", 1, PopupPriority::Urgent, "U3"),
            "light",
            3_000,
        );

        // Приходят 5 high-сообщений → в pending остаются ровно 3 последних (h3, h4, h5).
        for i in 1..=5 {
            let res = place_popup(
                &mut s,
                msg_prio(
                    &format!("h{i}"),
                    &format!("d{i}"),
                    1,
                    PopupPriority::High,
                    "Личка",
                ),
                "light",
                4_000 + i,
            );
            assert!(matches!(res, StackPlacement::Queued));
        }
        let ids: Vec<&str> = s.pending.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["h3", "h4", "h5"]);

        // Приходит 4-е срочное → идёт в pending, и pop_next_pending отдаёт его ПЕРВЫМ перед high!
        assert!(matches!(
            place_popup(
                &mut s,
                msg_prio("u4", "c4", 1, PopupPriority::Urgent, "U4"),
                "light",
                10_000
            ),
            StackPlacement::Queued
        ));
        assert_eq!(s.pop_next_pending().map(|p| p.id), Some("u4".into()));
        assert_eq!(s.pop_next_pending().map(|p| p.id), Some("h3".into()));
    }

    #[test]
    fn срочное_не_схлопывается_с_обычным_и_не_вытесняется() {
        let mut s = PopupStack::default();
        let u = msg_prio("u1", "c1", 1, PopupPriority::Urgent, "СРОЧНО");
        place_popup(&mut s, u, "light", 1_000);
        let res = place_popup(&mut s, msg("m2", "c1", 2, "Обычное"), "light", 6_000);
        assert!(matches!(res, StackPlacement::CreateNew { .. }));
        assert_eq!(s.active.len(), 2);
        assert!(s.active[0].urgent);
        assert!(!s.active[1].urgent);
    }

    #[test]
    fn повтор_id_не_увеличивает_счётчик() {
        let mut s = PopupStack::default();
        place_popup(&mut s, msg("m1", "c1", 1, "Привет"), "light", 1_000);
        assert!(matches!(
            place_popup(&mut s, msg("m1", "c1", 1, "Привет"), "light", 2_000),
            StackPlacement::Duplicate
        ));
        assert_eq!(s.active[0].count, 1);
    }

    #[test]
    fn remove_for_target_синхронно_убирает_непоказанный_попап_против_гонки_сборки_окна() {
        let mut s = PopupStack::default();
        let label = match place_popup(&mut s, msg("m1", "c1", 5, "Привет"), "light", 1_000) {
            StackPlacement::CreateNew { label, .. } => label,
            _ => panic!("ожидался новый попап"),
        };
        assert!(!s.active[0].shown);
        assert!(s.is_still_active(&label));

        let removed = s.remove_for_target("c1", Some(5));
        assert_eq!(removed.len(), 1);
        assert!(!s.is_still_active(&label));
    }

    #[test]
    fn повышение_приоритета_in_place_выставляет_priority_changed_для_перестановки_стека() {
        let mut s = PopupStack::default();
        let mut m1 = msg_prio("m1", "c1", 1, PopupPriority::Medium, "Группа");
        m1.in_active_chat = Some(true);
        place_popup(&mut s, m1, "light", 1_000);

        // Второе Medium-сообщение того же открытого чата приоритет не меняет.
        let mut m2 = msg_prio("m2", "c1", 2, PopupPriority::Medium, "Ещё");
        m2.in_active_chat = Some(true);
        match place_popup(&mut s, m2, "light", 2_000) {
            StackPlacement::UpdatedInPlace(u) => assert!(!u.priority_changed),
            _ => panic!("ожидался UpdatedInPlace"),
        }

        // @упоминание (High) в том же открытом чате повышает приоритет и требует reposition_all.
        let mut m3 = msg_prio("m3", "c1", 3, PopupPriority::High, "@Ты");
        m3.in_active_chat = Some(true);
        match place_popup(&mut s, m3, "light", 3_000) {
            StackPlacement::UpdatedInPlace(u) => assert!(u.priority_changed),
            _ => panic!("ожидался UpdatedInPlace"),
        }
        assert_eq!(s.active[0].priority, PopupPriority::High);
    }
}
