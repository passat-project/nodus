import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, REGISTRY_EVENTS } from '@nodus/contracts';

import { ProjectFormulaRecalcQueue } from '../events/project-formula-recalc.queue.js';
import {
  getCachedReadyManualMilestoneIds,
  resolveReadyManualMilestoneIds,
  runWithReadyMilestonesCache,
} from './project-workflow-milestones.helpers.js';

const PROJECT = {
  id: 'p-1',
  schemeJson: {
    areas: [],
    cards: [],
    edges: [
      {
        id: 'e-1',
        mode: 'auto',
        enabled: true,
        source: { kind: 'card', cardId: 'c-1', trigger: 'completed' },
        target: { kind: 'project_transition', transitionId: 'tr-manual-1' },
      },
      {
        id: 'e-2',
        mode: 'auto',
        enabled: true,
        source: { kind: 'card', cardId: 'c-2', trigger: 'completed' },
        target: { kind: 'project_transition', transitionId: 'tr-manual-2' },
      },
      {
        id: 'e-auto',
        mode: 'auto',
        enabled: true,
        source: { kind: 'card', cardId: 'c-3', trigger: 'completed' },
        target: { kind: 'project_transition', transitionId: 'tr-auto' },
      },
    ],
    milestones: [{ transitionId: 'tr-auto', autoApply: true }],
  },
} as never;

describe('project-workflow-milestones.helpers & ProjectFormulaRecalcQueue dedup', () => {
  it('resolveReadyManualMilestoneIds использует evaluateMilestonesBatch и кэш внутри runWithReadyMilestonesCache', async () => {
    const milestones = {
      evaluateMilestone: vi.fn(),
      evaluateMilestonesBatch: vi.fn().mockResolvedValue(
        new Map([
          ['tr-manual-1', { ready: true }],
          ['tr-manual-2', { ready: false }],
        ]),
      ),
    };

    const result = await runWithReadyMilestonesCache(async () => {
      expect(getCachedReadyManualMilestoneIds('p-1')).toBeUndefined();
      const first = await resolveReadyManualMilestoneIds({} as never, PROJECT, milestones);
      const second = await resolveReadyManualMilestoneIds({} as never, PROJECT, milestones);
      expect(second).toBe(first);
      expect(getCachedReadyManualMilestoneIds('p-1')).toBe(first);
      return first;
    });

    expect([...result]).toEqual(['tr-manual-1']);
    expect(milestones.evaluateMilestonesBatch).toHaveBeenCalledTimes(1);
    expect(milestones.evaluateMilestonesBatch).toHaveBeenCalledWith({}, PROJECT, [
      'tr-manual-1',
      'tr-manual-2',
    ]);
    expect(milestones.evaluateMilestone).not.toHaveBeenCalled();
  });

  it('resolveReadyManualMilestoneIds поддерживает fallback на evaluateMilestone и пустого оценщика', async () => {
    const empty = await resolveReadyManualMilestoneIds({} as never, PROJECT, undefined);
    expect([...empty]).toEqual([]);

    const legacy = {
      evaluateMilestone: vi.fn(async (_tx, _p, trId: string) => ({
        ready: trId === 'tr-manual-2',
      })),
    };
    const res = await resolveReadyManualMilestoneIds({} as never, PROJECT, legacy);
    expect([...res]).toEqual(['tr-manual-2']);
    expect(legacy.evaluateMilestone).toHaveBeenCalledTimes(2);
  });

  it('ProjectFormulaRecalcQueue включает deduplication для массовых событий ROW_CREATED / TYPE_CHANGED / NODE_KIND_CHANGED', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new ProjectFormulaRecalcQueue(logger as never);
    const add = vi.fn().mockResolvedValue(undefined);
    (queue as unknown as { queue: { add: typeof add } }).queue = { add };

    await queue.enqueue({
      id: 'ev-1',
      type: REGISTRY_EVENTS.ROW_CREATED,
      aggregateType: 'registry_row',
      aggregateId: 'r-1',
      actorId: 'u-1',
      payload: { registryId: 'reg-1', rowId: 'r-1' },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(add).toHaveBeenLastCalledWith(
      'recalc',
      expect.any(Object),
      expect.objectContaining({
        deduplication: { id: 'reg-created-reg-1', ttl: 2_000, extend: true, replace: true },
        delay: 500,
      }),
    );

    await queue.enqueue({
      id: 'ev-2',
      type: PROJECT_EVENTS.TYPE_CHANGED,
      aggregateType: 'project_type',
      aggregateId: 'pt-1',
      actorId: 'u-1',
      payload: { typeId: 'pt-1', change: 'updated', fields: ['form'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(add).toHaveBeenLastCalledWith(
      'recalc',
      expect.any(Object),
      expect.objectContaining({
        deduplication: { id: 'proj-type-pt-1', ttl: 2_000, extend: true, replace: true },
        delay: 500,
      }),
    );

    await queue.enqueue({
      id: 'ev-3',
      type: PROJECT_EVENTS.NODE_KIND_CHANGED,
      aggregateType: 'node_kind',
      aggregateId: 'nk-1',
      actorId: 'u-1',
      payload: { kindId: 'nk-1', change: 'updated', fields: ['form'] },
      createdAt: '2026-12-24T00:00:00.000Z',
    });
    expect(add).toHaveBeenLastCalledWith(
      'recalc',
      expect.any(Object),
      expect.objectContaining({
        deduplication: { id: 'node-kind-nk-1', ttl: 2_000, extend: true, replace: true },
        delay: 500,
      }),
    );
  });
});
