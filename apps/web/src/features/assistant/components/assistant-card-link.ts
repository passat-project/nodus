/**
 * Разбор внутренней ссылки карточки из markdown/строки инструмента (#897,
 * находка security-ревью 17.11.2026): href приходит из недоверенного текста
 * (ответ модели пересказывает письма и сообщения), а id подставляется в путь
 * API карточки (`/tasks/<id>`). Поэтому принимаем ТОЛЬКО относительный
 * `?cards=kind:<uuid>`: внешний URL с `cards=` — не карточка, произвольная
 * строка в id — отказ (path traversal в аутентифицированный GET).
 */

import { isEntityId } from '../../../shared/lib/entity-id.js';
import { parseKbPageHref, type KbPageRef } from '../../../shared/lib/kb-page-link.js';

/** Виды, которые присылает сервер (`ui.open_entity`) и понимает мост каркаса. */
const CARD_KINDS = new Set([
  'task',
  'project',
  'letter',
  'employee',
  'counterparty',
  'conversation',
  'messenger',
]);

export interface AssistantCardRef {
  kind: string;
  id: string;
}

/** Разобранная внутренняя ссылка на статью БЗ с опциональным якорем главы (#1209). */
export type AssistantKbPageRef = KbPageRef;

/** `?cards=task:<uuid>` → ref; внешний адрес, чужой вид или не-UUID → null. */
export function cardRefFromHref(href: string): AssistantCardRef | null {
  if (!/^\/?\?/.test(href)) return null;
  const query = href.slice(href.indexOf('?') + 1);
  const value = new URLSearchParams(query).get('cards');
  // Несколько карточек в адресе не поддерживаем: у ассистента одна сущность.
  const ref = value?.split(',').at(-1) ?? '';
  const separator = ref.indexOf(':');
  if (separator <= 0) return null;
  const kind = ref.slice(0, separator);
  const id = ref.slice(separator + 1);
  if (!CARD_KINDS.has(kind) || !isEntityId(id)) return null;
  return { kind, id };
}

/**
 * `/company/kb/pages/<uuid>[#<slug>]` и легаси `/kb/pages/<uuid>[#<slug>]` → ref;
 * разбор общий с рендерером БЗ (#1543, #1561), любой другой адрес или не-UUID → null.
 */
export function kbPageRefFromHref(href: string): AssistantKbPageRef | null {
  return parseKbPageHref(href);
}

/** Любая проверенная внутренняя ссылка ассистента (карточка сущности или статья БЗ). */
export function isInternalAssistantHref(href: string): boolean {
  return cardRefFromHref(href) !== null || kbPageRefFromHref(href) !== null;
}
