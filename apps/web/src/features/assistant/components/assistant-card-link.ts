/**
 * Разбор внутренней ссылки карточки из markdown/строки инструмента (#897,
 * находка security-ревью 17.11.2026): href приходит из недоверенного текста
 * (ответ модели пересказывает письма и сообщения), а id подставляется в путь
 * API карточки (`/tasks/<id>`). Поэтому принимаем ТОЛЬКО относительный
 * `?cards=kind:<uuid>`: внешний URL с `cards=` — не карточка, произвольная
 * строка в id — отказ (path traversal в аутентифицированный GET).
 */

import { isEntityId } from '../../../shared/lib/entity-id.js';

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
export interface AssistantKbPageRef {
  pageId: string;
  headingSlug?: string;
}

/** Строгий формат пути статьи БЗ (защита от open redirect и path traversal). */
const KB_PAGE_HREF_RE = /^\/company\/kb\/pages\/([0-9a-f-]{36})(?:#([a-z0-9]+(?:-[a-z0-9]+)*))?$/i;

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

/** `/company/kb/pages/<uuid>[#<slug>]` → ref; любой другой адрес или не-UUID → null. */
export function kbPageRefFromHref(href: string): AssistantKbPageRef | null {
  const match = KB_PAGE_HREF_RE.exec(href);
  if (!match) return null;
  const pageId = match[1]!;
  if (!isEntityId(pageId)) return null;
  const headingSlug = match[2] ? match[2].toLowerCase() : undefined;
  return headingSlug ? { pageId, headingSlug } : { pageId };
}

/** Любая проверенная внутренняя ссылка ассистента (карточка сущности или статья БЗ). */
export function isInternalAssistantHref(href: string): boolean {
  return cardRefFromHref(href) !== null || kbPageRefFromHref(href) !== null;
}
