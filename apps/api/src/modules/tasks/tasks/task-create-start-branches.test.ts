import { describe, expect, it } from 'vitest';
import { ErrorCode, TASK_EVENTS, type WorkflowStartBranch } from '@nodus/contracts';

import {
  BRANCH_PART_TIME,
  CF_DATE,
  CF_HOURS,
  FINDIR_ID,
  MANAGER_ID,
  OLYA_ID,
  PART_TIME_FORM,
  PETYA_ID,
  STAGE_APPROVE,
  STAGE_CONFIRM,
  START_BRANCH_STAGES,
  TYPE_ID,
  WORK_RATE_LT_1,
  makeStartBranchType,
  makeStartBranchUser,
  setupStartBranchCreateHarness,
} from './task-create-start-branches.test-helper.js';

/**
 * Интеграционные юнит-тесты Подпакета 2C (#1808):
 * двухфазный выбор ветки старта при создании (`TasksService.create`)
 * для pre-open условий (ставка сотрудника) и валидации обязательных полей/дат формы ветки.
 */
describe('Ветки старта при создании задач: pre-open формы (#1808 Р6, Р8)', () => {
  const partBranch: WorkflowStartBranch = {
    id: BRANCH_PART_TIME,
    name: 'Неполная ставка',
    toStageId: STAGE_CONFIRM,
    condition: WORK_RATE_LT_1,
    formMode: 'custom',
    form: PART_TIME_FORM,
  };

  it('Оля (0.5): стартует в done «На подтверждении» с вчерашней датой и решающим-руководителем; без часов — 422', async () => {
    const type = makeStartBranchType([partBranch]);
    const h = setupStartBranchCreateHarness({
      type,
      evaluateBatch: async () => [{ value: true, error: null }],
    });

    // Попытка пропустить обязательные `Трудозатраты` ветки (I8) → 422.
    await expect(
      h.service.create(makeStartBranchUser(OLYA_ID), {
        title: 'Переработка Оли',
        typeId: TYPE_ID,
        customFields: { [CF_DATE]: '2020-01-10' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED });

    // С заполненными `Трудозатратами` и вчерашней датой: старт в `done`, decider = руководитель (не финдиректор).
    await h.service.create(makeStartBranchUser(OLYA_ID), {
      title: 'Переработка Оли',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2020-01-10', [CF_HOURS]: 120 },
    });
    expect(h.createdRecords).toHaveLength(1);
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_CONFIRM,
      systemState: 'done',
      creationBranchId: BRANCH_PART_TIME,
      completedAt: null,
    });
    expect(h.createdRecords[0]?.resultIssuedAt).toBeInstanceOf(Date);
    expect(h.press.ensureForStage).toHaveBeenCalledTimes(1);
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toEqual([MANAGER_ID]);
  });

  it('Петя (1.0 / null): ветка не срабатывает → базовая форма (вчерашняя дата 422) и старт в На разрешении', async () => {
    const type = makeStartBranchType([partBranch]);
    const h = setupStartBranchCreateHarness({
      type,
      evaluateBatch: async () => [{ value: false, error: null }],
    });

    // Вчерашняя дата на основной форме блокируется `minDate: 'today'`.
    await expect(
      h.service.create(makeStartBranchUser(PETYA_ID), {
        title: 'Переработка Пети',
        typeId: TYPE_ID,
        customFields: { [CF_DATE]: '2020-01-10' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.PROCESS_TYPE_DATE_IN_PAST });

    // Будущая дата без `Трудозатрат` проходит в начальную стадию к финдиректору.
    await h.service.create(makeStartBranchUser(PETYA_ID), {
      title: 'Переработка Пети',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2030-05-01' },
    });
    expect(h.createdRecords[0]).toMatchObject({
      stageId: STAGE_APPROVE,
      systemState: 'backlog',
      creationBranchId: null,
      completedAt: null,
      resultIssuedAt: null,
    });
    const createdEvent = h.emitted.find((e) => e.event === TASK_EVENTS.CREATED);
    expect(createdEvent?.payload.deciderIds).toEqual([FINDIR_ID]);
  });

  it('readOnlyFields на стартовом статусе (#1978): Оля заполняет поле из своей формы ветки, Петя получает 422 при передаче мимо формы', async () => {
    const type = makeStartBranchType([partBranch]);
    const stagesWithReadOnly = START_BRANCH_STAGES.map((stage) =>
      stage.id === STAGE_APPROVE || stage.id === STAGE_CONFIRM
        ? { ...stage, readOnlyFields: [`cf.${CF_HOURS}`] }
        : stage,
    );

    // Оля (0.5): `CF_HOURS` есть в форме ветки «Неполная ставка» — создание на «На подтверждении» проходит.
    const olyaHarness = setupStartBranchCreateHarness({
      type,
      stages: stagesWithReadOnly,
      evaluateBatch: async () => [{ value: true, error: null }],
    });
    await olyaHarness.service.create(makeStartBranchUser(OLYA_ID), {
      title: 'Переработка Оли',
      typeId: TYPE_ID,
      customFields: { [CF_DATE]: '2020-01-10', [CF_HOURS]: 180 },
    });
    expect(olyaHarness.createdRecords).toHaveLength(1);
    expect(olyaHarness.createdRecords[0]).toMatchObject({
      stageId: STAGE_CONFIRM,
      creationBranchId: BRANCH_PART_TIME,
    });

    // Петя (1.0): `CF_HOURS` отсутствует в основной форме — передача через API отклоняется 422 STAGE_FIELD_READ_ONLY.
    const petyaHarness = setupStartBranchCreateHarness({
      type,
      stages: stagesWithReadOnly,
      evaluateBatch: async () => [{ value: false, error: null }],
    });
    await expect(
      petyaHarness.service.create(makeStartBranchUser(PETYA_ID), {
        title: 'Переработка Пети',
        typeId: TYPE_ID,
        customFields: { [CF_DATE]: '2030-05-01', [CF_HOURS]: 180 },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.STAGE_FIELD_READ_ONLY,
      details: { fields: [`cf.${CF_HOURS}`] },
    });
  });
});
