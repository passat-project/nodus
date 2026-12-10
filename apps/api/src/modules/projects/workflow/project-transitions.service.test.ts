import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, PROJECT_EVENTS, type AuthUser } from '@nodus/contracts';

import type { ProjectRow } from '../projects.repository.js';
import { ProjectTransitionsService } from './project-transitions.service.js';

const PROJECT_ID = '10000000-0000-4000-8000-000000000001';
const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const WORKFLOW_ID = '51000000-0000-4000-8000-000000000001';
const TRANSITION_ID = '51000000-0000-4000-8200-000000000001';
const ACTION_ID = '51000000-0000-4000-8300-000000000001';

const USER: AuthUser = {
  id: '20000000-0000-4000-8000-000000000001',
  email: 'pm@nodus.by',
  displayName: 'Руководитель',
  permissions: [],
  modules: ['projects'],
};

/** Минимальная строка проекта для тестов прикладного сервиса кнопок (#856). */
function projectRow(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: PROJECT_ID,
    name: 'Договор А',
    description: '',
    color: 'blue',
    visibility: 'open',
    status: 'active',
    workflowId: WORKFLOW_ID,
    stageId: '51000000-0000-4000-8100-000000000001',
    systemState: 'active',
    stateChangedAt: new Date(),
    typeId: TYPE_ID,
    type: { id: TYPE_ID, name: 'Договор', workflowId: WORKFLOW_ID },
    portfolioId: null,
    portfolio: null,
    managerId: USER.id,
    creatorId: USER.id,
    startsAt: null,
    endsAt: null,
    completedAt: null,
    archivedAt: null,
    customFields: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ProjectRow;
}

/** Фабрика сервиса переходов/действий проекта со всеми моками портов. */
function makeService(row: ProjectRow = projectRow()) {
  const txRunner = {
    run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };
  const projects = {
    assertVisible: vi.fn(async () => row),
    findOne: vi.fn(async () => ({ id: PROJECT_ID, name: row.name })),
  };
  const repo = { findById: vi.fn(async () => row) };
  const types = {
    list: vi.fn(async () => [
      { id: TYPE_ID, name: 'Договор', workflowId: WORKFLOW_ID },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Тема', workflowId: 'wf-2' },
    ]),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => [{ userId: USER.id, source: 'manager' }]),
  };
  const queries = { detail: vi.fn(async () => ({ id: PROJECT_ID, name: row.name })) };
  const events = { emit: vi.fn(async () => undefined) };
  const engine = {
    available: vi.fn(async () => [{ id: TRANSITION_ID, name: 'В проектирование', form: null }]),
    availableActions: vi.fn(async () => [{ id: ACTION_ID, name: 'Отметить', form: null }]),
    execute: vi.fn(async () => ({
      stageChanged: true,
      overriddenGates: [],
      createdTasks: [],
      autoNumbers: {},
    })),
    pressAction: vi.fn(async () => ({
      actionId: ACTION_ID,
      actionName: 'Отметить',
      stageName: 'Подготовка',
      recordId: 'rec-1',
      createdTasks: [],
    })),
  };
  const stepInputs = { decorate: vi.fn(async (_tx: unknown, items: unknown[]) => items) };
  const workflowBridge = {
    stagesCatalog: vi.fn(async (refs: { typeId: string; typeName: string }[]) =>
      refs.map((ref, idx) => ({
        id: `stage-${idx}`,
        name: `Стадия ${idx}`,
        order: idx,
        systemState: 'active',
        color: 'info',
        typeId: ref.typeId,
        typeName: ref.typeName,
      })),
    ),
  };
  const cells = { previewFormulas: vi.fn(async () => ({})) };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const service = new ProjectTransitionsService(
    txRunner as never,
    projects as never,
    repo as never,
    types as never,
    participants as never,
    queries as never,
    events as never,
    engine as never,
    stepInputs as never,
    workflowBridge as never,
    cells as never,
    logger as never,
  );
  return { service, engine, events, workflowBridge };
}

describe('ProjectTransitionsService (#856)', () => {
  it('stagesCatalog фильтрует типы по typeId и возвращает каталог стадий', async () => {
    const { service, workflowBridge } = makeService();
    const all = await service.stagesCatalog({});
    expect(all).toHaveLength(2);

    const onlyContract = await service.stagesCatalog({ typeId: TYPE_ID });
    expect(onlyContract).toHaveLength(1);
    expect(workflowBridge.stagesCatalog).toHaveBeenLastCalledWith([
      { id: TYPE_ID, name: 'Договор', workflowId: WORKFLOW_ID },
    ]);
  });

  it('архивный проект: listTransitions/listActions возвращают [], выполнение даёт 422 PROJECT_ARCHIVED', async () => {
    const { service, engine } = makeService(
      projectRow({ status: 'archived', archivedAt: new Date() }),
    );
    expect(await service.listTransitions(USER, PROJECT_ID)).toEqual([]);
    expect(await service.listActions(USER, PROJECT_ID)).toEqual([]);
    expect(engine.available).not.toHaveBeenCalled();

    await expect(
      service.executeTransition(USER, PROJECT_ID, TRANSITION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_ARCHIVED });
    await expect(service.pressAction(USER, PROJECT_ID, ACTION_ID, {})).rejects.toMatchObject({
      code: ErrorCode.PROJECT_ARCHIVED,
    });
  });

  it('executeTransition и pressAction выполняют движок и возвращают обновлённый проект', async () => {
    const { service, engine, events } = makeService();
    const tr = await service.executeTransition(USER, PROJECT_ID, TRANSITION_ID, {});
    expect(engine.execute).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_ID,
      'project',
      expect.objectContaining({ id: USER.id }),
      { transitionId: TRANSITION_ID },
      expect.any(Object),
    );
    expect(tr.project).toMatchObject({ id: PROJECT_ID });

    const act = await service.pressAction(USER, PROJECT_ID, ACTION_ID, {
      form: { comment: 'Готово' },
    });
    expect(engine.pressAction).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_EVENTS.ACTION_PRESSED,
      expect.objectContaining({
        projectId: PROJECT_ID,
        actionId: ACTION_ID,
        comment: 'Готово',
      }),
      expect.anything(),
    );
    expect(act.project).toMatchObject({ id: PROJECT_ID });
  });
});
