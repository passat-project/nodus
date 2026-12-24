import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOM_FIELD_EVENTS,
  PROJECT_EVENTS,
  REGISTRY_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { TaskFormulaRecalcWorker } from './task-formula-recalc.worker.js';
import {
  materializeTasksByProjectRef,
  materializeTasksByTaskRef,
  recalcTaskHostsBatched,
  resolveRefFieldIdsFromRegistry,
} from './task-formula-registry.helpers.js';

const TASK_1 = '11111111-1111-4111-8111-111111111111';
const TYPE_1 = '22222222-2222-4222-8222-222222222222';
const FIELD_1 = '33333333-3333-4333-8333-333333333333';
const PROJ_1 = '44444444-4444-4444-8444-444444444444';

/** Заготовка доменного события для тестов воркера пересчёта формул задач. */
function makeEvent(type: string): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type,
    actorId: null,
    aggregateType: 'task',
    aggregateId: TASK_1,
    payload: {},
    createdAt: '2026-12-24T00:00:00.000Z',
  };
}

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

describe('TaskFormulaRecalcWorker (W3-27)', () => {
  it('маршрутизирует все события очереди в профильные обработчики, включая двойной прогон project.node_deleted', async () => {
    const defHandler = { processEvent: vi.fn(async () => undefined) };
    const registryRunner = { processQueuedEvent: vi.fn(async () => undefined) };
    const projectSource = { processEvent: vi.fn(async () => undefined) };
    const nodeSource = { processEvent: vi.fn(async () => undefined) };
    const treeRunner = { processEvent: vi.fn(async () => undefined) };
    const nodeDeletedSource = { processEvent: vi.fn(async () => undefined) };
    const relationHandler = { processEvent: vi.fn(async () => undefined) };
    const createdSource = { processEvent: vi.fn(async () => undefined) };
    const deletedSource = { processEvent: vi.fn(async () => undefined) };
    const systemFieldRunner = { processEvent: vi.fn(async () => undefined) };
    const typeHandler = { processEvent: vi.fn(async () => undefined) };

    const worker = new TaskFormulaRecalcWorker(
      defHandler as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
      registryRunner as never,
      projectSource as never,
      nodeSource as never,
      treeRunner as never,
      nodeDeletedSource as never,
      relationHandler as never,
      createdSource as never,
      deletedSource as never,
      systemFieldRunner as never,
      typeHandler as never,
    );

    await worker.dispatchJob(makeEvent(CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED));
    await worker.dispatchJob(makeEvent(PROJECT_EVENTS.UPDATED));
    await worker.dispatchJob(makeEvent(PROJECT_EVENTS.NODE_UPDATED));
    await worker.dispatchJob(makeEvent(PROJECT_EVENTS.NODE_CREATED));
    await worker.dispatchJob(makeEvent(PROJECT_EVENTS.NODE_MOVED));
    await worker.dispatchJob(makeEvent(PROJECT_EVENTS.NODE_DELETED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.RELATION_CHANGED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.CREATED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.DELETED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.STAGE_CHANGED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.ASSIGNED));
    await worker.dispatchJob(makeEvent(TASK_EVENTS.TYPE_CHANGED));
    await worker.dispatchJob(makeEvent(REGISTRY_EVENTS.UPDATED));

    expect(defHandler.processEvent).toHaveBeenCalledTimes(1);
    expect(projectSource.processEvent).toHaveBeenCalledTimes(1);
    expect(nodeSource.processEvent).toHaveBeenCalledTimes(1);
    expect(treeRunner.processEvent).toHaveBeenCalledTimes(3);
    expect(nodeDeletedSource.processEvent).toHaveBeenCalledTimes(1);
    expect(relationHandler.processEvent).toHaveBeenCalledTimes(1);
    expect(createdSource.processEvent).toHaveBeenCalledTimes(1);
    expect(deletedSource.processEvent).toHaveBeenCalledTimes(1);
    expect(systemFieldRunner.processEvent).toHaveBeenCalledTimes(2);
    expect(typeHandler.processEvent).toHaveBeenCalledTimes(1);
    expect(registryRunner.processQueuedEvent).toHaveBeenCalledTimes(1);
  });
});

describe('task-formula-registry.helpers: GIN @> без jsonb_each и батчи по 25 (W3-27)', () => {
  it('materializeTasksByTaskRef и materializeTasksByProjectRef используют GIN @> (без jsonb_each) и runRetryable', async () => {
    const queries: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $queryRaw: vi.fn((first: unknown, ...rest: unknown[]) => {
        queries.push(captureRaw(first, ...rest));
        return Promise.resolve([{ id: TASK_1, typeId: TYPE_1 }]);
      }),
    };
    const txRunner = {
      read: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      runRetryable: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      run: vi.fn(),
    };
    const formulas = {
      materializeBindings: vi.fn(async () => undefined),
      recalcCells: vi.fn(async () => undefined),
    };

    await materializeTasksByTaskRef(
      txRunner as never,
      formulas as never,
      [TYPE_1],
      [TYPE_1],
      TASK_1,
      'u1',
      [FIELD_1],
    );
    await materializeTasksByProjectRef(
      txRunner as never,
      formulas as never,
      [TYPE_1],
      PROJ_1,
      'u1',
      [FIELD_1],
    );

    const allSql = queries.map((q) => q.sql).join('\n');
    expect(allSql).toContain('custom_fields @>');
    expect(allSql).not.toContain('jsonb_each');
    expect(txRunner.runRetryable).toHaveBeenCalledTimes(2);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(formulas.materializeBindings).toHaveBeenCalledTimes(2);

    // Пакетный пересчёт дедуплицирует и режет на пачки по 25.
    const hosts = Array.from({ length: 27 }, (_, i) => `h-${String(i).padStart(2, '0')}`);
    await recalcTaskHostsBatched(
      txRunner as never,
      formulas as never,
      [...hosts, hosts[0]!],
      null,
      2,
    );
    expect(txRunner.runRetryable).toHaveBeenCalledTimes(4);
    expect(formulas.recalcCells).toHaveBeenCalledTimes(27);
  });

  it('без refFieldIds не делает прямой SQL к field_definitions, а resolveRefFieldIdsFromRegistry читает через порт (I3)', async () => {
    const queries: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $queryRaw: vi.fn((first: unknown, ...rest: unknown[]) => {
        queries.push(captureRaw(first, ...rest));
        return Promise.resolve([]);
      }),
    };
    const txRunner = {
      read: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      runRetryable: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      run: vi.fn(),
    };
    const formulas = {
      materializeBindings: vi.fn(async () => undefined),
      recalcCells: vi.fn(async () => undefined),
    };

    await materializeTasksByTaskRef(
      txRunner as never,
      formulas as never,
      [],
      [TYPE_1],
      TASK_1,
      null,
    );
    await materializeTasksByProjectRef(
      txRunner as never,
      formulas as never,
      [TYPE_1],
      PROJ_1,
      null,
    );

    const allSql = queries.map((q) => q.sql).join('\n');
    expect(allSql).not.toContain('field_definitions');

    // Через порт CustomFieldRegistry фильтрует поля нужного типа и безопасно возвращает [] при отсутствии порта.
    const registry = {
      definitions: vi.fn(async () => [
        { id: FIELD_1, type: 'task' },
        { id: '55555555-5555-4555-8555-555555555555', type: 'project' },
        { id: '66666666-6666-4666-8666-666666666666', type: 'text' },
      ]),
    };
    await expect(resolveRefFieldIdsFromRegistry(registry as never, 'task')).resolves.toEqual([
      FIELD_1,
    ]);
    await expect(resolveRefFieldIdsFromRegistry(registry as never, 'project')).resolves.toEqual([
      '55555555-5555-4555-8555-555555555555',
    ]);
    await expect(resolveRefFieldIdsFromRegistry(undefined, 'task')).resolves.toEqual([]);
  });
});
