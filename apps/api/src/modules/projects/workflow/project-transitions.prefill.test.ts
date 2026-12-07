import { describe, expect, it, vi } from 'vitest';
import { customFieldKey, type WorkflowAction } from '@nodus/contracts';

import { ProjectTransitionsService } from './project-transitions.service.js';
import { CREATOR, ID, row, user } from '../projects-service.test-kit.js';

/** Тесты действий проекта, архивного запрета и формульных префиллов окна (#856). */

const FIELD_ID = '55700000-0000-4000-8000-000000000019';
const ACTION_ID = '51000000-0000-4000-8200-000000000001';

describe('ProjectTransitionsService: архив и формулы-префиллы (#856)', () => {
  function makeService(archivedAt: Date | null) {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const action: WorkflowAction = {
      id: ACTION_ID,
      name: 'Уточнить данные',
      display: 'button',
      form: {
        enabled: true,
        title: 'Уточнить данные',
        sections: [
          {
            kind: 'fields',
            fields: [{ key: customFieldKey(FIELD_ID) }, { key: 'endDate' }],
            formulas: {
              [customFieldKey(FIELD_ID)]: { kind: 'literal', value: 'ИНВ-1' },
              endDate: { kind: 'literal', value: '2026-12-31' },
            },
          },
        ],
      },
      blockedBy: [],
      validators: [],
      stepInputs: [],
    };
    const cells = {
      evaluate: vi.fn(
        async (_kind: string, _id: string, _ast: unknown, opts: { fieldId?: string }) =>
          opts.fieldId
            ? { value: 'ИНВ-1', error: null }
            : { value: null, error: { code: 'eval_failed', message: 'boom' } },
      ),
    };
    const engine = {
      availableActions: vi.fn(async () => [action]),
      availableTransitions: vi.fn(async () => []),
    };
    const stepInputs = {
      decorate: vi.fn(async (_tx: unknown, _host: unknown, _u: unknown, bundle: unknown) => bundle),
    };
    const service = new ProjectTransitionsService(
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { assertVisible: vi.fn(async () => row({ archivedAt })) } as never,
      {} as never,
      { list: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { emit: vi.fn() } as never,
      engine as never,
      stepInputs as never,
      { stagesCatalog: vi.fn(async () => []) } as never,
      cells as never,
      logger as never,
    );
    return { service, cells, logger };
  }

  it('возвращает пустой список переходов и действий для архивного проекта', async () => {
    const { service } = makeService(new Date('2026-11-01T00:00:00.000Z'));
    expect(await service.listTransitions(user(CREATOR), ID)).toEqual([]);
    expect(await service.listActions(user(CREATOR), ID)).toEqual([]);
  });

  it('вычисляет формулы-префиллы действий и логирует ошибку без падения', async () => {
    const { service, cells, logger } = makeService(null);
    const actions = await service.listActions(user(CREATOR), ID);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.formPrefill).toEqual({ [customFieldKey(FIELD_ID)]: 'ИНВ-1' });
    expect(cells.evaluate).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: ID, key: 'endDate', code: 'eval_failed' }),
      expect.any(String),
    );
  });
});
