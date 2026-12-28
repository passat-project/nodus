import { describe, expect, it } from 'vitest';
import { Permission } from '@nodus/contracts';

import { DuplicateTaskSourceError } from './tasks.repository.js';
import { ACTIVE, CLOSED_INITIAL, STAGE, TX, USER, setup } from './tasks.service.test-helper.js';

describe('TasksService', () => {
  it('«В задачу»: параллельный клик проиграл unique-дедупу — задача победителя, не 409', async () => {
    const { service, repo } = setup();
    repo.findLiveIdBySource.mockResolvedValueOnce(null).mockResolvedValueOnce('winner');
    repo.create.mockRejectedValueOnce(new DuplicateTaskSourceError());
    const item = await service.create(USER, {
      title: 'Из чата',
      sourceMessageId: '00000000-0000-4000-8000-000000000001',
    } as never);
    expect(item).toEqual({ id: 'winner' });
    expect(repo.findLiveIdBySource).toHaveBeenLastCalledWith(
      'alice',
      '00000000-0000-4000-8000-000000000001',
    );
  });

  it('дубль без живого победителя (удалён) — ошибка не глотается', async () => {
    const { service, repo } = setup();
    repo.create.mockRejectedValueOnce(new DuplicateTaskSourceError());
    await expect(
      service.create(USER, { title: 'Из чата', sourceMessageId: 'm1' } as never),
    ).rejects.toBeInstanceOf(DuplicateTaskSourceError);
  });

  it('обычное создание: ключ начала колонки, стартовый чек-лист', async () => {
    const { service, repo, engine } = setup();
    await service.create(USER, {
      title: 'Т',
      checklist: ['a'],
    } as never);
    expect(repo.stageKeyAt).toHaveBeenCalledWith(TX, 's-new', 0);
    expect(repo.create.mock.calls[0]![0]).toMatchObject({ stageOrder: 'a0', checklistTotal: 1 });
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('создание в стадии «В работе» — переход в той же транзакции (#402)', async () => {
    const { service, repo, catalog, engine } = setup();
    catalog.liveStages.mockResolvedValue([STAGE, ACTIVE]);
    await service.create(USER, { title: 'Т', stageId: 's-active' } as never);
    // Строка рождается в начальной стадии, целевая стадия — переходом.
    expect(repo.create.mock.calls[0]![0]).toMatchObject({
      stageId: 's-new',
      systemState: 'backlog',
    });
    expect(engine.execute).toHaveBeenCalledWith(
      TX,
      't1',
      'task',
      USER,
      { stageId: 's-active' },
      { confirmEmptyNumberParts: undefined },
    );
  });

  it('закрытая «начальная» стадия не создаёт закрытую задачу — берётся открытая (#402)', async () => {
    const { service, repo, catalog } = setup();
    catalog.liveStages.mockResolvedValue([CLOSED_INITIAL, STAGE, ACTIVE]);
    await service.create(USER, { title: 'Т' } as never);
    expect(repo.create.mock.calls[0]![0]).toMatchObject({
      stageId: 's-new',
      systemState: 'backlog',
    });
  });

  it('несуществующий stageId — 404, задача не создаётся (#402)', async () => {
    const { service, repo } = setup();
    await expect(
      service.create(USER, { title: 'Т', stageId: 's-missing' } as never),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('явный stageId передаётся движку как стадия, даже если состояние совпадает (#402)', async () => {
    const { service, repo, catalog, engine } = setup();
    const secondBacklog = {
      id: 's-new-2',
      name: 'Вторая',
      color: 'neutral',
      sortOrder: 1,
      systemState: 'backlog',
      outcome: null,
      isInitial: false,
      archivedAt: null,
    };
    catalog.liveStages.mockResolvedValue([STAGE, secondBacklog]);
    engine.execute.mockResolvedValueOnce({ stage: secondBacklog, recordId: 'rec-1' } as never);
    await service.create(USER, { title: 'Т', stageId: 's-new-2' } as never);
    expect(repo.create.mock.calls[0]![0]).toMatchObject({ stageId: 's-new' });
    expect(engine.execute).toHaveBeenCalledWith(
      TX,
      't1',
      'task',
      USER,
      { stageId: 's-new-2' },
      { confirmEmptyNumberParts: undefined },
    );
  });

  it('явный stageId: движок ушёл в другую стадию — NOT_ALLOWED', async () => {
    const { service, catalog } = setup();
    const secondBacklog = {
      id: 's-new-2',
      name: 'Вторая',
      color: 'neutral',
      sortOrder: 1,
      systemState: 'backlog',
      outcome: null,
      isInitial: false,
      archivedAt: null,
    };
    catalog.liveStages.mockResolvedValue([STAGE, secondBacklog]);
    await expect(
      service.create(USER, { title: 'Т', stageId: 's-new-2' } as never),
    ).rejects.toMatchObject({ code: 'WORKFLOW_TRANSITION_NOT_ALLOWED' });
  });

  it('тип резолвится портом «Процессов» с актором: явный выбор — с проверкой создания', async () => {
    const { service, catalog } = setup();
    await service.create(USER, { title: 'Т' } as never);
    expect(catalog.resolveType).toHaveBeenCalledWith(undefined, {
      category: 'task',
      requireCreatable: false,
      actorId: 'alice',
    });
    await service.create(USER, { title: 'Т', typeId: 'type' } as never);
    expect(catalog.resolveType).toHaveBeenCalledWith('type', {
      category: 'task',
      requireCreatable: true,
      actorId: 'alice',
    });
  });

  it('удаление: дети — к ближайшему ЖИВОМУ предку под очередью дерева', async () => {
    const { service, repo, press } = setup();
    await service.remove(
      { ...USER, id: 'alice', permissions: [Permission.TASK_CREATOR_DELETE] },
      't1',
    );
    expect(repo.lockTree).toHaveBeenCalledWith(TX);
    expect(repo.liveAncestorId).toHaveBeenCalledWith(TX, 't1');
    expect(repo.reparentChildren).toHaveBeenCalledWith(TX, 't1', 'grand');
    expect(press.cancelForRecord).toHaveBeenCalledWith(TX, 'task', 't1');
    expect(repo.lockTree.mock.invocationCallOrder[0]).toBeLessThan(
      repo.liveAncestorId.mock.invocationCallOrder[0]!,
    );
  });

  it('удаление: в payload DELETED уходят ответственный и соисполнители (#1545)', async () => {
    const { service, query, eventBus } = setup();
    query.visibleRow.mockResolvedValueOnce({
      id: 't1',
      number: 7,
      title: 'Т',
      creatorId: 'alice',
      assigneeId: 'bob',
      projectId: 'p1',
      nodeId: null,
      parentId: null,
      participants: [
        { userId: 'co', role: 'coexecutor' },
        { userId: 'ob', role: 'observer' },
      ],
    });
    await service.remove(
      { ...USER, id: 'alice', permissions: [Permission.TASK_CREATOR_DELETE] },
      't1',
    );
    const call = eventBus.emit.mock.calls.find((c) => c[1] === 'task.deleted');
    expect(call?.[2]).toMatchObject({
      taskId: 't1',
      assigneeId: 'bob',
      coexecutorIds: ['co'],
    });
  });

  it('подзадача со скрытым пресетом другого проекта не наследует nodeId родителя (#1390)', async () => {
    const { service, repo, catalog, query } = setup();
    const PROJECT_A = '11111111-1111-4111-8111-111111111111';
    const PROJECT_B = '22222222-2222-4222-8222-222222222222';
    const NODE_A = '33333333-3333-4333-8333-333333333333';
    catalog.resolveType.mockResolvedValue({
      id: 'type',
      workflowId: 'wf',
      category: 'task',
      name: 'Переработка',
      creationForm: {
        fields: [{ key: 'project', label: null, required: false, preset: PROJECT_B }],
        chips: [],
      },
    });
    query.visibleRow.mockResolvedValue({
      id: 'parent-1',
      creatorId: 'alice',
      assigneeId: 'alice',
      participants: [],
      systemState: 'in_progress',
      projectId: PROJECT_A,
      nodeId: NODE_A,
    } as never);
    await service.create(USER, {
      title: 'Подзадача',
      typeId: 'type',
      parentId: 'parent-1',
    } as never);
    expect(repo.create.mock.calls[0]![0]).toMatchObject({
      projectId: PROJECT_B,
      nodeId: null,
    });
  });
});
