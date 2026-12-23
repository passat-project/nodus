import { describe, expect, it, vi } from 'vitest';
import {
  creationSlots,
  ErrorCode,
  Permission,
  WORKFLOW_EVENTS,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { ProcessCatalogReader } from '../ports/process-catalog-reader.port.js';
import { ProcessTypeFormCleanerProvider } from '../ports/process-type-form-cleaner.provider.js';
import { ResolveCreationService } from './resolve-creation.service.js';
import {
  BASE_FORM,
  BRANCH_PART,
  BRANCH_SECOND,
  CF_HOURS,
  PART_TIME_FORM,
  RESOLVE_CREATION_STAGES,
  SECRET_PROJECT_ID,
  STAGE_CLOSED,
  STAGE_DONE,
  STAGE_OPEN,
  TYPE_ID,
  USER_ID,
  WF_ID,
  WORK_RATE_LT_1,
  makeResolveCreationType,
  makeResolveCreationUser,
} from './resolve-creation.test-helper.js';

/**
 * Тесты Подпакета 2B (#1808): пре-резолв ветки старта и формы (`ResolveCreationService`)
 * и вычистка удалённого атрибута из custom-форм веток (`ProcessTypeFormCleanerProvider`).
 */

describe('ResolveCreationService (#1808 Р7)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART,
    name: 'Неполная ставка',
    toStageId: STAGE_DONE,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('выбирает pre-open ветку, маскирует пресеты без workflow.manage и сохраняет их с правом', async () => {
    const type = makeResolveCreationType([partBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => RESOLVE_CREATION_STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [{ value: true, error: null }]),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    const regular = await service.resolve(makeResolveCreationUser([]), TYPE_ID, {});
    expect(regular.branchId).toBe(BRANCH_PART);
    expect(regular.branchName).toBe('Неполная ставка');
    expect(regular.targetStageId).toBe(STAGE_DONE);
    // Без workflow.manage скрытый пресет `priority` маскируется в пустую строку `''`.
    expect(creationSlots(regular.form).find((f) => f.key === 'priority')?.preset).toBe('');

    const admin = await service.resolve(
      makeResolveCreationUser([Permission.WORKFLOW_MANAGE]),
      TYPE_ID,
      {},
    );
    expect(creationSlots(admin.form).find((f) => f.key === 'priority')?.preset).toBe('urgent');
  });

  it('при несовпадении веток (ставка 1.0 / null) возвращает базовую форму и начальную стадию', async () => {
    const type = makeResolveCreationType([partBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => RESOLVE_CREATION_STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [{ value: false, error: null }]),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    const res = await service.resolve(makeResolveCreationUser([]), TYPE_ID, {});
    expect(res.branchId).toBeNull();
    expect(res.branchName).toBeNull();
    expect(res.targetStageId).toBe(STAGE_OPEN);
    expect(creationSlots(res.form).map((f) => f.key)).toEqual(['description', 'priority']);
    expect(creationSlots(res.form).find((f) => f.key === 'priority')?.preset).toBe('');
  });

  it('fail-closed 404 при чужом/невидимом projectId (даже если веток 0)', async () => {
    const type = makeResolveCreationType([]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => RESOLVE_CREATION_STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => {
        throw DomainException.notFound('Formula host not found');
      }),
    } as unknown as FormulaCells;
    const service = new ResolveCreationService(catalog, formulas);

    await expect(
      service.resolve(makeResolveCreationUser([]), TYPE_ID, { projectId: SECRET_PROJECT_ID }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('при ошибке вычисления первой ветки логирует warn без ПДн и переходит ко второй ветке', async () => {
    const secondBranch: WorkflowStartBranch = {
      id: BRANCH_SECOND,
      name: 'Запасная ветка',
      toStageId: STAGE_CLOSED,
      condition: WORK_RATE_LT_1,
      formMode: 'shared',
    };
    const type = makeResolveCreationType([partBranch, secondBranch]);
    const catalog = {
      resolveType: vi.fn(async () => type),
      liveStages: vi.fn(async () => RESOLVE_CREATION_STAGES),
    } as unknown as ProcessCatalogReader;
    const formulas = {
      evaluateBatch: vi.fn(async () => [
        { value: null, error: { code: 'eval_failed' as const, message: 'fail' } },
        { value: true, error: null },
      ]),
    } as unknown as FormulaCells;
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const service = new ResolveCreationService(catalog, formulas, logger as never);

    const res = await service.resolve(makeResolveCreationUser([]), TYPE_ID, {});
    expect(res.branchId).toBe(BRANCH_SECOND);
    expect(res.targetStageId).toBe(STAGE_CLOSED);
    expect(logger.warn).toHaveBeenCalledWith(
      { workflowId: WF_ID, branchId: BRANCH_PART, errorCode: 'eval_failed' },
      expect.any(String),
    );
  });

  it('resolveFormForContext возвращает custom-форму совпавшей ветки и не дёргает формулы без custom-веток', async () => {
    const evaluateBatch = vi.fn(async () => [{ value: true, error: null }]);
    const service = new ResolveCreationService(
      {} as ProcessCatalogReader,
      { evaluateBatch } as unknown as FormulaCells,
    );

    const sharedOnly = makeResolveCreationType([{ ...partBranch, formMode: 'shared', form: null }]);
    const fallback = await service.resolveFormForContext(sharedOnly, { trustHost: true });
    expect(fallback).toEqual(BASE_FORM);
    expect(evaluateBatch).not.toHaveBeenCalled();

    const customType = makeResolveCreationType([partBranch]);
    const matched = await service.resolveFormForContext(customType, {
      actor: makeResolveCreationUser([]),
      trustHost: true,
      projectId: SECRET_PROJECT_ID,
    });
    expect(matched).toEqual(PART_TIME_FORM);
    expect(evaluateBatch).toHaveBeenCalledTimes(1);
  });
});

describe('ProcessTypeFormCleanerProvider (#1808 Р5)', () => {
  it('вычищает удалённый атрибут из start_branches[].form.fields и эмитит TYPE_UPDATED', async () => {
    const emit = vi.fn(async () => undefined);
    const cleaner = new ProcessTypeFormCleanerProvider({ emit } as unknown as EventBus);
    const queryRaw = vi
      .fn()
      // 1-й запрос: workflows.creation — ничего не тронул
      .mockResolvedValueOnce([])
      // 2-й запрос: workflows.start_branches — очистил маршрут
      .mockResolvedValueOnce([{ id: WF_ID }])
      // 3-й запрос: затронутые типы
      .mockResolvedValueOnce([{ id: TYPE_ID, name: 'Переработка' }]);
    const tx = { $queryRaw: queryRaw } as unknown as TransactionClient;

    const affected = await cleaner.removeFieldFromCreationForms(CF_HOURS, USER_ID, tx);
    expect(affected).toEqual([{ typeId: TYPE_ID, name: 'Переработка' }]);
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(emit).toHaveBeenCalledWith(
      tx,
      WORKFLOW_EVENTS.TYPE_UPDATED,
      { typeId: TYPE_ID, fields: ['creation'] },
      { actorId: USER_ID, aggregateType: 'process_type', aggregateId: TYPE_ID },
    );
  });
});
