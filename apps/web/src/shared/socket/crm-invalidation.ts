import type { QueryClient } from '@tanstack/react-query';
import { CRM_EVENTS } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Полный набор WS-событий модуля CRM (W14-15). */
const CRM_EVENTS_SET = new Set<string>(Object.values(CRM_EVENTS));

/** События карточки контрагента, меняющие отображение связанных писем и проектов. */
const RELATED_REFRESH_EVENTS = new Set<string>([
  CRM_EVENTS.COUNTERPARTY_UPDATED,
  CRM_EVENTS.COUNTERPARTY_ARCHIVED,
  CRM_EVENTS.COUNTERPARTY_RESTORED,
  CRM_EVENTS.COUNTERPARTY_DELETED,
]);

/**
 * Инвалидирует кэши контрагентов и связанных сущностей (письма, проекты) по WS-событиям CRM.
 * Возвращает `true`, если событие относится к CRM и обработано здесь.
 */
export function pushCrmKeys(
  batcher: KeyBatcher,
  queryClient: QueryClient,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!CRM_EVENTS_SET.has(type)) return false;

  const counterpartyId = typeof payload.counterpartyId === 'string' ? payload.counterpartyId : null;
  if (type === CRM_EVENTS.COUNTERPARTY_DELETED && counterpartyId) {
    queryClient.removeQueries({ queryKey: counterpartiesKeys.detail(counterpartyId) });
  }

  // Точечная инвалидация реестра, подсказок и изменённой карточки контрагента без перезапроса чужих карточек.
  batcher.push([...counterpartiesKeys.all, 'pages'], 'list');
  batcher.push([...counterpartiesKeys.all, 'options'], 'list');
  if (counterpartyId && type !== CRM_EVENTS.COUNTERPARTY_DELETED) {
    batcher.push(counterpartiesKeys.detail(counterpartyId), 'list');
  }

  if (RELATED_REFRESH_EVENTS.has(type)) {
    batcher.push(lettersKeys.lists(), 'list');
    batcher.push(lettersKeys.detailsAll(), 'list');
    batcher.push(projectsKeys.journals(), 'list');
    batcher.push(projectsKeys.options(), 'list');
    batcher.push(projectsKeys.detailsAll(), 'list');
  }

  return true;
}
