import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AutomationVia, type CatalogStep } from '@nodus/contracts';

import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import type { StepRunContext, StepRunner } from './step-runner.service.js';
import type { WorkflowStepTargetRegistry } from './step-target.registry.js';
import type { RegistryStepWriter } from '../../../registries/ports/registry-step-writer.port.js';
import {
  runAddRegistryRowStep,
  runDeleteRegistryRowStep,
  runUpdateRegistryRowStep,
} from './step-runner.registries.js';

const u = (n: number) => `00000000-0000-4000-8000-000000000${String(n).padStart(3, '0')}`;
const [REGISTRY_ID, HOST_ID, PROJECT_ID, NODE_ID, ACTOR_ID, ROW_ID] = [
  101, 102, 103, 104, 105, 106,
].map(u) as [string, string, string, string, string, string];
const SAVE_FIELD_ID = '11111111-1111-4111-8111-111111111111';
const COL_FIELD_ID = '22222222-2222-4222-8222-222222222222';
const VIA: AutomationVia = {
  kind: 'step',
  buttonKind: 'transition',
  buttonId: 'btn-1',
  buttonName: 'Кнопка',
  sourceKind: 'task',
  sourceId: HOST_ID,
  actorId: ACTOR_ID,
  cascade: false,
};
const TX = {} as TransactionClient;
type AddStep = Extract<CatalogStep, { kind: 'add_registry_row' }>;
type UpdateStep = Extract<CatalogStep, { kind: 'update_registry_row' }>;
type DeleteStep = Extract<CatalogStep, { kind: 'delete_registry_row' }>;

/** Создаёт контекст выполнения шага для заданного вида записи-хоста. */
const makeCtx = (kind: 'task' | 'letter' | 'node' | 'registry_row' = 'task'): StepRunContext => ({
  host: { kind, id: HOST_ID },
  actor: { id: ACTOR_ID, permissions: [] },
  owner: { kind: 'button', buttonKind: 'transition', id: 'btn-1', name: 'Кнопка' },
  depth: 0,
  transition: vi.fn(async () => undefined),
});

/** Создаёт окружение условий с одной записью-хостом. */
const makeRuntime = (values: Record<string, unknown> = {}): ConditionRuntime =>
  ({
    matching: vi.fn(async () => ({
      records: [
        {
          kind: 'task',
          id: HOST_ID,
          name: 'Запись',
          typeId: null,
          stageId: null,
          values,
          projectId: PROJECT_ID,
          parentId: null,
          nodeId: NODE_ID,
        },
      ],
      overflowed: false,
    })),
  }) as unknown as ConditionRuntime;

/** Создаёт заглушку исполнителя шагов, порта реестра и реестра целей. */
function setup(customFields: Record<string, unknown> = {}) {
  const stepError = new DomainException(ErrorCode.WORKFLOW_STEP_FAILED, 'Step failed');
  const values = vi.fn(async () => ({ customFields }));
  const failure = vi.fn(async () => stepError);
  const consumeOps = vi.fn(async () => undefined);
  const runner = { values, failure, consumeOps } as unknown as StepRunner;
  const writer: RegistryStepWriter = {
    addRowFromStep: vi.fn(async () => ({ id: ROW_ID, title: 'Строка 1' })),
    updateMatchingRowsFromStep: vi.fn(async () => [{ id: ROW_ID, title: 'Строка 1' }]),
    deleteMatchingRowsFromStep: vi.fn(async () => [{ id: ROW_ID, title: 'Строка 1' }]),
  };
  const writeFields = vi.fn(async () => undefined);
  const targets = { find: vi.fn(() => ({ writeFields })) } as unknown as WorkflowStepTargetRegistry;
  return { runner, values, failure, stepError, writer, targets, writeFields };
}

describe('шаги каталога для реестров (#636)', () => {
  it('runAddRegistryRowStep: отказ без writer, создание строки с saveToField и без него', async () => {
    const env = setup({ [COL_FIELD_ID]: 'Значение', emptyCol: null, undefCol: undefined });
    const step: AddStep = {
      kind: 'add_registry_row',
      id: 's1',
      condition: null,
      registryId: REGISTRY_ID,
      writes: [{ field: `cf.${COL_FIELD_ID}`, value: { kind: 'value', value: 'Значение' } }],
      saveToField: `cf.${SAVE_FIELD_ID}`,
    };
    const call = (
      s: AddStep,
      writer: RegistryStepWriter | undefined,
      kind: 'task' | 'node' | 'registry_row' = 'task',
    ) =>
      runAddRegistryRowStep(
        env.runner,
        writer,
        env.targets,
        TX,
        s,
        '1',
        makeCtx(kind),
        makeRuntime(),
        VIA,
      );

    await expect(call(step, undefined)).rejects.toBe(env.stepError);
    expect(env.failure).toHaveBeenCalledWith(
      TX,
      expect.anything(),
      '1',
      'add_registry_row',
      'record_unsupported',
      null,
    );

    const result = await call(step, env.writer, 'task');
    expect(env.writer.addRowFromStep).toHaveBeenCalledWith(TX, {
      registryId: REGISTRY_ID,
      values: { [COL_FIELD_ID]: 'Значение' },
      context: {
        hostKind: 'task',
        hostId: HOST_ID,
        projectId: PROJECT_ID,
        nodeId: NODE_ID,
        taskId: HOST_ID,
        letterId: null,
        actorId: ACTOR_ID,
        actorPermissions: [],
        via: VIA,
      },
    });
    expect(env.writeFields).toHaveBeenCalledWith(
      TX,
      HOST_ID,
      {
        customFields: { [SAVE_FIELD_ID]: ROW_ID },
        trustedFieldIds: [SAVE_FIELD_ID],
        allowStageReadOnly: true,
      },
      { actorId: ACTOR_ID },
    );
    expect(result).toEqual({
      step: '1',
      kind: 'add_registry_row',
      skipped: false,
      records: [{ kind: 'registry_row', id: ROW_ID }],
    });

    const noSaveStep: AddStep = { ...step, saveToField: undefined };
    await call(noSaveStep, env.writer, 'node');
    expect(env.targets.find).toHaveBeenCalledTimes(1);

    const domainErr = new DomainException(ErrorCode.VALIDATION_FAILED, 'Bad field');
    vi.mocked(env.writer.addRowFromStep).mockRejectedValueOnce(domainErr);
    await expect(call(noSaveStep, env.writer, 'registry_row')).rejects.toBe(env.stepError);
    expect(env.failure).toHaveBeenLastCalledWith(
      TX,
      expect.anything(),
      '1',
      'add_registry_row',
      'field_invalid',
      null,
      domainErr,
    );
  });

  it('runUpdateRegistryRowStep: отказ без writer, ref_field (заполнен/пуст) и рамки с where', async () => {
    const env = setup({ [COL_FIELD_ID]: 42 });
    const refStep: UpdateStep = {
      kind: 'update_registry_row',
      id: 's2',
      condition: null,
      registryId: REGISTRY_ID,
      scope: 'ref_field',
      refField: `cf.${SAVE_FIELD_ID}`,
      where: [],
      match: 'latest',
      writes: [{ field: `cf.${COL_FIELD_ID}`, value: { kind: 'value', value: 42 } }],
    };
    const call = (
      s: UpdateStep,
      writer: RegistryStepWriter | undefined,
      stepNo: string,
      vals?: Record<string, unknown>,
      kind: 'task' | 'letter' = 'task',
    ) =>
      runUpdateRegistryRowStep(
        env.runner,
        writer,
        TX,
        s,
        stepNo,
        makeCtx(kind),
        makeRuntime(vals),
        VIA,
      );

    await expect(call(refStep, undefined, '2')).rejects.toBe(env.stepError);

    const res1 = await call(refStep, env.writer, '2', { [SAVE_FIELD_ID]: ROW_ID }, 'letter');
    expect(env.writer.updateMatchingRowsFromStep).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({
        scope: 'ref_field',
        refRowId: ROW_ID,
        match: 'latest',
        values: { [COL_FIELD_ID]: 42 },
      }),
    );
    expect(res1.records).toEqual([{ kind: 'registry_row', id: ROW_ID }]);

    vi.mocked(env.writer.updateMatchingRowsFromStep).mockResolvedValueOnce([]);
    const resEmpty = await call(refStep, env.writer, '2', { [SAVE_FIELD_ID]: '' });
    expect(env.writer.updateMatchingRowsFromStep).toHaveBeenLastCalledWith(
      TX,
      expect.objectContaining({ refRowId: null }),
    );
    expect(resEmpty).toEqual({
      step: '2',
      kind: 'update_registry_row',
      skipped: false,
      records: [],
    });

    env.values
      .mockResolvedValueOnce({ customFields: { [COL_FIELD_ID]: 'Новый' } })
      .mockResolvedValueOnce({ customFields: { [SAVE_FIELD_ID]: 'Ключ' } });
    const scopedStep: UpdateStep = {
      ...refStep,
      scope: 'project',
      refField: undefined,
      match: 'all',
      where: [
        { field: `cf.${SAVE_FIELD_ID}`, op: 'eq', value: { kind: 'value', value: 'Ключ' } },
        { field: `cf.${COL_FIELD_ID}`, op: 'filled' },
      ],
    };
    await call(scopedStep, env.writer, '3');
    expect(env.writer.updateMatchingRowsFromStep).toHaveBeenLastCalledWith(
      TX,
      expect.objectContaining({
        scope: 'project',
        refRowId: null,
        match: 'all',
        where: [
          { fieldId: SAVE_FIELD_ID, op: 'eq', value: 'Ключ' },
          { fieldId: COL_FIELD_ID, op: 'filled' },
        ],
      }),
    );
  });

  it('runDeleteRegistryRowStep: отказ без writer, удаление по ref_field и all + where', async () => {
    const env = setup();
    const base: DeleteStep = {
      kind: 'delete_registry_row',
      id: 's4',
      condition: null,
      registryId: REGISTRY_ID,
      scope: 'ref_field',
      refField: `cf.${SAVE_FIELD_ID}`,
      where: [],
      match: 'latest',
    };
    const run = (
      s: DeleteStep,
      w: RegistryStepWriter | undefined,
      n: string,
      v?: Record<string, unknown>,
    ) => runDeleteRegistryRowStep(env.runner, w, TX, s, n, makeCtx(), makeRuntime(v), VIA);

    await expect(run(base, undefined, '4')).rejects.toBe(env.stepError);
    expect(env.failure).toHaveBeenCalledWith(
      TX,
      expect.anything(),
      '4',
      'delete_registry_row',
      'record_unsupported',
      null,
    );

    await run(base, env.writer, '4', { [SAVE_FIELD_ID]: ROW_ID });
    expect(env.writer.deleteMatchingRowsFromStep).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ scope: 'ref_field', refRowId: ROW_ID, where: [] }),
    );

    env.values.mockResolvedValueOnce({ customFields: { [COL_FIELD_ID]: 'Удалить' } });
    vi.mocked(env.writer.deleteMatchingRowsFromStep).mockResolvedValueOnce([]);
    const res = await run(
      {
        ...base,
        scope: 'all',
        refField: undefined,
        match: 'all',
        where: [
          { field: `cf.${COL_FIELD_ID}`, op: 'eq', value: { kind: 'value', value: 'Удалить' } },
        ],
      },
      env.writer,
      '5',
    );
    expect(env.writer.deleteMatchingRowsFromStep).toHaveBeenLastCalledWith(
      TX,
      expect.objectContaining({
        scope: 'all',
        match: 'all',
        where: [{ fieldId: COL_FIELD_ID, op: 'eq', value: 'Удалить' }],
      }),
    );
    expect(res).toEqual({ step: '5', kind: 'delete_registry_row', skipped: false, records: [] });
  });
});
