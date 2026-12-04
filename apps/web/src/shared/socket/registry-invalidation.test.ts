import { describe, expect, it, vi } from 'vitest';

import { registryKeys } from '../registries/api/registries-api.js';
import { pushRegistryKeys } from './registry-invalidation.js';

/**
 * Юнит-тесты роутера WS-событий модуля «Реестры» (CTR-05).
 */
describe('pushRegistryKeys (CTR-05)', () => {
  it('игнорирует события других модулей', () => {
    const batcher = { push: vi.fn() };
    expect(pushRegistryKeys(batcher as never, 'task.updated', {})).toBe(false);
    expect(batcher.push).not.toHaveBeenCalled();
  });

  it('точечно инвалидирует строки, деталь и lookup реестра при изменении строки', () => {
    const batcher = { push: vi.fn() };
    expect(pushRegistryKeys(batcher as never, 'registry.row_updated', { registryId: 'r1' })).toBe(
      true,
    );
    expect(batcher.push).toHaveBeenCalledWith(registryKeys.rowsRoot('r1'), 'feed');
    expect(batcher.push).toHaveBeenCalledWith(registryKeys.detail('r1'), 'list');
    expect(batcher.push).toHaveBeenCalledWith([...registryKeys.all, 'lookup', 'r1'], 'list');
  });

  it('без registryId на событии строки сбрасывает корень registryKeys.all', () => {
    const batcher = { push: vi.fn() };
    expect(pushRegistryKeys(batcher as never, 'registry.row_deleted', {})).toBe(true);
    expect(batcher.push).toHaveBeenCalledWith(registryKeys.all, 'list');
  });

  it('при изменении метаданных реестра обновляет списки, права доступа и деталь', () => {
    const batcher = { push: vi.fn() };
    expect(pushRegistryKeys(batcher as never, 'registry.updated', { registryId: 'r2' })).toBe(true);
    expect(batcher.push).toHaveBeenCalledWith([...registryKeys.all, 'list'], 'list');
    expect(batcher.push).toHaveBeenCalledWith(registryKeys.accessSummary(), 'list');
    expect(batcher.push).toHaveBeenCalledWith(registryKeys.detail('r2'), 'feed');
  });
});
