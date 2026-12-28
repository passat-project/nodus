import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ProcessCatalogReaderProvider } from './process-catalog-reader.provider.js';

/** Read-порт «Процессов» (ADR-0012, ADR-0024): разрешение типа в маршрут с
 *  проверкой категории/архива/скрытости, гидратация типов и стадий, каталог
 *  стадий. Репозитории мокаются. */

const TYPE = {
  id: 'type-1',
  code: 'task.default',
  name: 'Стандартный',
  category: 'task',
  direction: null,
  icon: 'square-check',
  color: 'neutral',
  description: '',
  creatable: true,
  isSystem: true,
  sortOrder: 0,
  archivedAt: null as Date | null,
};

const stage = (id: string, workflowId = 'wf-1') => ({
  id,
  workflowId,
  code: null,
  name: `Стадия ${id}`,
  color: 'neutral',
  sortOrder: 0,
  systemState: 'backlog',
  outcome: null,
  isInitial: true,
  archivedAt: null,
});

function setup(type: Record<string, unknown> | null = TYPE) {
  const types = {
    findLiveById: vi.fn(async () => type),
    findByCode: vi.fn(async () => type),
    findById: vi.fn(async () => type),
    findByIds: vi.fn(async () => (type ? [type] : [])),
    workflowIdOf: vi.fn(async () => 'wf-1'),
    list: vi.fn(async () => [TYPE]),
    workflowMap: vi.fn(async () => new Map([[TYPE.id, 'wf-1']])),
  };
  const workflows = {
    findStages: vi.fn(async () => [stage('s1')]),
    findStagesOfWorkflows: vi.fn(async () => [stage('s1')]),
    stagesByIds: vi.fn(async () => [stage('s1')]),
    findStageById: vi.fn(async () => stage('s1')),
    creationOf: vi.fn(async () => null),
    creationAndBranchesOf: vi.fn(async () => ({ creation: null, startBranches: [] })),
  };
  const membership = { effectiveRoles: vi.fn(async () => [] as { id: string; code: string }[]) };
  return {
    reader: new ProcessCatalogReaderProvider(
      types as never,
      workflows as never,
      membership as never,
    ),
    types,
    workflows,
    membership,
  };
}

describe('ProcessCatalogReader (#428)', () => {
  it('resolveType без id — системный «Стандартный» с маршрутом', async () => {
    const { reader } = setup();
    const type = await reader.resolveType(undefined, { category: 'task' });
    expect(type.id).toBe(TYPE.id);
    expect(type.workflowId).toBe('wf-1');
  });

  it('тип чужой категории — 404 (задача не идёт по маршруту письма)', async () => {
    const { reader } = setup({ ...TYPE, category: 'letter' });
    await expect(reader.resolveType(TYPE.id, { category: 'task' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('архивный тип — 404', async () => {
    const { reader } = setup({ ...TYPE, archivedAt: new Date() });
    await expect(reader.resolveType(TYPE.id, { category: 'task' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('скрытый тип при явном выборе — 409, при неявном — можно', async () => {
    const { reader } = setup({ ...TYPE, creatable: false });
    await expect(
      reader.resolveType(TYPE.id, { category: 'task', requireCreatable: true }),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    await expect(reader.resolveType(undefined, { category: 'task' })).resolves.toMatchObject({
      id: TYPE.id,
    });
  });

  it('typeRefs и stagesByIds — пачкой, пустые списки без запросов', async () => {
    const { reader, types, workflows } = setup();
    await expect(reader.typeRefs([TYPE.id])).resolves.toEqual([
      {
        id: TYPE.id,
        code: TYPE.code,
        name: TYPE.name,
        category: 'task',
        icon: TYPE.icon,
        color: TYPE.color,
      },
    ]);
    await expect(reader.stagesByIds(['s1'])).resolves.toHaveLength(1);
    const typeCalls = types.findByIds.mock.calls.length;
    const stageCalls = workflows.stagesByIds.mock.calls.length;
    await reader.typeRefs([]);
    await reader.stagesByIds([]);
    expect(types.findByIds.mock.calls.length).toBe(typeCalls);
    expect(workflows.stagesByIds.mock.calls.length).toBe(stageCalls);
  });

  it('findLiveStage: архивная стадия — null', async () => {
    const { reader, workflows } = setup();
    workflows.findStageById.mockResolvedValueOnce({
      ...stage('s1'),
      archivedAt: new Date(),
    } as never);
    await expect(reader.findLiveStage('s1')).resolves.toBeNull();
  });

  it('stagesCatalog: одного типа и всех живых типов категории', async () => {
    const { reader } = setup();
    await expect(reader.stagesCatalog({ typeId: TYPE.id, category: 'task' })).resolves.toEqual([
      expect.objectContaining({ id: 's1', typeId: TYPE.id, typeName: TYPE.name }),
    ]);
    await expect(reader.stagesCatalog({ category: 'task' })).resolves.toEqual([
      expect.objectContaining({ id: 's1', typeId: TYPE.id }),
    ]);
  });

  it('stagesCatalog с typeId вычисляет bulkDirectFromStageIds и bulkFormOnlyFromStageIds через findTransitionsForBulk с кэшем (#1970)', async () => {
    const sNew = stage('00000000-0000-4000-8000-000000000001');
    const sWork = { ...stage('00000000-0000-4000-8000-000000000002'), systemState: 'active' };
    const sPaused = { ...stage('00000000-0000-4000-8000-000000000003'), systemState: 'paused' };
    const sPostponed = { ...stage('00000000-0000-4000-8000-000000000004'), systemState: 'paused' };
    const sCancelled = { ...stage('00000000-0000-4000-8000-000000000005'), systemState: 'closed' };
    const { reader, workflows } = setup();
    workflows.findStages.mockResolvedValue([sNew, sWork, sPaused, sPostponed, sCancelled]);
    const findTransitionsForBulk = vi.fn(async () => [
      // Прямой переход без формы: Ожидает → В работе.
      {
        id: 'tr-start',
        fromStageId: sNew.id,
        toStageId: sWork.id,
        form: { enabled: false, sections: [] },
        rules: { conditions: [], validators: [], steps: [] },
      },
      // Переход с обязательной формой: В работе → Приостановлена.
      {
        id: 'tr-pause',
        fromStageId: sWork.id,
        toStageId: sPaused.id,
        form: {
          enabled: true,
          sections: [{ kind: 'comment', label: 'Причина', required: true }],
        },
        rules: { conditions: [], validators: [], steps: [] },
      },
      // Прямой переход без формы: Приостановлена → Отложена.
      {
        id: 'tr-postpone',
        fromStageId: sPaused.id,
        toStageId: sPostponed.id,
        form: { enabled: false, sections: [] },
        rules: { conditions: [], validators: [], steps: [] },
      },
      // Глобальный переход с обязательной формой: Любая → Отменена.
      {
        id: 'tr-cancel',
        fromStageId: null,
        toStageId: sCancelled.id,
        form: {
          enabled: true,
          sections: [{ kind: 'comment', label: 'Причина отмены', required: true }],
        },
        rules: { conditions: [], validators: [], steps: [] },
      },
    ]);
    (workflows as Record<string, unknown>).findTransitionsForBulk = findTransitionsForBulk;

    const catalog = await reader.stagesCatalog({ typeId: TYPE.id, category: 'task' });
    const byId = new Map(catalog.map((item) => [item.id, item]));

    expect(byId.get(sWork.id)?.bulkDirectFromStageIds).toEqual([sNew.id]);
    expect(byId.get(sWork.id)?.bulkFormOnlyFromStageIds).toEqual([]);
    expect(byId.get(sPaused.id)?.bulkDirectFromStageIds).toEqual([]);
    expect(byId.get(sPaused.id)?.bulkFormOnlyFromStageIds).toEqual([sWork.id]);
    expect(byId.get(sPostponed.id)?.bulkDirectFromStageIds).toEqual([sPaused.id]);
    expect(byId.get(sCancelled.id)?.bulkDirectFromStageIds).toEqual([]);
    expect(byId.get(sCancelled.id)?.bulkFormOnlyFromStageIds).toEqual([
      sNew.id,
      sWork.id,
      sPaused.id,
      sPostponed.id,
    ]);
    expect(findTransitionsForBulk).toHaveBeenCalledTimes(1);

    // Повторный вызов обслуживается из StageCatalogCache без повторных запросов в БД.
    await reader.stagesCatalog({ typeId: TYPE.id, category: 'task' });
    expect(findTransitionsForBulk).toHaveBeenCalledTimes(1);
    expect(workflows.findStages).toHaveBeenCalledTimes(1);

    // После инвалидации кэша (публикация маршрута) переходы перечитываются заново.
    reader.invalidateStageFlagsCache();
    await reader.stagesCatalog({ typeId: TYPE.id, category: 'task' });
    expect(findTransitionsForBulk).toHaveBeenCalledTimes(2);
    expect(workflows.findStages).toHaveBeenCalledTimes(2);
  });

  it('taskVisibilityScope и isTypeVisibleFor учитывают restricted-тип и выбранные роли (#437)', async () => {
    const ROLE_HR = '11111111-1111-4111-8111-111111111111';
    const restrictedRow = {
      ...TYPE,
      id: '22222222-2222-4222-8222-222222222222',
      code: 'custom-overtime',
      config: {
        access: {
          view: [ROLE_HR],
          create: null,
          taskVisibility: 'restricted',
          taskVisibilityRoles: [ROLE_HR],
        },
      },
    };
    const { reader, types, membership } = setup(restrictedRow);
    types.list.mockResolvedValue([restrictedRow as never]);

    // Без роли Кадры — тип попадает в restrictedTypeIds и невидим для isTypeVisibleFor.
    await expect(reader.taskVisibilityScope('u-1')).resolves.toEqual({
      restrictedTypeIds: [restrictedRow.id],
      allowedRestrictedTypeIds: [],
    });
    await expect(reader.isTypeVisibleFor(restrictedRow.id, 'u-1')).resolves.toBe(false);

    // С ролью Кадры — попадает в allowedRestrictedTypeIds и видим.
    membership.effectiveRoles.mockResolvedValue([{ id: ROLE_HR, code: 'hr' }]);
    await expect(reader.taskVisibilityScope('u-2')).resolves.toEqual({
      restrictedTypeIds: [],
      allowedRestrictedTypeIds: [restrictedRow.id],
    });
    await expect(reader.isTypeVisibleFor(restrictedRow.id, 'u-2')).resolves.toBe(true);

    // Архивный тип — невидим.
    types.findById.mockResolvedValueOnce({ ...restrictedRow, archivedAt: new Date() });
    await expect(reader.isTypeVisibleFor(restrictedRow.id, 'u-2')).resolves.toBe(false);
  });

  it('archivedVisibleTaskTypeIds возвращает видимые архивные типы задач по config.access.view (W3-29)', async () => {
    const ROLE_OK = '11111111-1111-4111-8111-111111111111';
    const ROLE_OTHER = '22222222-2222-4222-8222-222222222222';
    const archivedRows = [
      { ...TYPE, id: 'arch-pub', archivedAt: new Date(), config: {}, creatable: false },
      {
        ...TYPE,
        id: 'arch-role-ok',
        archivedAt: new Date(),
        config: { access: { view: [ROLE_OK], create: null } },
        creatable: false,
      },
      {
        ...TYPE,
        id: 'arch-hidden',
        archivedAt: new Date(),
        config: { access: { view: [ROLE_OTHER], create: null } },
        creatable: false,
      },
    ];
    const { reader, types, membership } = setup();
    types.list.mockResolvedValue(archivedRows as never);
    membership.effectiveRoles.mockResolvedValue([{ id: ROLE_OK, code: 'engineer' }]);

    await expect(reader.archivedVisibleTaskTypeIds('u-1')).resolves.toEqual([
      'arch-pub',
      'arch-role-ok',
    ]);
    expect(types.list).toHaveBeenCalledWith('only', 'task');
  });
});
