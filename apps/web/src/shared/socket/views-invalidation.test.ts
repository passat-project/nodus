import { describe, expect, it, vi } from 'vitest';
import { VIEWS_EVENTS } from '@nodus/contracts';

import { savedViewsKeys } from '../views/list-ext/saved-views-api.js';
import type { InvalidationTier, KeyBatcher } from './invalidation-batcher.js';
import { flushViewsWorkspaceEntityKey, pushViewsKeys } from './views-invalidation.js';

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

  it('при общем фильтре сущности (viewKey === entity или tasks) инвалидирует workspace только этой сущности', () => {
    const { batcher, pushed } = batcherOf();
    pushViewsKeys(batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, {
      viewKey: 'employee',
      entity: 'employee',
      kind: 'filter',
    });
    expect(pushed).toEqual([
      {
        key: JSON.stringify([...savedViewsKeys.all, 'workspace-entity', 'employee']),
        tier: 'list',
      },
      { key: JSON.stringify(savedViewsKeys.journal('employee')), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.catalog('employee')), tier: 'list' },
    ]);

    const taskBatch = batcherOf();
    pushViewsKeys(taskBatch.batcher, VIEWS_EVENTS.COMPANY_FILTERS_CHANGED, {
      viewKey: 'tasks',
      entity: 'task',
      kind: 'filter',
    });
    expect(taskBatch.pushed).toEqual([
      { key: JSON.stringify([...savedViewsKeys.all, 'workspace-entity', 'task']), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.journal('task')), tier: 'list' },
      { key: JSON.stringify(savedViewsKeys.catalog('task')), tier: 'list' },
    ]);

    const invalidateQueries = vi.fn();
    const fakeClient = { invalidateQueries } as unknown as Parameters<
      typeof flushViewsWorkspaceEntityKey
    >[0];
    expect(flushViewsWorkspaceEntityKey(fakeClient, ['views', 'journal', 'task'])).toBe(false);
    expect(flushViewsWorkspaceEntityKey(fakeClient, ['views', 'workspace-entity', 'task'])).toBe(
      true,
    );
    const callArg = invalidateQueries.mock.calls[0]?.[0] as {
      queryKey: unknown[];
      predicate: (q: { queryKey: unknown[] }) => boolean;
    };
    expect(callArg.queryKey).toEqual(['views', 'workspace']);
    expect(callArg.predicate({ queryKey: ['views', 'workspace', 'tasks.list', 'task'] })).toBe(
      true,
    );
    expect(
      callArg.predicate({ queryKey: ['views', 'workspace', 'projects.list', 'project'] }),
    ).toBe(false);
  });
});
