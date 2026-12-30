import { KB_EVENTS } from '@nodus/contracts';

import { kbKeys } from '../api/kb-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Полный набор WS-событий модуля «База знаний» (#1709). */
const KB_EVENTS_SET = new Set<string>(Object.values(KB_EVENTS));

/** События пространства, способные изменить видимость дерева и статей. */
const SPACE_VISIBILITY_EVENTS = new Set<string>([
  KB_EVENTS.SPACE_ACCESS_CHANGED,
  KB_EVENTS.SPACE_ARCHIVED,
  KB_EVENTS.SPACE_RESTORED,
]);

/** События страниц, способные изменить счётчик опубликованных статей `pageCount` в списке баз. */
const PAGE_COUNT_EVENTS = new Set<string>([
  KB_EVENTS.PAGE_CREATED,
  KB_EVENTS.PAGE_PUBLISHED,
  KB_EVENTS.PAGE_ARCHIVED,
  KB_EVENTS.PAGE_RESTORED,
  KB_EVENTS.PAGE_DELETED,
]);

/** События дерева, способные изменить статус или крошки дочерних статей под папкой (#1709, #2039). */
const SUBTREE_AFFECTING_EVENTS = new Set<string>([
  KB_EVENTS.PAGE_ARCHIVED,
  KB_EVENTS.PAGE_MOVED,
  KB_EVENTS.PAGE_RESTORED,
]);

/**
 * Точечная инвалидация кэша модуля «База знаний» по WS-событиям (I4, #1709).
 * Для списков баз используется узкий префикс `kbKeys.spacesLists()`, чтобы события одной базы
 * не сносили карточки и деревья других открытых баз и не вызывали двойной рефетч.
 */
export function pushKbKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!KB_EVENTS_SET.has(type)) return false;

  const spaceId = typeof payload.spaceId === 'string' ? payload.spaceId : null;
  const pageId = typeof payload.pageId === 'string' ? payload.pageId : null;
  const projectId = typeof payload.projectId === 'string' ? payload.projectId : null;

  if (type === KB_EVENTS.SPACE_LINKED || type === KB_EVENTS.SPACE_UNLINKED) {
    if (projectId) batcher.push(kbKeys.project(projectId), 'feed');
    return true;
  }

  if (type.startsWith('kb.space.')) {
    batcher.push(kbKeys.spacesLists(), 'list');
    if (spaceId) batcher.push(kbKeys.space(spaceId), 'feed');
    if (projectId) batcher.push(kbKeys.project(projectId), 'list');
    if (SPACE_VISIBILITY_EVENTS.has(type)) {
      if (spaceId) {
        batcher.push(kbKeys.tree(spaceId, false), 'list');
        batcher.push(kbKeys.tree(spaceId, true), 'list');
      }
      batcher.push(kbKeys.pages(), 'list');
    }
    return true;
  }

  // События страниц и папок (`kb.page.*`).
  if (PAGE_COUNT_EVENTS.has(type)) {
    batcher.push(kbKeys.spacesLists(), 'list');
  }
  if (spaceId) {
    batcher.push(kbKeys.tree(spaceId, false), 'list');
    batcher.push(kbKeys.tree(spaceId, true), 'list');
  }
  if (SUBTREE_AFFECTING_EVENTS.has(type) || payload.affectsSubtree === true) {
    batcher.push(kbKeys.pages(), 'list');
  }
  if (pageId) {
    batcher.push(kbKeys.page(pageId), 'feed');
    batcher.push(kbKeys.revisions(pageId), 'list');
  }
  return true;
}
