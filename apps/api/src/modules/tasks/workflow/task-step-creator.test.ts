/* eslint-disable nodus-internal/max-lines-warn -- тест шага «Создать задачи по шаблону» (#436/#463): создание, конфиденциальность, замок источника и происхождение живут одним набором */
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StepTaskCreateInput } from '../../../core/ports/workflow-step-target.port.js';
import { RecordOriginsRepository } from './record-origins.repository.js';
import { TaskStepCreator } from './task-step-creator.js';

const TX = { tx: true } as never;

const TYPE = {
  id: 'type-1',
  code: 'task.default',
  name: 'Задача',
  category: 'task',
  workflowId: 'wf-1',
  creationForm: null,
};

const STAGE = {
  id: 's-new',
  workflowId: 'wf-1',
  code: null,
  name: 'Новая',
  color: 'neutral',
  sortOrder: 0,
  systemState: 'backlog',
  outcome: null,
  isInitial: true,
  archivedAt: null,
};

const CREATED = {
  id: 't1',
  number: 7,
  title: 'Задача по шаблону',
  systemState: 'backlog',
  projectId: null,
  parentId: null,
  nodeId: null,
  source: 'manual',
  sourceId: null,
};

const INPUT: StepTaskCreateInput = {
  typeId: 'type-1',
  title: 'Задача по шаблону',
  projectId: null,
  nodeId: null,
  parentId: null,
  assigneeId: 'bob',
  deadline: null,
  customFields: {},
  creatorId: 'alice',
  origin: {
    sourceKind: 'task',
    sourceId: 'src-1',
    ownerKind: 'button',
    ownerId: 'btn-1',
    ownerName: 'Создать поручения',
    stepId: '1',
    valueKey: null,
  },
};

function setup() {
  const tasks = {
    stageKeyAt: vi.fn<(tx: unknown, stageId: string, index: number) => Promise<string>>(
      async () => 'a0',
    ),
    create: vi.fn<(data: Record<string, unknown>, tx?: unknown) => Promise<typeof CREATED>>(
      async () => CREATED,
    ),
    lock: vi.fn(async () => void 0),
    updateFields: vi.fn(async () => void 0),
    findWithParticipants: vi.fn(async () => ({ customFields: {} })),
    findLiveRoster: vi.fn(async (id: string) => ({
      id,
      number: id === 't1' ? 7 : 8,
      creatorId: 'alice',
      assigneeId: 'bob',
      participants: [],
    })),
  };
  const checklist = { createInitial: vi.fn(async () => void 0) };
  const press = { ensureForStage: vi.fn(async () => void 0) };
  const relations = { ensure: vi.fn(async () => true) };
  const origins = {
    insert: vi.fn(async () => void 0),
    open: vi.fn(async () => [] as { taskId: string; name: string; valueKey: string | null }[]),
  };
  const policy = {
    withPresets: vi.fn(async (_type: unknown, body: unknown) => body),
    assertComplete: vi.fn(),
  };
  const scope = { assertCreate: vi.fn(async () => void 0) };
  const eventBus = {
    emit: vi.fn<(tx: unknown, type: string, payload?: unknown, meta?: unknown) => Promise<void>>(
      async () => void 0,
    ),
  };
  const catalog = {
    resolveType: vi.fn(async () => TYPE),
    liveStages: vi.fn(async () => [STAGE]),
  };
  const projects = {
    numberContext: vi.fn(async () => ({ projects: [], nodes: [] })),
    lockProject: vi.fn(async () => void 0),
    lockNodeStructure: vi.fn(async () => void 0),
    assertNodeAllowed: vi.fn(async () => void 0),
    assertMembersAllowed: vi.fn(async () => void 0),
    assertTaskProjectVisible: vi.fn(async () => void 0),
  };
  const customFields = {
    prepareCreate: vi.fn(async (args: { input: Record<string, unknown> }) => args.input),
  };
  const numbers = {
    planOnCreate: vi.fn(async () => ({ ok: true, issue: async () => ({}) })),
  };
  const profiles = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  };
  const creator = new TaskStepCreator(
    tasks as never,
    checklist as never,
    press as never,
    relations as never,
    origins as never,
    policy as never,
    scope as never,
    eventBus as never,
    catalog as never,
    projects as never,
    customFields as never,
    numbers as never,
    profiles as never,
  );
  return {
    creator,
    tasks,
    checklist,
    press,
    relations,
    origins,
    policy,
    scope,
    eventBus,
    catalog,
    projects,
    customFields,
    numbers,
    profiles,
  };
}

describe('TaskStepCreator.create (#436)', () => {
  it('создаёт задачу тем же ядром, что обычная дверь, и пишет происхождение', async () => {
    const f = setup();

    const result = await f.creator.create(TX, INPUT);

    expect(result).toEqual({ id: 't1', name: 'Задача по шаблону' });
    expect(f.catalog.resolveType).toHaveBeenCalledWith('type-1', { category: 'task' });
    expect(f.scope.assertCreate).toHaveBeenCalledWith(TYPE, { projectId: null, nodeId: null }, TX);
    // Права нажавшего на проект/папку шаг не проверяет — создание от имени системы.
    expect(f.projects.assertTaskProjectVisible).not.toHaveBeenCalled();
    // Постановщик — нажавший, исполнитель — из шаблона.
    expect(f.tasks.create).toHaveBeenCalledTimes(1);
    expect(f.tasks.create.mock.calls[0]![0]).toMatchObject({
      typeId: 'type-1',
      title: 'Задача по шаблону',
      creatorId: 'alice',
      assigneeId: 'bob',
    });
    expect(f.checklist.createInitial).toHaveBeenCalledWith(TX, 't1', []);
    expect(f.press.ensureForStage).toHaveBeenCalledWith(TX, 'task', 't1', {
      notify: true,
      actorId: 'alice',
    });
    expect(f.eventBus.emit.mock.calls[0]![1]).toBe(TASK_EVENTS.CREATED);
    expect(f.origins.insert).toHaveBeenCalledWith(TX, {
      taskId: 't1',
      ...INPUT.origin,
      actorId: 'alice',
    });
    expect(f.relations.ensure).not.toHaveBeenCalled();
  });

  it('без исполнителя шаблона ответственный — постановщик, уволенный — отказ', async () => {
    const f = setup();

    await f.creator.create(TX, { ...INPUT, assigneeId: null });

    expect(f.tasks.create.mock.calls[0]![0]).toMatchObject({
      creatorId: 'alice',
      assigneeId: 'alice',
    });
    // Исполнитель каждой задачи приходит из окна: уволенного шаг не назначает.
    f.profiles.filterActiveUserIds.mockResolvedValue([]);
    await expect(f.creator.create(TX, INPUT)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('тип не разрешён в месте (#665) — отказ, задача и происхождение не пишутся', async () => {
    const f = setup();
    f.scope.assertCreate.mockRejectedValue(
      new DomainException(
        ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED,
        'Process type is not allowed here',
      ),
    );

    await expect(f.creator.create(TX, INPUT)).rejects.toMatchObject({
      code: ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED,
    });
    expect(f.tasks.create).not.toHaveBeenCalled();
    expect(f.origins.insert).not.toHaveBeenCalled();
  });

  it('место «связанная задача» — связь с исходной и события обеим сторонам', async () => {
    const f = setup();

    await f.creator.create(TX, {
      ...INPUT,
      relation: { kind: 'relates', toTaskId: 'src-1' },
    });

    expect(f.relations.ensure).toHaveBeenCalledWith(TX, {
      fromTaskId: 't1',
      toTaskId: 'src-1',
      kind: 'relates',
      createdBy: 'alice',
    });
    const relationEvents = f.eventBus.emit.mock.calls.filter(
      ([, type]) => type === TASK_EVENTS.RELATION_CHANGED,
    );
    expect(relationEvents).toHaveLength(2);
  });

  it('папка с проектом — узел проверен принадлежностью проекту', async () => {
    const f = setup();

    await f.creator.create(TX, { ...INPUT, projectId: 'project-1', nodeId: 'node-1' });

    expect(f.projects.lockNodeStructure).toHaveBeenCalledWith(TX, 'project-1');
    expect(f.projects.assertNodeAllowed).toHaveBeenCalledWith('project-1', 'node-1', TX);
  });

  it('папка без проекта — отказ «nodeId requires projectId», задача не пишется', async () => {
    const f = setup();

    await expect(
      f.creator.create(TX, { ...INPUT, projectId: null, nodeId: 'node-1' }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(f.tasks.create).not.toHaveBeenCalled();
    expect(f.origins.insert).not.toHaveBeenCalled();
  });

  it('конфиденциальное поручение (#463): флаг доходит до записи, без него — нет', async () => {
    const f = setup();
    await f.creator.create(TX, { ...INPUT, confidential: true });
    expect(f.tasks.create.mock.calls[0]![0]).toMatchObject({ confidential: true });

    // Ручные двери поле не принимают: без флага колонка не пишется вовсе.
    const plain = setup();
    await plain.creator.create(TX, INPUT);
    expect(plain.tasks.create.mock.calls[0]![0]).not.toHaveProperty('confidential');
  });

  it('форма окна (#463): описание, соисполнители и наблюдатели доходят до создания', async () => {
    const f = setup();

    await f.creator.create(TX, {
      ...INPUT,
      description: 'Текст резолюции',
      coexecutorIds: ['carol'],
      observerIds: ['dave'],
    });

    expect(f.tasks.create.mock.calls[0]![0]).toMatchObject({
      description: 'Текст резолюции',
      participants: expect.arrayContaining([
        { userId: 'carol', role: 'coexecutor', muted: false },
        { userId: 'dave', role: 'observer', muted: true },
      ]),
    });
    // Участники — только действующие, как ответственный.
    expect(f.profiles.filterActiveUserIds).toHaveBeenCalledWith(['bob', 'carol', 'dave'], TX);
  });

  it('обязательность формы проверяет ядро создания один раз', async () => {
    const f = setup();

    await f.creator.create(TX, INPUT);

    expect(f.policy.assertComplete).toHaveBeenCalledWith(
      TYPE,
      expect.objectContaining({ title: 'Задача по шаблону' }),
    );
    // Обязательность проверяет ядро создания один раз — после умолчаний
    // атрибутов (ранняя проверка отвергала бы поле, которое заполнит умолчание).
    expect(f.policy.assertComplete.mock.calls.length).toBe(1);
  });

  it('пустое обязательное поле формы — 422 PROCESS_TYPE_FIELDS_REQUIRED', async () => {
    const f = setup();
    f.policy.assertComplete.mockImplementation(() => {
      throw new DomainException(
        ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
        'Required creation fields are missing',
      );
    });

    await expect(f.creator.create(TX, INPUT)).rejects.toMatchObject({
      code: ErrorCode.PROCESS_TYPE_FIELDS_REQUIRED,
    });
    expect(f.tasks.create).not.toHaveBeenCalled();
  });

  it('уволенный соисполнитель — 422, задача не пишется', async () => {
    const f = setup();
    f.profiles.filterActiveUserIds.mockImplementation(async (ids: string[]) =>
      ids.filter((id) => id !== 'gone'),
    );

    await expect(f.creator.create(TX, { ...INPUT, coexecutorIds: ['gone'] })).rejects.toMatchObject(
      { code: ErrorCode.VALIDATION_FAILED, details: { userIds: ['gone'] } },
    );
    expect(f.tasks.create).not.toHaveBeenCalled();
  });
});

describe('TaskStepCreator.lockSource (#436)', () => {
  it('задача — замок строки задачи', async () => {
    const f = setup();

    await f.creator.lockSource(TX, { kind: 'task', id: 't1' });

    expect(f.tasks.lock).toHaveBeenCalledWith(TX, 't1');
  });

  it('письмо — строка письма под FOR UPDATE', async () => {
    const execute = vi.fn(async () => 1);
    const f = setup();

    await f.creator.lockSource({ $executeRaw: execute } as never, { kind: 'letter', id: 'l1' });

    const [chunks, id] = execute.mock.calls[0] as unknown as [string[], string];
    expect(chunks.join('?')).toContain('FROM letters');
    expect(chunks.join('?')).toContain('FOR UPDATE');
    expect(id).toBe('l1');
    expect(f.tasks.lock).not.toHaveBeenCalled();
  });

  it('папка — строка project_nodes под FOR UPDATE (#865)', async () => {
    const execute = vi.fn(async () => 1);
    const f = setup();

    await f.creator.lockSource({ $executeRaw: execute } as never, { kind: 'node', id: 'n1' });

    const [chunks, id] = execute.mock.calls[0] as unknown as [string[], string];
    expect(chunks.join('?')).toContain('FROM project_nodes');
    expect(chunks.join('?')).toContain('FOR UPDATE');
    expect(id).toBe('n1');
    expect(f.tasks.lock).not.toHaveBeenCalled();
  });

  it('проект — строка projects под FOR UPDATE (#856)', async () => {
    const execute = vi.fn(async () => 1);
    const f = setup();

    await f.creator.lockSource({ $executeRaw: execute } as never, { kind: 'project', id: 'p1' });

    const [chunks, id] = execute.mock.calls[0] as unknown as [string[], string];
    expect(chunks.join('?')).toContain('FROM projects');
    expect(chunks.join('?')).toContain('FOR UPDATE');
    expect(id).toBe('p1');
    expect(f.tasks.lock).not.toHaveBeenCalled();
  });
});

describe('TaskStepCreator.openOrigins (#436)', () => {
  it('отдаёт незакрытые задачи шага из записи', async () => {
    const f = setup();
    const open = [{ taskId: 't1', name: 'Задача по шаблону', valueKey: 'u-1' }];
    f.origins.open.mockResolvedValue(open);

    await expect(f.creator.openOrigins(TX, { kind: 'task', id: 'src-1' }, '1')).resolves.toEqual(
      open,
    );
    expect(f.origins.open).toHaveBeenCalledWith(TX, { kind: 'task', id: 'src-1' }, '1');
  });
});

describe('RecordOriginsRepository.open (#436)', () => {
  it('фильтрует удалённые и закрытые задачи в самом запросе', async () => {
    const rows = [
      { valueKey: null, task: { id: 't1', title: 'Поручение' } },
      { valueKey: 'u-1', task: { id: 't2', title: 'Поручение → АР' } },
    ];
    const tx = { recordOrigin: { findMany: vi.fn(async () => rows) } } as never;

    const result = await new RecordOriginsRepository({} as never).open(
      tx,
      { kind: 'task', id: 'src-1' },
      '1',
    );

    const args = (tx as unknown as { recordOrigin: { findMany: { mock: { calls: unknown[][] } } } })
      .recordOrigin.findMany.mock.calls[0]![0];
    expect(args).toMatchObject({
      where: {
        sourceKind: 'task',
        sourceId: 'src-1',
        stepId: '1',
        // «Закрыта» — итоговая фаза маршрута; удалённая задача не держит шаг.
        task: { deletedAt: null, systemState: { notIn: ['closed'] } },
      },
    });
    expect(result).toEqual([
      { taskId: 't1', name: 'Поручение', valueKey: null },
      { taskId: 't2', name: 'Поручение → АР', valueKey: 'u-1' },
    ]);
  });
});
