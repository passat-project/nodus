//! Умная политика стека десктопных попапов (#1460): чистые решения без Tauri,
//! проверяемые unit-тестами без окон и WebView2.
//!
//! Три правила поверх базового стека `MAX_STACK = 3`:
//! 1. **Схлопывание в поток (≤ 60 с) или в открытом активном чате (`in_active_chat`):**
//!    повторное обычное сообщение того же чата обновляет уже висящий попап in-place
//!    (свежий текст + счётчик `count` → бейдж `+N`), не плодя второе окно. При
//!    `hover`/`replying` текст и цель ответа не подменяются — растёт только счётчик.
//! 2. **Раздельные этапы (> 60 с при неактивности):** пока есть свободные слоты,
//!    новое сообщение создаёт отдельный попап — вернувшись, пользователь видит этапы.
//! 3. **Приоритет разных чатов при полном стеке:** когда все 3 слота заняты,
//!    сначала схлопывается дубликат чата, занявшего ≥ 2 слотов (его старейший
//!    спокойный попап вливается в более свежий попап того же чата с суммированием
//!    `count` и `max(message_seq)`), освобождая слот новому человеку. Только если
//!    все 3 слота заняты разными чатами — штатное вытеснение старейшего спокойного.
//!    Срочные (`urgent`) не схлопываются и не вытесняются никогда.

use std::collections::HashMap;

use crate::bridge::PopupPayload;
use crate::fade_policy::FadePolicy;
use crate::popups::{payload_to_json, ActivePopup, PopupStack};

/// Окно схлопывания сообщений одного потока из одной беседы (60 секунд, #1460).
pub(crate) const COLLAPSE_WINDOW_MS: u64 = 60_000;

/// Обновление уже открытого попапа без пересоздания окна WebView2.
pub(crate) struct PopupInPlaceUpdate {
    pub(crate) label: String,
    pub(crate) payload_json: serde_json::Value,
    pub(crate) reset_fade: bool,
}

/// Действие, которое должен исполнить `popups::show` после решения политики стека.
pub(crate) enum StackPlacement {
    /// Повтор уже висящего или ждущего `id` — ничего не делаем.
    Duplicate,
    /// Сообщение схлопнулось в существующий попап этого же чата.
    UpdatedInPlace(PopupInPlaceUpdate),
    /// Стек полон активными/срочными — попап ушёл в очередь ожидания.
    Queued,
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
/// схлопывания (активный открытый чат наверху ИЛИ пауза ≤ 60 с).
fn find_collapse_index(
    active: &[ActivePopup],
    payload: &PopupPayload,
    now_ms: u64,
) -> Option<usize> {
    if payload.urgent || payload.conversation_id.is_none() {
        return None;
    }
    let key = payload.dismiss_key();
    let in_active_chat = payload.in_active_chat.unwrap_or(false);
    // Берём самый свежий не-срочный попап этой беседы.
    let (idx, target) = active
        .iter()
        .enumerate()
        .filter(|(_, p)| !p.urgent && p.dismiss_key == key)
        .max_by_key(|(_, p)| p.counter)?;
    if in_active_chat || now_ms.saturating_sub(target.last_message_ms) <= COLLAPSE_WINDOW_MS {
        Some(idx)
    } else {
        None
    }
}

/// Ищет пару `(victim_idx, absorber_idx)` для освобождения слота при полном стеке:
/// выбирает источник (`dismiss_key`) с наибольшим числом не-срочных попапов (≥ 2),
/// у которого есть хотя бы один спокойный (`!hover && !replying`) дубликат.
/// Старейший спокойный (`victim`) вливается в самый свежий другой попап того же
/// источника (`absorber`), освобождая слот новому чату без потери счётчика.
fn find_duplicate_collapse(active: &[ActivePopup]) -> Option<(usize, usize)> {
    let mut by_key: HashMap<&str, Vec<usize>> = HashMap::new();
    for (idx, p) in active.iter().enumerate() {
        if !p.urgent && !p.dismiss_key.is_empty() {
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

    // 1. Схлопывание в существующий попап того же чата (в активном чате наверху или ≤ 60 с).
    if let Some(idx) = find_collapse_index(&s.active, &payload, now_ms) {
        let target = &mut s.active[idx];
        target.count = target.count.saturating_add(1);
        target.last_message_ms = now_ms;
        target.message_seq = max_seq(target.message_seq, payload.message_seq);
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
        });
    }

    // 2. Если стек полон — освобождаем слот: сначала схлопыванием дубликатов одного
    //    чата (приоритет разных людей), затем штатным вытеснением старейшего спокойного.
    let mut close_label: Option<String> = None;
    let mut absorbed_update: Option<PopupInPlaceUpdate> = None;
    if s.free_slot().is_none() {
        if let Some((victim_idx, absorber_idx)) = find_duplicate_collapse(&s.active) {
            let victim_label = s.active[victim_idx].label.clone();
            let victim_count = s.active[victim_idx].count;
            let victim_seq = s.active[victim_idx].message_seq;
            {
                let absorber = &mut s.active[absorber_idx];
                absorber.count = absorber.count.saturating_add(victim_count);
                absorber.message_seq = max_seq(absorber.message_seq, victim_seq);
                patch_payload_count(&mut absorber.payload, absorber.count, absorber.message_seq);
                absorbed_update = Some(PopupInPlaceUpdate {
                    label: absorber.label.clone(),
                    payload_json: absorber.payload.clone(),
                    reset_fade: false,
                });
            }
            s.active.retain(|p| p.label != victim_label);
            close_label = Some(victim_label);
        } else if let Some(victim) = s.eviction_victim() {
            s.active.retain(|p| p.label != victim);
            close_label = Some(victim);
        } else {
            s.pending.push_back(payload);
            return StackPlacement::Queued;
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
        urgent: payload.urgent,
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
            can_reply: true,
            message_seq: Some(seq),
            in_active_chat: None,
        }
    }

    #[test]
    fn поток_в_пределах_60с_схлопывается_в_один_попап_со_свежим_превью() {
        let mut s = PopupStack::default();
        assert!(matches!(
            place_popup(&mut s, msg("m1", "c1", 1, "Привет"), "light", 1_000),
            StackPlacement::CreateNew { .. }
        ));
        let res = place_popup(&mut s, msg("m2", "c1", 2, "Ты тут?"), "light", 25_000);
        match res {
            StackPlacement::UpdatedInPlace(u) => {
                assert_eq!(u.payload_json["preview"], "Ты тут?");
                assert_eq!(u.payload_json["id"], "m2");
                assert_eq!(u.payload_json["count"], 2);
                assert_eq!(u.payload_json["messageSeq"], 2);
                assert!(u.reset_fade);
            }
            _ => panic!("ожидалось обновление in-place"),
        }
        assert_eq!(s.active.len(), 1);
        assert_eq!(s.active[0].count, 2);
        assert_eq!(s.active[0].message_seq, Some(2));
    }

    #[test]
    fn при_hover_или_ответе_текст_не_подменяется_растёт_только_счётчик() {
        let mut s = PopupStack::default();
        place_popup(&mut s, msg("m1", "c1", 1, "Исходный"), "light", 1_000);
        s.active[0].replying = true;

        let res = place_popup(&mut s, msg("m2", "c1", 5, "Новый"), "light", 10_000);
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
    fn в_активном_чате_наверху_схлопывается_даже_после_паузы_больше_минуты() {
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
    fn пауза_больше_60с_при_неактивности_создаёт_отдельный_этап() {
        let mut s = PopupStack::default();
        place_popup(&mut s, msg("m1", "c1", 1, "Этап 1"), "light", 1_000);
        let res = place_popup(&mut s, msg("m2", "c1", 2, "Этап 2"), "light", 65_000);
        assert!(matches!(res, StackPlacement::CreateNew { .. }));
        assert_eq!(s.active.len(), 2);
    }

    #[test]
    fn приоритет_разных_людей_схлопывает_дубликаты_шумного_чата() {
        let mut s = PopupStack::default();
        // Вася прислал в 3 этапа (пауза > 60 с), занял все 3 слота.
        place_popup(&mut s, msg("v1", "vasya", 1, "Этап 1"), "light", 1_000);
        place_popup(&mut s, msg("v2", "vasya", 2, "Этап 2"), "light", 70_000);
        place_popup(&mut s, msg("v3", "vasya", 3, "Этап 3"), "light", 140_000);
        assert_eq!(s.active.len(), 3);

        // Приходит Петя: старейший попап Васи (v1) вливается в свежий (v3), слот — Пете.
        let r_petya = place_popup(&mut s, msg("p1", "petya", 1, "От Пети"), "light", 150_000);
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

        // Приходит Маша: второй дубликат Васи (v2) вливается в v3 (итого count=3), слот — Маше!
        let r_masha = place_popup(&mut s, msg("ma1", "masha", 1, "От Маши"), "light", 160_000);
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
        // На экране ровно три разных человека: Вася (count=3), Петя (1), Маша (1)!
        let mut keys: Vec<&str> = s.active.iter().map(|p| p.dismiss_key.as_str()).collect();
        keys.sort();
        assert_eq!(keys, vec!["masha", "petya", "vasya"]);
    }

    #[test]
    fn срочное_не_схлопывается_с_обычным_и_не_вытесняется() {
        let mut s = PopupStack::default();
        let mut u = msg("u1", "c1", 1, "СРОЧНО");
        u.urgent = true;
        place_popup(&mut s, u, "light", 1_000);
        // Обычное из того же чата через 5 с — отдельное окно, срочное не трогаем.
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
}
