import { ErrorCode, type ProcessType } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ProjectStaffingProvider } from '../ports/project-staffing.provider.js';
import { TaskFormulaValuesProvider } from '../ports/task-formula-values.provider.js';
import { TaskProjectReaderProvider } from '../ports/task-project-reader.provider.js';
import { assertPatchedDatesNotInPast } from '../tasks/task-create.policy.js';
import { stagesCatalog } from '../tasks/task-stages-catalog.js';

const TYPE_RESTRICTED = '11111111-1111-4111-8111-111111111111';
const DATE_FIELD = '22222222-2222-4222-8222-222222222222';
const STAGE_HIDDEN = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const PROJECT_ID = '55555555-5555-4555-8555-555555555555';
const NODE_ID = '66666666-6666-4666-8666-666666666666';

const BASE_TYPE: ProcessType = {
  id: TYPE_RESTRICTED,
  code: 'overtime',
  name: 'Переработка',
  category: 'task',
  direction: null,
  workflowId: '77777777-7777-4777-8777-777777777777',
  description: '',
  icon: 'calendar-clock',
  color: 'warning',
  creatable: true,
  isSystem: false,
  sortOrder: 1,
  archivedAt: null,
  config: {
    card: { hiddenBlocks: [], roleLabels: {} },
    access: { view: null, create: null, taskVisibility: 'restricted', taskVisibilityRoles: [] },
    creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: true },
    defaultTabs: [],
  },
  creationForm: {
    fields: [
      { key: `cf.${DATE_FIELD}`, label: null, required: true, preset: null, minDate: 'today' },
    ],
    chips: [],
  },
  numbering: null,
  viewer: { canView: true, canCreate: true },
};

const resolvedViewer = {
  id: USER_ID,
  permissions: [],
  subordinateIds: [],
  visibleProjectIds: [PROJECT_ID],
  hiddenProjectIds: [],
  deciderTaskIds: [],
  pressTaskIds: [],
  restrictedTypeIds: [TYPE_RESTRICTED],
  typeRoleAllowedTypeIds: [],
};

describe('Закрытие замечаний code-reviewer и security-reviewer (#437, #438, #440)', () => {
  it('assertPatchedDatesNotInPast отклоняет сдвиг даты в прошлое через PATCH и пропускает сегодняшнюю', () => {
    const now = new Date('2026-12-02T10:00:00.000Z');
    expect(() =>
      assertPatchedDatesNotInPast(
        BASE_TYPE,
        { customFields: { [DATE_FIELD]: '2026-12-01' } },
        now,
        'Europe/Minsk',
      ),
    ).toThrow(expect.objectContaining({ code: ErrorCode.PROCESS_TYPE_DATE_IN_PAST }));

    expect(() =>
      assertPatchedDatesNotInPast(
        BASE_TYPE,
        { customFields: { [DATE_FIELD]: '2026-12-02' } },
        now,
        'Europe/Minsk',
      ),
    ).not.toThrow();
  });

  it('taskIdsInNodes и roleTasksOf учитывают единую видимость и маскируют заголовки невидимых задач', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 't-visible' }]),
      task: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            { id: 't-vis', number: 10, title: 'Открытая' },
            { id: 't-priv', number: 11, title: 'Секретная переработка' },
          ])
          .mockResolvedValueOnce([{ id: 't-vis' }]),
      },
    };
    const viewers = { resolve: vi.fn().mockResolvedValue(resolvedViewer) };
    const provider = new TaskProjectReaderProvider(prisma as never, {} as never, viewers as never);

    const ids = await provider.taskIdsInNodes(PROJECT_ID, [NODE_ID], {
      id: USER_ID,
      permissions: [],
    });
    expect(ids).toEqual(['t-visible']);
    expect(viewers.resolve).toHaveBeenCalledTimes(1);

    const roleTasks = await provider.roleTasksOf(PROJECT_ID, 'target-u', {
      id: USER_ID,
      permissions: [],
    });
    expect(roleTasks).toEqual([
      { id: 't-vis', number: 10, title: 'Открытая' },
      { id: 't-priv', number: 11, title: '#11' },
    ]);
  });

  it('ProjectStaffingProvider.staffingOf при viewer разрешает срез видимости', async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      task: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const viewers = { resolve: vi.fn().mockResolvedValue(resolvedViewer) };
    const staffing = new ProjectStaffingProvider(
      prisma as never,
      { idsForStage: vi.fn() } as never,
      { emit: vi.fn() } as never,
      viewers as never,
    );

    const result = await staffing.staffingOf(PROJECT_ID, {
      viewer: { id: USER_ID, permissions: [] },
    });
    expect(result).toEqual({ holders: [], deciderIds: [], observers: [] });
    expect(viewers.resolve).toHaveBeenCalledWith({ id: USER_ID, permissions: [] });
  });

  it('TaskFormulaValuesProvider исключает restricted-типы в nodeTasks и фоновом пересчёте subtasks', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prisma = {
      task: {
        findUnique: vi.fn().mockResolvedValue({ projectId: PROJECT_ID }),
        findMany,
      },
    };
    const catalog = {
      restrictedTaskTypeIds: vi.fn().mockResolvedValue([TYPE_RESTRICTED]),
      stagesByIds: vi.fn().mockResolvedValue([]),
    };
    const provider = new TaskFormulaValuesProvider(
      prisma as never,
      { resolve: vi.fn().mockResolvedValue(resolvedViewer) } as never,
      catalog as never,
    );

    await provider.nodeTasks(NODE_ID, PROJECT_ID);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ typeId: { notIn: [TYPE_RESTRICTED] } }),
      }),
    );

    await provider.subtasks('task-host');
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ typeId: { notIn: [TYPE_RESTRICTED] } }),
      }),
    );
  });

  it('stagesCatalog добирает стадии скрытых/архивных типов, если по ним есть видимые задачи', async () => {
    const catalog = {
      stagesCatalog: vi.fn().mockResolvedValue([]),
      stagesByIds: vi.fn().mockResolvedValue([
        {
          id: STAGE_HIDDEN,
          name: 'Архивный этап',
          sortOrder: 0,
          systemState: 'active',
          color: 'info',
          outcome: null,
        },
      ]),
    };
    const countsOf = vi.fn().mockResolvedValue({
      all: [{ stageId: STAGE_HIDDEN, _count: { _all: 2 } }],
      overdue: [],
    });

    const stages = await stagesCatalog(catalog as never, countsOf, undefined, USER_ID);
    expect(catalog.stagesByIds).toHaveBeenCalledWith([STAGE_HIDDEN]);
    expect(stages).toHaveLength(1);
    expect(stages[0]?.id).toBe(STAGE_HIDDEN);
    expect(stages[0]?.count).toBe(2);
  });
});
