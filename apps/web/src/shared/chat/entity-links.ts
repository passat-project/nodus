/** Парсер ссылок на сущности в тексте сообщений (модель v2 корреспонденции,
 *  вердикт владельца 22.09.2026: пересылка писем запрещена — вместо неё
 *  ссылка, которая разворачивается в чате карточкой-превью).
 *
 *  Распознаются две формы:
 *  - канонический URI сущности `portal://<вид>/<uuid>` (api-conventions);
 *  - веб deep-link стека карточек `…?cards=<вид>:<uuid>,…` (to, что копирует
 *    «Копировать ссылку» меню строк/карточек — card-link.ts).
 *  Парсер вид-независим: какие виды разворачивать превью — решает реестр
 *  link-previews (фичи регистрируют свои компоненты). */

import { ENTITY_ID_PATTERN } from '../lib/entity-id.js';

const LINK_RE = new RegExp(
  `portal://([a-z_]+)/(${ENTITY_ID_PATTERN})|https?://\\S*cards=\\S*`,
  'g',
);
const CARD_REF_RE = new RegExp(`([a-z_]+):(${ENTITY_ID_PATTERN})`, 'g');

/** Символы хвостовой пунктуации, которые не относятся к URL (единый канон с `firstHttpUrl`). */
const TRAILING_PUNCT_RE = /[.,;:!?)\]}'>"]+$/;

export type MessageSegment =
  { kind: 'text'; value: string } | { kind: 'entity'; entity: string; id: string };

/** Расширенный сегмент с исходной подстрокой URL, чтобы для незарегистрированного
 *  вида сущности инлайн-рендер мог оставить исходную ссылку без потерь. */
export type EntityTokenSegment =
  { kind: 'text'; value: string } | { kind: 'entity'; entity: string; id: string; raw: string };

/**
 * Разбить текст на текстовые сегменты и сущности-ссылки с сохранением исходного URL
 * и бережным сохранением хвостовой пунктуации (запятая/точка/скобка после ссылки
 * остаётся обычным текстом, а не проглатывается ссылкой).
 */
export function parseEntityTokens(text: string): EntityTokenSegment[] {
  if (!text.includes('portal://') && !text.includes('cards=')) {
    return text.length > 0 ? [{ kind: 'text', value: text }] : [];
  }
  const segments: EntityTokenSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(LINK_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push({ kind: 'text', value: text.slice(cursor, start) });
    const [matched, portalKind, portalId] = match;
    if (portalKind && portalId) {
      segments.push({ kind: 'entity', entity: portalKind, id: portalId, raw: matched });
      cursor = start + matched.length;
    } else {
      // Отделяем хвостовую пунктуацию, чтобы «см. https://...?cards=task:..., ок» сохраняло запятую.
      const cleanRaw = matched.replace(TRAILING_PUNCT_RE, '');
      const cardsIdx = cleanRaw.indexOf('cards=');
      let cards = cardsIdx === -1 ? '' : cleanRaw.slice(cardsIdx + 'cards='.length);
      // Декодируем `%3A`/`%2C` из адресной строки («скрепка сверху» в десктопе/браузере, #1961).
      const ampIdx = cards.indexOf('&');
      if (ampIdx !== -1) cards = cards.slice(0, ampIdx);
      const hashIdx = cards.indexOf('#');
      if (hashIdx !== -1) cards = cards.slice(0, hashIdx);
      try {
        cards = decodeURIComponent(cards);
      } catch {
        // Некорректная %-последовательность — парсим как есть.
      }
      const refs = [...cards.matchAll(CARD_REF_RE)];
      if (refs.length === 0) {
        segments.push({ kind: 'text', value: cleanRaw });
      } else {
        for (const ref of refs) {
          segments.push({
            kind: 'entity',
            entity: ref[1] as string,
            id: ref[2] as string,
            raw: cleanRaw,
          });
        }
      }
      cursor = start + cleanRaw.length;
    }
  }
  if (cursor < text.length) segments.push({ kind: 'text', value: text.slice(cursor) });
  return segments.filter((s) => s.kind !== 'text' || s.value.length > 0);
}

/** Разбить текст на текстовые сегменты и сущности-ссылки (сырые URI из
 *  текста убираются — их заменит превью). Пустых текстовых сегментов нет. */
export function parseEntityLinks(text: string): MessageSegment[] {
  if (!text.includes('portal://') && !text.includes('cards=')) {
    return [{ kind: 'text', value: text }];
  }
  return parseEntityTokens(text).map((s) =>
    s.kind === 'entity' ? { kind: 'entity', entity: s.entity, id: s.id } : s,
  );
}
