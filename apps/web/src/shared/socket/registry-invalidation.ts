import { registryKeys } from '../registries/api/registries-api.js';
import type { EchoAwareBatcher } from './echo-batcher.js';

/**
 * Роутер WS-событий модуля «Реестры» (CTR-05):
 * - создание/правка/архивация самого реестра — обновляет списки, сводку доступа и карточку;
 * - создание/правка/удаление строки — точечно обновляет строки затронутого `registryId`
 *   и его справочные lookup-списки без полной перезагрузки всех реестров.
 */
export function pushRegistryKeys(
  batcher: EchoAwareBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!type.startsWith('registry.')) return false;
  const registryId = typeof payload.registryId === 'string' ? payload.registryId : null;

  if (
    type === 'registry.row_created' ||
    type === 'registry.row_updated' ||
    type === 'registry.row_deleted' ||
    type === 'registry.row_annulled'
  ) {
    if (registryId) {
      batcher.push(registryKeys.rowsRoot(registryId), 'feed');
      batcher.push(registryKeys.detail(registryId), 'list');
      batcher.push([...registryKeys.all, 'lookup', registryId], 'list');
    } else {
      batcher.push(registryKeys.all, 'list');
    }
    return true;
  }

  // Изменение метаданных самого реестра (registry.created / updated / archived).
  batcher.push([...registryKeys.all, 'list'], 'list');
  batcher.push(registryKeys.accessSummary(), 'list');
  if (registryId) {
    batcher.push(registryKeys.detail(registryId), 'feed');
  }
  return true;
}
