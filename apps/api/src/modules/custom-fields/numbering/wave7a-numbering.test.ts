import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOM_FIELD_EVENTS,
  ErrorCode,
  Permission,
  type NumberSeriesRule,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import type { NumberHostRecord } from '../ports/number-host.port.js';
import {
  BACKFILL_SYNC_LIMIT,
  executeBackfillChunks,
  NumberBackfillJob,
} from './number-backfill.job.js';
import { resolveContainerHitsForSetNext } from './numbering-api.helpers.js';
import { NumberingApiService } from './numbering-api.service.js';

const TX = {} as TransactionClient;
const FIELD = '11111111-1111-4111-8111-111111111111';
const SERIES = '22222222-2222-4222-8222-222222222222';
const REG_ID = '44444444-4444-4444-8444-444444444444';
const ROW_1 = '55555555-5555-4555-8555-555555555551';
const ROW_2 = '55555555-5555-4555-8555-555555555552';
const ACTOR = { id: '00000000-0000-4000-8000-000000000199', permissions: [] };

/** Регрессионные тесты Волны 7A для нумерации атрибутов (W6-20 и W6-21). */
describe('Волна 7A: NumberingApiService.backfill и setNext (W6-20, W6-21)', () => {
  const makeService = (opts: {
    rule: NumberSeriesRule;
    hostRows?: NumberHostRecord[];
    refsResult?: unknown[];
    backfillJob?: { isReady: boolean; enqueue: ReturnType<typeof vi.fn> };
    permissions?: string[];
  }) => {
    const callOrder: string[] = [];
    const definition = {
      id: FIELD,
      number: 5,
      type: 'counter',
      name: 'Счётчик',
      numberSeriesId: SERIES,
      bindings: [{ targetKind: 'registry_kind', targetId: REG_ID }],
      isCompany: false,
      companyValue: null,
    } as unknown as FieldDefinitionRow;
    const series = {
      byId: vi.fn(async () => ({ id: SERIES, name: 'Счётчик', ...opts.rule })),
      counters: vi.fn(async () => []),
      counter: vi.fn(async () => null),
      issuedCounts: vi.fn(async () => new Map([[SERIES, 0]])),
      setNext: vi.fn(async () => undefined),
      next: vi.fn(async () => {
        callOrder.push('series.next');
        return { display: '1', seq: 1 };
      }),
    };
    const hosts = {
      list: vi.fn(async () => opts.hostRows ?? []),
      find: vi.fn(async () => opts.hostRows?.[0] ?? null),
      resolveRef: vi.fn(async () => null),
      lockAndCheckNumberEmpty: vi.fn<(tx: unknown, kind: unknown, id: string) => Promise<boolean>>(
        async () => {
          callOrder.push('hosts.lockAndCheckNumberEmpty');
          return true;
        },
      ),
      writeNumber: vi.fn(async () => {
        callOrder.push('hosts.writeNumber');
      }),
    };
    const refs = { refs: vi.fn(async () => opts.refsResult ?? []) };
    const service = new NumberingApiService(
      { findById: vi.fn(async () => definition), list: vi.fn(async () => [definition]) } as never,
      series as never,
      { hostAssignments: vi.fn(async () => []) } as never,
      hosts as never,
      refs as never,
      { itemsOf: vi.fn(async () => new Map()) } as never,
      opts.backfillJob as never,
      { filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]) } as never,
      {
        effectivePermissions: vi.fn(
          async () => opts.permissions ?? [Permission.CUSTOM_FIELD_MANAGE],
        ),
      } as never,
    );
    const txRunner = {
      run: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn(TX)),
      read: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn(TX)),
      runRetryable: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn(TX)),
    };
    return { service, series, hosts, txRunner, callOrder };
  };

  const makeHost = (id: string, visible: boolean, order: number): NumberHostRecord =>
    ({
      kind: 'registry_row',
      id,
      name: `Строка ${order}`,
      typeId: REG_ID,
      order,
      visible,
      target: {
        host: 'registry_row',
        typeId: REG_ID,
        folders: [],
        projectId: null,
        portfolioId: null,
        projectTypeId: null,
        parentTaskId: null,
        sources: { self: {} },
      },
    }) as unknown as NumberHostRecord;

  it('W6-20: backfill пропускает невидимые, держит порядок локов и ставит большую пачку в BullMQ без PII', async () => {
    const rule: NumberSeriesRule = {
      containers: [],
      period: 'none',
      template: [{ kind: 'counter' }],
      startValue: 1,
      step: 1,
    };
    const { service, txRunner, callOrder, hosts } = makeService({
      rule,
      hostRows: [makeHost(ROW_1, true, 1), makeHost(ROW_2, false, 2)],
    });
    expect(await service.backfill(txRunner as never, FIELD, ACTOR, { expectedTotal: 1 })).toEqual({
      issued: 1,
    });
    expect(hosts.writeNumber).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual([
      'hosts.lockAndCheckNumberEmpty',
      'series.next',
      'hosts.writeNumber',
    ]);

    const many = Array.from({ length: BACKFILL_SYNC_LIMIT + 1 }, (_, i) =>
      makeHost(`55555555-5555-4555-8555-${String(i).padStart(12, '0')}`, true, i),
    );
    const enqueue = vi.fn(async () => undefined);
    const queued = makeService({ rule, hostRows: many, backfillJob: { isReady: true, enqueue } });
    expect(
      await queued.service.backfill(queued.txRunner as never, FIELD, ACTOR, {
        expectedTotal: many.length,
      }),
    ).toEqual({ issued: 0, queued: many.length });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ definitionId: FIELD, actorId: ACTOR.id }),
    );
    expect(queued.hosts.writeNumber).not.toHaveBeenCalled();
  });

  it('W6-20 и W6-21: runBackfillJob, отзыв прав, двухфазный лок, NumberBackfillJob и контейнеры setNext', async () => {
    const rule: NumberSeriesRule = {
      containers: [],
      period: 'none',
      template: [{ kind: 'counter' }],
      startValue: 1,
      step: 1,
    };
    const { service, txRunner, series, hosts } = makeService({
      rule,
      hostRows: [makeHost(ROW_1, true, 1)],
    });
    expect(
      await service.runBackfillJob(txRunner as never, {
        definitionId: FIELD,
        actorId: ACTOR.id,
        confirmEmptyNumberParts: false,
        atIso: '2026-12-23T10:00:00.000Z',
      }),
    ).toBe(1);

    // Отозванное право custom_field.manage останавливает фоновую выдачу.
    const revoked = makeService({ rule, hostRows: [makeHost(ROW_1, true, 1)], permissions: [] });
    expect(
      await revoked.service.runBackfillJob(revoked.txRunner as never, {
        definitionId: FIELD,
        actorId: ACTOR.id,
        confirmEmptyNumberParts: false,
        atIso: '2026-12-23T10:00:00.000Z',
      }),
    ).toBe(0);

    // Двухфазный лок в чанке: все записи блокируются в порядке id ASC ДО первого series.next.
    const trace: string[] = [];
    hosts.lockAndCheckNumberEmpty.mockImplementation(
      async (_tx: unknown, _k: unknown, id: string) => {
        trace.push(`lock:${id}`);
        return id === ROW_1;
      },
    );
    series.next.mockImplementationOnce(async () => {
      trace.push('next');
      throw Object.assign(new Error('dup'), { code: 'P2002' });
    });
    expect(
      await executeBackfillChunks({
        txRunner: { run: async (fn) => fn(TX) },
        series: series as never,
        hosts: hosts as never,
        seriesId: SERIES,
        definitionId: FIELD,
        actorId: ACTOR.id,
        definitions: [],
        companyValues: new Map(),
        codes: new Map(),
        items: [
          { host: makeHost(ROW_2, true, 1), hits: [], empty: false },
          { host: makeHost(ROW_1, true, 2), hits: [], empty: false },
        ],
        at: new Date(),
      }),
    ).toBe(0);
    expect(trace).toEqual([`lock:${ROW_1}`, `lock:${ROW_2}`, 'next']);

    const runBackfillJob = vi.fn(async () => 2);
    const emit = vi.fn(async () => undefined);
    const job = new NumberBackfillJob(
      { get: () => ({ runBackfillJob }) } as never,
      txRunner as never,
      { emit } as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
    );
    expect(job.isReady).toBe(false);
    await job.enqueue({
      definitionId: FIELD,
      actorId: ACTOR.id,
      confirmEmptyNumberParts: true,
      atIso: new Date().toISOString(),
    });
    await job.run({
      definitionId: FIELD,
      actorId: ACTOR.id,
      confirmEmptyNumberParts: true,
      atIso: new Date().toISOString(),
    });
    expect(emit).toHaveBeenCalledWith(
      TX,
      CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      expect.objectContaining({ definitionId: FIELD }),
      expect.anything(),
    );
    await job.onModuleDestroy();

    // Проверка setNext (скрытые/удалённые и все виды контейнеров).
    const sHidden = makeService({
      rule: {
        containers: [{ kind: 'record_type' }],
        period: 'none',
        template: [{ kind: 'counter' }],
        startValue: 1,
        step: 1,
      },
      refsResult: [
        { entity: 'type', id: REG_ID, name: '', path: [], hidden: true, deleted: false },
      ],
    });
    await expect(
      sHidden.service.setNext(TX, FIELD, ACTOR, { containerIds: [REG_ID], nextValue: 10 }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const resolveRef = vi.fn(async (_tx: unknown, hit: { entity: string; id: string }) =>
      hit.id === ROW_2 && hit.entity === 'node'
        ? null
        : { ...hit, name: 'ok', path: [], hidden: false, deleted: false },
    );
    const hits = await resolveContainerHitsForSetNext(
      { hosts: { resolveRef } as never, refs: { refs: vi.fn() } as never },
      TX,
      {
        containers: [
          { kind: 'folder', nodeKindId: REG_ID },
          { kind: 'parent_folder' },
          { kind: 'project' },
          { kind: 'project_type' },
          { kind: 'portfolio' },
          { kind: 'parent_task' },
        ],
        period: 'none',
        template: [{ kind: 'counter' }],
        startValue: 1,
        step: 1,
      },
      [ROW_1, ROW_2, ROW_1, ROW_1, ROW_1, ROW_1],
      ACTOR,
    );
    expect(hits?.map((h) => h.entity)).toEqual([
      'node',
      'project',
      'project',
      'project_type',
      'portfolio',
      'task',
    ]);
  });
});
