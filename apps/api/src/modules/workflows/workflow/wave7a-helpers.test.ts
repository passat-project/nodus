import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, RULE_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { NumberSeriesService } from '../numbering/number-series.service.js';
import { ProcessCatalogReaderProvider } from '../ports/process-catalog-reader.provider.js';
import { PressMaintenanceJob } from '../press/press-maintenance.job.js';
import { createRulesWorker } from '../rules/workflow-rules.worker-io.helpers.js';
import { RuleRunDuplicateError } from '../rules/workflow-rules.repository.js';
import {
  canOwnerRunOnProjectHost,
  isTransientRuleError,
  recordRuleFailure,
  recordRuleRun,
} from '../rules/workflow-rules.worker.helpers.js';
import { WorkflowSyncJob } from './editor/workflow-sync.job.js';
import { formulaFieldIds } from './steps/step-runner.registries-helpers.js';

const TX = {} as TransactionClient;
const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const T1 = '00000000-0000-4000-8000-000000000021';
const U1 = '00000000-0000-4000-8000-000000000031';
const F1 = '00000000-0000-4000-8000-000000000041';
const P1 = '00000000-0000-4000-8000-000000000051';
const REG1 = '00000000-0000-4000-8000-000000000061';

/** Дополнительное покрытие хелперов правил и формул шагов реестров (W6-11..W6-13). */
describe('Волна 7A: хелперы правил и формул шагов', () => {
  it('W6-11: formulaFieldIds доверяет только последнему self_ref/previous_step_record, сбрасывая дубликаты и today', () => {
    expect(
      formulaFieldIds([
        {
          field: `cf.${F1}`,
          value: { kind: 'formula', formula: { kind: 'field', number: 5 } as never },
        },
        { field: `cf.${S1}`, value: { kind: 'today' } },
        // Дубликат: self_ref, затем недоверенное значение — доверие снимается.
        { field: `cf.${S2}`, value: { kind: 'self_ref' } },
        { field: `cf.${S2}`, value: { kind: 'value', value: P1 } },
        // Обратный порядок: последняя запись — previous_step_record → доверие сохраняется.
        { field: `cf.${S3}`, value: { kind: 'value', value: P1 } },
        { field: `cf.${S3}`, value: { kind: 'previous_step_record' } },
      ]),
    ).toEqual([S3]);
    expect(
      isTransientRuleError({ meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } }),
    ).toBe(true);
  });

  it('W6-12 и W6-13: доступ владельца для node/letter/registry_row_deleted, recordRuleFailure и recordRuleRun', async () => {
    const fullDeps = {
      profiles: { filterActiveUserIds: vi.fn(async () => [U1]) },
      roles: { effectivePermissions: vi.fn(async () => []) },
      projects: {
        refsFor: vi.fn(async () => [{ id: P1 }]),
        numberContext: vi.fn(async () => ({ projects: [], nodes: [{ id: S1, projectId: P1 }] })),
      },
      tasks: { visibleFor: vi.fn(async () => true) },
      letters: { visibleFor: vi.fn(async () => true) },
      registries: {
        rowVisibleFor: vi.fn(async () => true),
        canViewRegistry: vi.fn(async () => true),
      },
    };
    expect(
      await canOwnerRunOnProjectHost(
        { recordKind: 'node', recordId: S1 },
        U1,
        {},
        fullDeps as never,
      ),
    ).toBe(true);
    expect(
      await canOwnerRunOnProjectHost(
        { recordKind: 'letter', recordId: S1 },
        U1,
        {},
        fullDeps as never,
      ),
    ).toBe(true);
    expect(
      await canOwnerRunOnProjectHost(
        { recordKind: 'registry_row', recordId: S1 },
        U1,
        { registryId: REG1, projectId: P1, nodeId: S1 },
        fullDeps as never,
        'registry_row_deleted',
      ),
    ).toBe(true);
    // Скрытый проект папки nodeId при registry_row_deleted отклоняется (fail-closed).
    expect(
      await canOwnerRunOnProjectHost(
        { recordKind: 'registry_row', recordId: S1 },
        U1,
        { registryId: REG1, nodeId: S1 },
        {
          ...fullDeps,
          projects: {
            refsFor: vi.fn(async () => []),
            numberContext: vi.fn(async () => ({
              projects: [],
              nodes: [{ id: S1, projectId: P1 }],
            })),
          },
        } as never,
        'registry_row_deleted',
      ),
    ).toBe(false);

    const emit = vi.fn(async () => undefined);
    const disable = vi.fn(async () => undefined);
    const resFail = await recordRuleFailure(
      {
        txRunner: { run: async (fn) => fn(TX) },
        repo: {
          insertRun: vi.fn(async () => undefined),
          incrementFailures: vi.fn(async () => RULE_LIMITS.failuresToDisable),
          disable,
        },
        events: { emit },
        logger: { error: vi.fn() },
        hostDeps: fullDeps as never,
      },
      { workflowId: S1, recordKind: 'task', recordId: S2, eventId: S3, ruleIds: [T1] },
      T1,
      {
        id: T1,
        name: 'R',
        enabled: true,
        ownerId: U1,
        event: { kind: 'record_created' },
        conditions: [],
        steps: [],
        onAutomation: false,
      },
      new Error('boom'),
      {},
    );
    expect(resFail).toBe('failed');
    expect(disable).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);

    const dup = await recordRuleRun(
      { run: async (fn) => fn(TX) },
      {
        insertRun: vi.fn(async () => {
          throw new RuleRunDuplicateError();
        }),
      },
      {
        data: { workflowId: S1, recordKind: 'task', recordId: S2, eventId: S3, ruleIds: [T1] },
        ruleId: T1,
        status: 'skipped',
        reason: null,
        report: [],
      },
    );
    expect(dup).toBe('duplicate');
  });

  it('lockWorkflowAndStage берёт FOR SHARE и подставляет начальную стадию при fallbackToInitial', async () => {
    const lockForShare = vi.fn(async () => undefined);
    const findStages = vi.fn(async () => [
      { id: S1, isInitial: true, readOnlyFields: [], name: 'Старт' },
      { id: S2, isInitial: false, readOnlyFields: [], name: 'В работе' },
    ]);
    const provider = new ProcessCatalogReaderProvider(
      {} as never,
      { lockForShare, findStages } as never,
      {} as never,
    );

    const exact = await provider.lockWorkflowAndStage(TX, T1, S2, false);
    expect(exact?.id).toBe(S2);
    expect(lockForShare).toHaveBeenCalledWith(TX, T1);

    const missing = await provider.lockWorkflowAndStage(TX, T1, S3, false);
    expect(missing).toBeNull();

    const fallback = await provider.lockWorkflowAndStage(TX, T1, S3, true);
    expect(fallback?.id).toBe(S1);
  });

  it('NumberSeriesService.setNext защищает startValue, step > 1 и maxIssuedSeq', async () => {
    const svc = new NumberSeriesService();
    const seriesRow = {
      id: S1,
      reset: 'year',
      period: 'year',
      startValue: 1,
      step: 5,
    };
    const makeTx = (existing: { last_value: number }[], maxSeq: number) =>
      ({
        numberSeries: { findUnique: vi.fn(async () => seriesRow) },
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce(existing)
          .mockResolvedValueOnce([{ max_seq: maxSeq }]),
      }) as unknown as TransactionClient;

    await expect(svc.setNext(makeTx([], 0), S1, { hits: [], nextValue: 0 })).rejects.toMatchObject({
      code: ErrorCode.NUMBER_NEXT_BACKWARDS,
    });

    // Без existing: nextValue === startValue при step > 1 возвращает 0, а промежуточное значение отклоняется.
    await expect(svc.setNext(makeTx([], 0), S1, { hits: [], nextValue: 1 })).resolves.toEqual({
      lastValue: 0,
    });
    await expect(svc.setNext(makeTx([], 0), S1, { hits: [], nextValue: 3 })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    // maxIssuedSeq > existing.last_value не даёт откатить счётчик назад.
    await expect(
      svc.setNext(makeTx([{ last_value: 5 }], 10), S1, { hits: [], nextValue: 8 }),
    ).rejects.toMatchObject({ code: ErrorCode.NUMBER_NEXT_BACKWARDS });
  });

  it('PressMaintenanceJob и WorkflowSyncJob помечают транзиентные ошибки Redis как retryForever и закрываются безопасно', async () => {
    const prev = process.env.NODUS_WORKERS_DISABLED;
    process.env.NODUS_WORKERS_DISABLED = '1';
    try {
      expect(createRulesWorker('redis://unused', vi.fn(), { warn: vi.fn() })).toBeNull();

      const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn() };
      const pressJob = new PressMaintenanceJob({} as never, logger as never);
      pressJob.onModuleInit();
      expect(pressJob.isReady).toBe(false);
      await pressJob.enqueueUserDeactivated(U1, S1);
      await pressJob.enqueueWorkflowPublished(T1, 'task', S2);

      const err = new Error('Connection is closed');
      const fakeQueue = {
        add: vi.fn(async () => {
          throw err;
        }),
        close: vi.fn(async () => undefined),
      };
      const fakeConn = {
        status: 'reconnecting',
        quit: vi.fn(async () => undefined),
        disconnect: vi.fn(),
      };
      Object.assign(pressJob, {
        queue: fakeQueue,
        connection: fakeConn,
        workerConnection: fakeConn,
      });
      expect(pressJob.isReady).toBe(true);
      await expect(pressJob.enqueueUserDeactivated(U1, S1)).rejects.toMatchObject({
        retryForever: true,
      });
      await expect(pressJob.enqueueWorkflowPublished(T1, 'task', S2)).rejects.toMatchObject({
        retryForever: true,
      });
      await pressJob.onModuleDestroy();
      expect(fakeConn.disconnect).toHaveBeenCalled();

      const syncJob = new WorkflowSyncJob({} as never, {} as never, logger as never);
      await syncJob.onModuleInit();
      await syncJob.schedule({
        workflowId: T1,
        version: 1,
        category: 'task',
        moves: [{ fromStageId: S1, toStageId: S2 }],
        restates: [],
      });
      Object.assign(syncJob, {
        queue: fakeQueue,
        connection: fakeConn,
        workerConnection: fakeConn,
      });
      await expect(
        syncJob.schedule({
          workflowId: T1,
          version: 2,
          category: 'task',
          moves: [{ fromStageId: S1, toStageId: S2 }],
          restates: [],
        }),
      ).rejects.toMatchObject({ retryForever: true });
      await syncJob.onModuleDestroy();
      delete process.env.NODUS_WORKERS_DISABLED;
      await expect(
        syncJob.schedule({
          workflowId: T1,
          version: 3,
          category: 'task',
          moves: [{ fromStageId: S1, toStageId: S2 }],
          restates: [],
        }),
      ).rejects.toMatchObject({ retryForever: true });
    } finally {
      if (prev === undefined) delete process.env.NODUS_WORKERS_DISABLED;
      else process.env.NODUS_WORKERS_DISABLED = prev;
    }
  });
});
