import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  buildProjectStagesCatalog,
  expandStageIdsBySourceInDb,
  firedSchemeEdgeIdsInDb,
  firedSchemeEdgeRecordKeysInDb,
  hasSchemeRuleRunInDb,
  orderStageIdsWithCopiesInDb,
  recordSchemeRuleRunInDb,
  schemeEventKeyToUuid,
} from './project-workflow-runs.helpers.js';

/** Идентификаторы маршрутов, стадий и записей для модульных тестов журнала запусков схемы. */
const WF_A = '11111111-1111-4111-8111-111111111111';
const WF_B = '22222222-2222-4222-8222-222222222222';
const S_1 = '33333333-3333-4333-8333-333333333331';
const S_2 = '33333333-3333-4333-8333-333333333332';

describe('project-workflow-runs.helpers (#38, #856)', () => {
  it('buildProjectStagesCatalog дублирует стадии по типам одного маршрута и сортирует по order, name, typeName', () => {
    const types = [
      { id: 't-b', name: 'Бета', workflowId: WF_A },
      { id: 't-a', name: 'Альфа', workflowId: WF_A },
      { id: 't-c', name: 'Гамма', workflowId: WF_B },
    ];
    const stageRows = [
      {
        id: 's-late',
        workflowId: WF_B,
        name: 'Якорь',
        color: 'success',
        sortOrder: 2,
        systemState: 'closed',
        outcome: 'success',
      },
      {
        id: 's-same-2',
        workflowId: WF_A,
        name: 'Блок',
        color: 'info',
        sortOrder: 1,
        systemState: 'active',
        outcome: null,
      },
      {
        id: 's-same-1',
        workflowId: WF_A,
        name: 'Анализ',
        color: 'neutral',
        sortOrder: 1,
        systemState: 'backlog',
        outcome: null,
      },
      {
        id: 's-orphan',
        workflowId: 'unknown-wf',
        name: 'Сирота',
        color: 'neutral',
        sortOrder: 0,
        systemState: 'backlog',
        outcome: null,
      },
    ];

    const catalog = buildProjectStagesCatalog(types, stageRows);
    expect(catalog.map((c) => `${c.id}:${c.typeName}`)).toEqual([
      's-same-1:Альфа',
      's-same-1:Бета',
      's-same-2:Альфа',
      's-same-2:Бета',
      's-late:Гамма',
    ]);
    expect(catalog[0]).not.toHaveProperty('outcome');
    expect(catalog[4]?.outcome).toBe('success');
  });

  it('expandStageIdsBySourceInDb на пустом списке не ходит в БД и дедуплицирует копии', async () => {
    const findMany = vi.fn(async () => [{ id: 'copy-1' }, { id: S_1 }]);
    const db = { workflowStage: { findMany } };

    expect(await expandStageIdsBySourceInDb(db as never, [])).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    const expanded = await expandStageIdsBySourceInDb(db as never, [S_1, S_1]);
    expect(expanded).toEqual([S_1, 'copy-1']);
    expect(findMany).toHaveBeenCalledWith({
      where: { sourceStageId: { in: [S_1] } },
      select: { id: true },
    });
  });

  it('orderStageIdsWithCopiesInDb ставит копии сразу за исходными стадиями и пропускает null sourceStageId', async () => {
    const findMany = vi.fn(async () => [
      { id: 'copy-2a', sourceStageId: S_2 },
      { id: 'copy-null', sourceStageId: null },
      { id: 'copy-1a', sourceStageId: S_1 },
      { id: 'copy-1b', sourceStageId: S_1 },
    ]);
    const db = { workflowStage: { findMany } };

    expect(await orderStageIdsWithCopiesInDb(db as never, [])).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    const ordered = await orderStageIdsWithCopiesInDb(db as never, [S_1, S_2]);
    expect(ordered).toEqual([S_1, 'copy-1a', 'copy-1b', S_2, 'copy-2a']);
  });

  it('firedSchemeEdgeIdsInDb и firedSchemeEdgeRecordKeysInDb извлекают edgeId и пары с дедупом', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([
        { ruleId: 'scheme:hit:edge-1' },
        { ruleId: 'scheme:edge-1' },
        { ruleId: 'scheme:edge-2' },
      ])
      .mockResolvedValueOnce([
        { ruleId: 'scheme:hit:edge-1', recordId: 'rec-1' },
        { ruleId: 'scheme:hit:edge-1', recordId: 'rec-1' },
        { ruleId: 'scheme:hit:edge-2', recordId: 'rec-2' },
      ]);
    const db = { workflowRuleRun: { findMany } };

    expect(await firedSchemeEdgeIdsInDb(db as never, WF_A)).toEqual(['edge-1', 'edge-2']);
    expect(await firedSchemeEdgeRecordKeysInDb(db as never, WF_A)).toEqual([
      'edge-1:rec-1',
      'edge-2:rec-2',
    ]);
  });

  it('hasSchemeRuleRunInDb проверяет наличие записи по детерминированному eventId', async () => {
    const findFirst = vi.fn().mockResolvedValueOnce({ id: 'run-1' }).mockResolvedValueOnce(null);
    const db = { workflowRuleRun: { findFirst } };

    expect(await hasSchemeRuleRunInDb(db as never, WF_A, 'scheme:e1', 'evt-key')).toBe(true);
    expect(await hasSchemeRuleRunInDb(db as never, WF_A, 'scheme:e1', 'evt-key')).toBe(false);
    expect(findFirst).toHaveBeenCalledWith({
      where: { workflowId: WF_A, ruleId: 'scheme:e1', eventId: schemeEventKeyToUuid('evt-key') },
      select: { id: true },
    });
  });

  it('recordSchemeRuleRunInDb маппит succeeded -> done, режет длинные строки и возвращает false при дубле', async () => {
    const createMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tx = { workflowRuleRun: { createMany } };

    const longName = 'Н'.repeat(150);
    const ok = await recordSchemeRuleRunInDb(tx as never, {
      workflowId: WF_A,
      ruleId: 'scheme:e1',
      ruleName: longName,
      recordKind: 'project',
      recordId: S_1,
      eventId: 'ev-1',
      status: 'succeeded',
    });
    expect(ok).toBe(true);
    const firstPayload = createMany.mock.calls[0]![0].data[0];
    expect(firstPayload.status).toBe('done');
    expect(firstPayload.reason).toBe(Prisma.JsonNull);
    expect(firstPayload.report[0].label).toHaveLength(120);
    expect(firstPayload.report[0].skipped).toBe(false);

    const longError = 'О'.repeat(600);
    const dup = await recordSchemeRuleRunInDb(tx as never, {
      workflowId: WF_A,
      ruleId: 'scheme:e2',
      ruleName: 'Сбой',
      recordKind: 'task',
      recordId: S_2,
      eventId: 'ev-2',
      status: 'failed',
      error: longError,
    });
    expect(dup).toBe(false);
    const secondPayload = createMany.mock.calls[1]![0].data[0];
    expect(secondPayload.status).toBe('failed');
    expect(secondPayload.reason).toEqual({ kind: 'scheme', detail: 'О'.repeat(500) });
  });
});
