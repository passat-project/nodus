import { describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

import { TaskRefReaderProvider } from './task-ref-reader.provider.js';

/** Проверяет оценку `filterTree` задач: `DECIDED_JOIN`, индекс стадий, `hiddenProjectIds` и фичефлаг (#1749). */
describe('TaskRefReaderProvider filterTree (#1749)', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000001', permissions: [] as string[] };
  const secretProjectId = '00000000-0000-4000-8000-000000000099';
  const stageId = '00000000-0000-4000-8000-000000000010';
  const baseViewer = {
    id: actor.id,
    permissions: [],
    subordinateIds: [],
    visibleProjectIds: [],
    hiddenProjectIds: [secretProjectId],
  };

  function makeProvider(opts: { tasksEnabled?: boolean } = {}) {
    const queryRaw = vi.fn().mockResolvedValue([{ count: 3, id: 't-1' }]);
    const liveStageFlags = vi.fn(async () => [
      { id: stageId, systemState: 'closed', flags: { outcome: 'done', resultIssued: true } },
    ]);
    const featureFlags = {
      isEnabled: vi.fn(async () => opts.tasksEnabled ?? true),
    };
    const provider = new TaskRefReaderProvider(
      { $queryRaw: queryRaw } as never,
      { visibleIds: vi.fn(async () => []) } as never,
      { resolve: vi.fn(async () => baseViewer) } as never,
      featureFlags as never,
      { liveStageFlags } as never,
    );
    return { provider, queryRaw, liveStageFlags, featureFlags };
  }

  it('возвращает 0 / пустой Set при выключенном фичефлаге tasks', async () => {
    const { provider, queryRaw } = makeProvider({ tasksEnabled: false });
    const ctx = {
      actor,
      filterTree: null,
      defs: new Map(),
      resolvedActors: { userIdsByToken: new Map(), deptIdsByToken: new Map() },
    };
    expect(await provider.countMatchingFilter(ctx)).toBe(0);
    expect(
      await provider.filterMatchingIds(['00000000-0000-4000-8000-000000000020'], {
        ...ctx,
        filterTree: { kind: 'group', logic: 'and', items: [] },
      }),
    ).toEqual(new Set());
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('добавляет DECIDED_JOIN, индекс стадий и маскирует hiddenProjectIds в SQL', async () => {
    const { provider, queryRaw, liveStageFlags } = makeProvider();
    const filterTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'decidedBy', op: 'not_empty' },
        { kind: 'rule', field: 'outcome', op: 'eq', value: 'done' },
        { kind: 'rule', field: 'project', op: 'eq', value: secretProjectId },
      ],
    };
    const count = await provider.countMatchingFilter({
      actor,
      filterTree,
      defs: new Map(),
      resolvedActors: { userIdsByToken: new Map(), deptIdsByToken: new Map() },
    });
    expect(count).toBe(3);
    expect(liveStageFlags).toHaveBeenCalledWith('task');
    const sqlFragment = queryRaw.mock.calls[0]?.[0] as unknown as { strings: readonly string[] };
    const sqlText = sqlFragment.strings.join('?');
    expect(sqlText).toContain('LEFT JOIN LATERAL');
    expect(sqlText).toContain('transition_records');
    expect(sqlText).toContain('CASE WHEN t.project_id = ANY');
  });
});
