import { describe, expect, it, vi } from 'vitest';
import { VIEWS_EVENTS } from '@nodus/contracts';

import { savedViewsKeys } from '../views/list-ext/saved-views-api.js';
import type { InvalidationTier, KeyBatcher } from './invalidation-batcher.js';
import { pushViewsKeys } from './views-invalidation.js';

/** Создаёт тестовый батчер, фиксирующий пары ключ/ярус. */
function batcherOf(): {
  batcher: KeyBatcher;
  pushed: { key: string; tier: InvalidationTier }[];
} {
  const pushed: { key: string; tier: InvalidationTier }[] = [];
  const batcher: KeyBatcher = {
    push: (key, tier) => {
      pushed.push({ key: JSON.stringify(key), tier });
    },
    flush: vi.fn(),
    dispose: vi.fn(),
  };
  return { batcher, pushed };
}

describe('pushViewsKeys — таргетированная WS-инвалидация фильтров (#1319)', () => {
  it('игнорирует чужие события', () => {
    const { batcher, pushed } = batcherOf();
    expect(pushViewsKeys(batcher, 'task.updated', {})).toBe(false);
    expect(pushed).toHaveLength(0);
  });

  it('при kind="defaults" инвалидирует только workspace конкретной поверхности в ярусе list', () => {
    const { batcher, pushed } = batcherOf();
    const handled = pushViewsKeys(batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, {
      viewKey: 'tasks.list',
      entity: 'task',
      kind: 'defaults',
    });
    expect(handled).toBe(true);
    expect(pushed).toEqual([
      {
        key: JSON.stringify([...savedViewsKeys.all, 'workspace', 'tasks.list', 'task']),
        tier: 'list',
      },
    ]);
  });

  it('при kind="filter" добавляет journal и catalog в ярусе list', () => {
    const { batcher, pushed } = batcherOf();
    pushViewsKeys(batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, {
      viewKey: 'projects.list',
      entity: 'project',
      kind: 'filter',
    });
    expect(pushed).toEqual([
      {
        key: JSON.stringify([...savedViewsKeys.all, 'workspace', 'projects.list', 'project']),
        tier: 'list',
      },
      { key: JSON.stringify(savedViewsKeys.journal('project')), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.catalog('project')), tier: 'list' },
    ]);
  });

  it('при невалидном payload откатывается на savedViewsKeys.all в ярусе list', () => {
    const { batcher, pushed } = batcherOf();
    const handled = pushViewsKeys(batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, { bad: true });
    expect(handled).toBe(true);
    expect(pushed).toEqual([{ key: JSON.stringify(savedViewsKeys.all), tier: 'list' }]);
  });

  it('при общем фильтре сущности (viewKey === entity) инвалидирует весь префикс workspace', () => {
    const { batcher, pushed } = batcherOf();
    pushViewsKeys(batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, {
      viewKey: 'employee',
      entity: 'employee',
      kind: 'filter',
    });
    expect(pushed).toEqual([
      { key: JSON.stringify([...savedViewsKeys.all, 'workspace']), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.journal('employee')), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.catalog('employee')), tier: 'list' },
    ]);
  });
});
