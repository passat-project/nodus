/**
 * Канон пути статьи БЗ и нормализация легаси-ссылок `/kb/...` (#1543, #1561):
 * один разбор на рендерер БЗ и ссылки ассистента — форматы не расходятся,
 * а недоверенный href проверяется в одном месте.
 */

import { ENTITY_ID_PATTERN } from './entity-id.js';

export interface KbPageRef {
  pageId: string;
  headingSlug?: string;
}

/** Строгий путь статьи БЗ: канон `/company/kb/pages/...` или легаси `/kb/pages/...` (#1561). */
const KB_PAGE_HREF_RE = new RegExp(
  `^(?:/company)?/kb/pages/(${ENTITY_ID_PATTERN})(?:#([a-z0-9]+(?:-[a-z0-9]+)*))?$`,
  'i',
);

/** Легаси `/kb/pages|spaces/<uuid>[#slug]` — ровно те формы, что нормализует рендерер БЗ (#1543). */
const KB_LEGACY_HREF_RE = /^\/kb\/(?:pages|spaces)\/[0-9a-f-]{36}(?:#[a-z0-9]+(?:-[a-z0-9]+)*)?$/i;

/** Легаси-адрес раздела БЗ → канон `/company/kb/...`; прочие адреса не трогаем (#1543). */
export function normalizeKbHref(href: string): string {
  return KB_LEGACY_HREF_RE.test(href) ? `/company${href.toLowerCase()}` : href;
}

/**
 * `/company/kb/pages/<uuid>[#<slug>]` или легаси `/kb/pages/<uuid>[#<slug>]` → ref;
 * внешний URL, чужой путь, не-UUID или path traversal в якоре → null (#1561).
 */
export function parseKbPageHref(href: string): KbPageRef | null {
  const match = KB_PAGE_HREF_RE.exec(normalizeKbHref(href));
  if (!match) return null;
  const headingSlug = match[2] ? match[2].toLowerCase() : undefined;
  return headingSlug ? { pageId: match[1]!, headingSlug } : { pageId: match[1]! };
}
