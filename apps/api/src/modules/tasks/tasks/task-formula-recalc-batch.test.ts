import { describe, expect, it, vi } from 'vitest';
import { CUSTOM_FIELD_EVENTS } from '@nodus/contracts';

import { TaskFormulaRecalcService } from './task-formula-recalc.service.js';

const TASK_A = '00000000-0000-4000-8000-000000000931';
const TASK_B = '00000000-0000-4000-8000-000000000932';
const F1 = '00000000-0000-4000-8000-000000000933';
const F2 = '00000000-0000-4000-8000-000000000934';

function makeRow(id: string) {
  return {
    id,
    creatorId: 'u1',
    assigneeId: 'u2',
    projectId: null,
    deletedAt: null,
    participants: [],
    coAssignees: [],
    watchers: [],
  };
}

function makeService(overrides?: {
  recalc?: ReturnType<typeof vi.fn>;
  apply?: ReturnType<typeof vi.fn>;
}) {
  const repo = {
    lock: vi.fn<(tx: unknown, id: string) => Promise<void>>(async () => undefined),
    findWithParticipants: vi.fn(async (id: string) => makeRow(id)),
  };
  const writer = {
    apply: overrides?.apply ?? vi.fn(async () => undefined),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const cells = {
    recalc:
      overrides?.recalc ??
      vi.fn(async () => ({
        value: 10,
        error: null,
        changed: true,
        errorChanged: false,
        silent: false,
      })),
  };
  const service = new TaskFormulaRecalcService(
    repo as never,
    writer as never,
    eventBus as never,
    cells as never,
  );
  return { service, repo, writer, eventBus, cells };
}

/** Покрытие батчевой записи, SAVEPOINT-fallback, `cycle` и `recalcForeign` в `TaskFormulaRecalcService`. */
describe('TaskFormulaRecalcService: батч, cycle, fallback и транзиентные ошибки', () => {
  it('recalcOwn очищает JSONB и шлёт FORMULA_CHANGED при cycle несмотря на silent=true', async () => {
    const recalc = vi.fn(async () => ({
      value: null,
      error: { code: 'cycle', message: 'cycle detected' },
      changed: true,
      errorChanged: true,
      silent: true,
    }));
    const { service, writer, eventBus } = makeService({ recalc });
    await service.recalcOwn(
      {} as never,
      'u1',
      TASK_A,
      [{ cellId: 'c1', hostKind: 'task', hostId: TASK_A, fieldId: F1 }],
      9,
    );
    expect(writer.apply).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ id: TASK_A }),
      { customFields: { [F1]: null } },
      ['customFields'],
      expect.objectContaining({ formulaWrite: true }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CUSTOM_FIELD_EVENTS.FORMULA_CHANGED,
      expect.objectContaining({ fieldId: F1, hasError: true }),
      expect.anything(),
    );
  });

  it('recalcOwn откатывается на поштучную запись при ошибке батча и изолирует сбойную ячейку', async () => {
    const apply = vi
      .fn()
      .mockRejectedValueOnce(new Error('batch failed'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('bad f2'));
    const recalc = vi
      .fn()
      .mockResolvedValueOnce({
        value: 1,
        error: null,
        changed: true,
        errorChanged: true,
        silent: false,
      })
      .mockResolvedValueOnce({
        value: 2,
        error: null,
        changed: true,
        errorChanged: true,
        silent: false,
      });
    const { service, eventBus } = makeService({ recalc, apply });
    await service.recalcOwn(
      {} as never,
      'u1',
      TASK_A,
      [
        { cellId: 'c1', hostKind: 'task', hostId: TASK_A, fieldId: F1 },
        { cellId: 'c2', hostKind: 'task', hostId: TASK_A, fieldId: F2 },
      ],
      1,
    );
    expect(apply).toHaveBeenCalledTimes(3);
    // Событие ушло только для успешного F1, для упавшего F2 — не ушло.
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CUSTOM_FIELD_EVENTS.FORMULA_CHANGED,
      expect.objectContaining({ fieldId: F1 }),
      expect.anything(),
    );
  });

  it('recalcForeign блокирует хосты в отсортированном порядке и пробрасывает 40P01 наверх', async () => {
    const { service, repo } = makeService();
    await service.recalcForeign(
      {} as never,
      'u1',
      [
        { cellId: 'c2', hostKind: 'task', hostId: TASK_B, fieldId: F1 },
        { cellId: 'c1', hostKind: 'task', hostId: TASK_A, fieldId: F1 },
      ],
      1,
    );
    expect(repo.lock.mock.calls.map((c) => c[1])).toEqual([TASK_A, TASK_B]);

    const deadlocked = makeService({
      recalc: vi.fn().mockRejectedValueOnce({ code: '40P01' }),
    });
    await expect(
      deadlocked.service.recalcForeign(
        {} as never,
        'u1',
        [{ cellId: 'c1', hostKind: 'task', hostId: TASK_A, fieldId: F1 }],
        1,
      ),
    ).rejects.toMatchObject({ code: '40P01' });
  });
});
