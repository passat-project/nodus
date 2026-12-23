import { describe, expect, it } from 'vitest';
import { TASK_EVENTS, type WorkflowStartBranch } from '@nodus/contracts';

import {
  BRANCH_AUTO_CLOSE,
  BRANCH_HIGH_SUM,
  BRANCH_PART_TIME,
  CF_DATE,
  CF_SUM,
  OLYA_ID,
  PART_TIME_FORM,
  PETYA_ID,
  SELF_SUM_GT_10000,
  STAGE_APPROVE,
  STAGE_CLOSED,
  STAGE_CONFIRM,
  STAGE_DIRECTOR,
  TYPE_ID,
  WF_ID,
  WORK_RATE_LT_1,
  makeStartBranchType,
  makeStartBranchUser,
  setupStartBranchCreateHarness,
} from './task-create-start-branches.test-helper.js';

/**
 * Интеграционные юнит-тесты Подпакета 2C (#1808):
 * Фаза B (`self`-условия), старт в `closed` (`completedAt`, пропуск `press` и `deciderIds`)
 * и безопасный фолбэк при ошибке вычисления формулы ветки старта.
 */
describe('Ветки старта при создании задач: Фаза B, closed и фолбэк (#1808 Р6, Р8)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART_TIME,
    name: 'Неполная ставка',
    toStageId: STAGE_CONFIRM,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('ветка с self-условием: форма shared, в Фазе B рождается в целевой стадии с приоритетом над body.stageId', async () => {
    const selfBranch: WorkflowStartBranch = {
      id: BRANCH_HIGH_SUM,
      name: 'Крупная сумма',
      toStageId: STAGE_DIRECTOR,
      condition: SELF_SUM_GT_10000,
      formMode: 'shared',
    };
    const type = makeStartBranchType([selfBranch]);
    const h = setupStartBranchCreateHarness({
      type,
      evaluateBatch: async (_kind, _id, _asts, opts) => {
        const sum = Number(opts?.hostData?.values?.[CF_SUM] ?? 0);
        return [{ value: sum > 10_000, error: null }];
      },
    });

    await h.service.create(makeStartBranchUser(PETYA_ID), {
      title: 'Крупная заявка',
      typeId: TYPE_ID,
      stageId: STAGE_APPROVE,
      customFields: { [CF_DATE]: '2030-05-01', [CF_SUM]: 15_000 },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_DIRECTOR,
      systemState: 'active',
      creationBranchId: BRANCH_HIGH_SUM,
    });
  });

  it('старт напрямую в closed: ставит completedAt, пропускает press.ensureForStage и deciderIds', async () => {
    const closedBranch: WorkflowStartBranch = {
      id: BRANCH_AUTO_CLOSE,
      name: 'Автозакрытие',
      toStageId: STAGE_CLOSED,
      condition: WORK_RATE_LT_1,
      formMode: 'shared',
    };
    const type = makeStartBranchType([closedBranch]);
    const h = setupStartBranchCreateHarness({
      type,
      evaluateBatch: async () => [{ value: true, error: null }],
    });

    await h.service.create(makeStartBranchUser(OLYA_ID), {
      title: 'Закрытая сразу',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_CLOSED,
      systemState: 'closed',
      creationBranchId: BRANCH_AUTO_CLOSE,
    });
    expect(h.createdRecords[0]?.completedAt).toBeInstanceOf(Date);
    // По канону `buildStageFlagIndex` без явных отметок `resultIssued` успешный итог `closed/success`
    // тоже проставляет `resultIssuedAt`.
    expect(h.createdRecords[0]?.resultIssuedAt).toBeInstanceOf(Date);
    expect(h.press.ensureForStage).not.toHaveBeenCalled();
    expect(h.deciders.idsForStage).not.toHaveBeenCalled();
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toBeUndefined();
  });

  it('ошибка формулы ветки в рантайме → warn без ПДн и безопасный откат к базовой ветке', async () => {
    const type = makeStartBranchType([partBranch]);
    const h = setupStartBranchCreateHarness({
      type,
      evaluateBatch: async () => [{ value: null, error: { code: 'eval_failed', message: 'fail' } }],
    });

    await h.service.create(makeStartBranchUser(OLYA_ID), {
      title: 'Фолбэк при сбое формулы',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_APPROVE,
      creationBranchId: null,
    });
    expect(h.logger.warn).toHaveBeenCalledWith(
      { workflowId: WF_ID, branchId: BRANCH_PART_TIME, errorCode: 'eval_failed' },
      expect.any(String),
    );
  });
});
