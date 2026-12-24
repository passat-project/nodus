import { describe, expect, it, vi } from 'vitest';
import { NO_PORTFOLIO_FILTER, SYSTEM_FIELD_IDS } from '@nodus/contracts';
import type { ProjectWorkflowStage } from '../workflows/ports/project-workflow-bridge.port.js';

import { encodeCursor } from '../../core/pagination/cursor.util.js';
import { ProjectDtoMapper } from './project-dto.mapper.js';
import { ProjectsQueryService } from './projects-query.service.js';
import { buildProjectVisibleWhere } from './projects-where.helper.js';
import { CREATOR, ID, STAGE, TYPE, WORKFLOW, row, user } from './projects-service.test-kit.js';

/** Тесты выборки, фильтрации, сортировки по стадии и гидратации DTO проектов (#856). */

const STAGE_TWO = '51000000-0000-4000-8100-000000000002';
const CLIENT_ID = '00000000-0000-4000-8000-0000000000c1';

describe('buildProjectVisibleWhere (#856)', () => {
  it('собирает условия по ролям, stageId/stageIds, архиву, заказчику и поиску', () => {
    const withSingle = buildProjectVisibleWhere({
      participantOf: CREATOR,
      roleSource: ['manager'],
      myProjectIds: [ID],
      seeAll: false,
      stageId: STAGE,
      archived: 'only',
      portfolioId: NO_PORTFOLIO_FILTER,
      clientId: CLIENT_ID,
      search: '100% Тендер_1',
    });
    expect(withSingle.AND).toEqual(
      expect.arrayContaining([
        { participants: { some: { userId: CREATOR, source: { in: ['manager'] } } } },
        { stageId: STAGE },
        { archivedAt: { not: null } },
        { portfolioId: null },
        { customFields: { path: [SYSTEM_FIELD_IDS.projectClient], equals: CLIENT_ID } },
      ]),
    );

    const withMulti = buildProjectVisibleWhere({
      participantOf: null,
      roleSource: null,
      myProjectIds: [],
      seeAll: true,
      stageIds: [STAGE, STAGE_TWO],
      archived: 'exclude',
    });
    expect(withMulti.AND).toEqual(
      expect.arrayContaining([{ stageId: { in: [STAGE, STAGE_TWO] } }, { archivedAt: null }]),
    );
  });
});

describe('ProjectsQueryService.list и history (#856)', () => {
  it('сортирует по стадиям через workflowBridge и выдаёт keyset и offset курсоры', async () => {
    const r1 = row({ id: ID, updatedAt: new Date('2026-10-02T10:00:00.000Z') });
    const r2 = row({
      id: '00000000-0000-4000-8000-000000000002',
      updatedAt: new Date('2026-10-01T10:00:00.000Z'),
    });
    const repo = {
      participantProjectIds: vi.fn(async () => [ID]),
      findPage: vi.fn(async () => [r1, r2]),
      findById: vi.fn(async () => r1),
    };
    const participantsRepo = {
      rowsOfProjects: vi.fn(async () => []),
      hasRow: vi.fn(async () => true),
    };
    const historyRepo = {
      findPage: vi.fn(async () => [
        {
          seq: 10n,
          type: 'project.stage_changed',
          actorId: CREATOR,
          createdAt: new Date('2026-10-02T11:00:00.000Z'),
          payload: {
            fromStageName: 'Подготовка',
            toStageName: 'Проектирование',
            transitionName: 'В работу',
            overrideReason: 'Согласовано ГИПом',
            overriddenGates: ['g1', 42],
            via: {
              kind: 'rule',
              ruleId: ID,
              ruleName: 'Автопереход',
              sourceKind: 'project',
              sourceId: ID,
              cascade: false,
              chain: 1,
            },
          },
        },
        {
          seq: 9n,
          type: 'project.action_pressed',
          actorId: CREATOR,
          createdAt: new Date('2026-10-02T10:30:00.000Z'),
          payload: {
            actionName: 'Обновить',
            overriddenGates: [],
          },
        },
      ]),
      findLastVisibilityChange: vi.fn(async () => null),
      wasRemovedAtReveal: vi.fn(async () => false),
      findLastVisibilityChangeSeq: vi.fn(async () => null),
    };
    const mapper = { toListItems: vi.fn(async () => [{ id: ID }]) };
    const profiles = {
      findRefs: vi.fn(async () => [{ id: CREATOR, displayName: 'ГИП', avatarUrl: null }]),
    };
    const typesRepo = {
      list: vi.fn(async () => [{ id: TYPE, name: 'Договор', workflowId: WORKFLOW }]),
    };
    const workflowBridge = {
      stagesCatalog: vi.fn(async () => [
        { id: STAGE, name: 'Подготовка', color: 'neutral', sortOrder: 0, systemState: 'backlog' },
        {
          id: STAGE_TWO,
          name: 'Проектирование',
          color: 'info',
          sortOrder: 1,
          systemState: 'active',
        },
      ]),
    };

    const service = new ProjectsQueryService(
      repo as never,
      participantsRepo as never,
      historyRepo as never,
      mapper as never,
      profiles as never,
      typesRepo as never,
      workflowBridge as never,
    );

    const byStage = await service.list(user(CREATOR), {
      scope: 'all',
      archived: 'exclude',
      sortBy: 'stage',
      limit: 1,
      cursor: encodeCursor({ offset: 1 }),
    });
    expect(workflowBridge.stagesCatalog).toHaveBeenCalledTimes(1);
    expect(repo.findPage).toHaveBeenCalledWith(
      expect.objectContaining({ orderedStageIds: [STAGE, STAGE_TWO], sortDir: 'asc' }),
      { kind: 'offset', offset: 1 },
      1,
    );
    expect(byStage.nextCursor).toBeTruthy();

    const byActivity = await service.list(user(CREATOR), {
      scope: 'all',
      archived: 'exclude',
      sortBy: 'activity',
      limit: 1,
      cursor: encodeCursor({ at: '2026-10-03T10:00:00.000Z', id: ID }),
    });
    expect(byActivity.nextCursor).toBeTruthy();

    const hist = await service.history(user(CREATOR), ID, null, 10);
    expect(hist.items[0]).toMatchObject({
      kind: 'stage_changed',
      overriddenGates: ['g1'],
      automatic: true,
      via: { kind: 'rule', ruleName: 'Автопереход' },
    });
    expect(hist.items[1]).toMatchObject({ kind: 'action_pressed', actionName: 'Обновить' });
    expect(hist.items[1]?.overriddenGates).toBeUndefined();
  });
});

describe('ProjectDtoMapper с workflowBridge (#856)', () => {
  it('гидратирует стадию маршрута в списке и карточке проекта', async () => {
    const stage: ProjectWorkflowStage = {
      id: STAGE,
      workflowId: WORKFLOW,
      name: 'Проектирование',
      color: 'info',
      sortOrder: 2,
      systemState: 'active',
      isInitial: false,
      outcome: null,
    };
    const workflowBridge = {
      stagesByIds: vi.fn(async () => new Map([[STAGE, stage]])),
      findStage: vi.fn(async () => stage),
    };
    const mapper = new ProjectDtoMapper(
      {
        findRefs: vi.fn(async () => [{ id: CREATOR, displayName: 'ГИП', avatarUrl: null }]),
      } as never,
      { refs: vi.fn(async () => []) } as never,
      {
        refsMany: vi.fn(async () => []),
        refs: vi.fn(async () => []),
      } as never,
      { countByProject: vi.fn(async () => 0) } as never,
      { hasNodeTasks: vi.fn(async () => false) } as never,
      { stateFor: vi.fn(async () => new Map()) } as never,
      undefined,
      undefined,
      workflowBridge as never,
    );
    const input = { row: row(), participants: [], viewer: user(CREATOR) };

    const [item] = await mapper.toListItems([input]);
    expect(item?.stage).toEqual({
      id: STAGE,
      name: 'Проектирование',
      color: 'info',
      order: 2,
      systemState: 'active',
      outcome: null,
    });

    const detail = await mapper.toDetail(input);
    expect(detail.stage.name).toBe('Проектирование');
    expect(workflowBridge.findStage).toHaveBeenCalledWith(STAGE);
  });
});
