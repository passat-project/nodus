import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, PROJECT_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectRow } from '../projects.repository.js';
import { ProjectWorkflowAdapter } from './project-workflow.adapter.js';

const PROJECT_ID = '10000000-0000-4000-8000-000000000001';
const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const WORKFLOW_ID = '51000000-0000-4000-8000-000000000001';
const STAGE_1 = '51000000-0000-4000-8100-000000000001';
const STAGE_FINAL = '51000000-0000-4000-8100-000000000005';
const MANAGER_ID = '20000000-0000-4000-8000-000000000001';
const ASSISTANT_ID = '20000000-0000-4000-8000-000000000002';
const STRANGER_ID = '20000000-0000-4000-8000-000000000099';
const FIELD_ID = '30000000-0000-4000-8000-000000000001';

/** Фабрика минимальной строки проекта для unit-тестов адаптера (#856). */
function projectRow(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: PROJECT_ID,
    name: 'ЖК Северный',
    description: 'Исходное описание',
    color: 'blue',
    visibility: 'open',
    status: 'active',
    workflowId: WORKFLOW_ID,
    stageId: STAGE_1,
    systemState: 'active',
    stateChangedAt: new Date('2026-11-01T10:00:00.000Z'),
    typeId: TYPE_ID,
    type: { id: TYPE_ID, name: 'Договор', workflowId: WORKFLOW_ID },
    portfolioId: null,
    portfolio: null,
    managerId: MANAGER_ID,
    creatorId: MANAGER_ID,
    startsAt: null,
    endsAt: null,
    completedAt: null,
    archivedAt: null,
    customFields: {},
    createdAt: new Date('2026-11-01T09:00:00.000Z'),
    updatedAt: new Date('2026-11-01T10:00:00.000Z'),
    ...overrides,
  } as ProjectRow;
}

/** Собирает `ProjectWorkflowAdapter` с управляемыми моками зависимостей. */
function makeAdapter(row: ProjectRow | null = projectRow()) {
  const state = { row };
  const projects = {
    lockForUpdate: vi.fn(async () => undefined),
    findById: vi.fn(async () => state.row),
    update: vi.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) => {
      state.row = { ...state.row!, ...patch } as ProjectRow;
      return state.row;
    }),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => [
      { userId: MANAGER_ID, source: 'manager' },
      { userId: ASSISTANT_ID, source: 'assistant' },
    ]),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const events = { emit: vi.fn(async () => undefined) };
  const customFields = {
    definitions: vi.fn(async () => [{ id: FIELD_ID }]),
    prepareUpdate: vi.fn(async ({ patch }: { patch: Record<string, unknown> }) => ({
      next: patch,
      changes: Object.entries(patch).map(([fieldId, to]) => ({ fieldId, from: null, to })),
    })),
  };
  const formulaCells = {
    lockedFieldIds: vi.fn(async () => new Set<string>()),
  };
  const formulaRecalc = {
    recalcProjectAfterValuesChange: vi.fn(async () => undefined),
  };
  const profiles = {
    findByIds: vi.fn(async () => new Map()),
  };
  const adapter = new ProjectWorkflowAdapter(
    projects as never,
    participants as never,
    txRunner as never,
    events as never,
    customFields as never,
    formulaCells as never,
    formulaRecalc as never,
    profiles as never,
  );
  return { adapter, projects, participants, events, customFields, formulaCells, formulaRecalc };
}

describe('ProjectWorkflowAdapter (#856, G1)', () => {
  it('секретный проект не-участнику без PROJECT_VIEW_SECRET отдаёт 404 без оракула', async () => {
    const { adapter } = makeAdapter(projectRow({ visibility: 'secret' }));
    await expect(
      adapter.subject({} as never, PROJECT_ID, {
        id: STRANGER_ID,
        permissions: [Permission.PROJECT_MANAGE],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('canOverrideGates открыт руководству и PROJECT_MANAGE, но НЕ TASK_OVERRIDE_GATE (G1)', async () => {
    const { adapter } = makeAdapter();
    const asAssistant = await adapter.subject({} as never, PROJECT_ID, {
      id: ASSISTANT_ID,
      permissions: [],
    });
    expect(asAssistant.canOverrideGates).toBe(true);
    expect(asAssistant.bypassConditions).toBe(false);

    const asOverridePerm = await adapter.subject({} as never, PROJECT_ID, {
      id: STRANGER_ID,
      permissions: [Permission.TASK_OVERRIDE_GATE],
    });
    expect(asOverridePerm.canOverrideGates).toBe(false);
    expect(asOverridePerm.bypassConditions).toBe(false);

    const asAdmin = await adapter.subject({} as never, PROJECT_ID, {
      id: STRANGER_ID,
      permissions: [Permission.PROJECT_MANAGE],
    });
    expect(asAdmin.canOverrideGates).toBe(true);
    expect(asAdmin.bypassConditions).toBe(true);
  });

  it('applyForm применяет description, endDate и customFields, блокирует архив и формульные ячейки', async () => {
    const { adapter, projects, events, formulaCells } = makeAdapter();
    const applied = await adapter.applyForm(
      {} as never,
      PROJECT_ID,
      { id: MANAGER_ID, permissions: [] },
      {
        fields: {
          description: 'Новое описание',
          endDate: '2026-12-31',
          customFields: { [FIELD_ID]: '2026-07' },
        },
      },
    );
    expect(projects.update).toHaveBeenCalledTimes(1);
    expect(applied.fields.description).toEqual({
      from: 'Исходное описание',
      to: 'Новое описание',
    });
    expect(applied.fields.endDate).toEqual({ from: null, to: '2026-12-31' });
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_EVENTS.UPDATED,
      expect.objectContaining({
        projectId: PROJECT_ID,
        fields: ['description', 'endDate', `cf.${FIELD_ID}`],
      }),
      expect.anything(),
    );

    formulaCells.lockedFieldIds.mockResolvedValueOnce(new Set([FIELD_ID]));
    await expect(
      adapter.applyForm(
        {} as never,
        PROJECT_ID,
        { id: MANAGER_ID, permissions: [] },
        { fields: { customFields: { [FIELD_ID]: 'X' } } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORMULA_CELL_LOCKED });

    const archived = makeAdapter(projectRow({ archivedAt: new Date() }));
    await expect(
      archived.adapter.applyForm(
        {} as never,
        PROJECT_ID,
        { id: MANAGER_ID, permissions: [] },
        { fields: { description: 'X' } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_ARCHIVED });
  });

  it('applyStage синхронно обновляет status/completedAt, запрещает архив кроме workflow_migration', async () => {
    const { adapter, projects, events } = makeAdapter();
    await adapter.applyStage(
      {} as never,
      PROJECT_ID,
      { id: STAGE_FINAL, name: 'Завершён', systemState: 'closed', outcome: 'success' },
      MANAGER_ID,
      { cause: 'transition', transitionId: 'tr-1', transitionName: 'Завершить' },
    );
    expect(projects.update).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_ID,
      expect.objectContaining({
        stageId: STAGE_FINAL,
        systemState: 'closed',
        status: 'completed',
      }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_EVENTS.STAGE_CHANGED,
      expect.objectContaining({ projectId: PROJECT_ID, toStageId: STAGE_FINAL }),
      expect.anything(),
    );

    const archived = makeAdapter(
      projectRow({ status: 'archived', archivedAt: new Date('2026-11-10T00:00:00Z') }),
    );
    await expect(
      archived.adapter.applyStage(
        {} as never,
        PROJECT_ID,
        { id: STAGE_FINAL, name: 'Завершён', systemState: 'closed', outcome: 'success' },
        MANAGER_ID,
        { cause: 'transition', transitionId: null },
      ),
    ).rejects.toBeInstanceOf(DomainException);

    // Миграция удаляемой стадии при публикации переносит и архивные проекты, сохраняя status='archived'.
    await archived.adapter.applyStage(
      {} as never,
      PROJECT_ID,
      { id: STAGE_FINAL, name: 'Завершён', systemState: 'closed', outcome: 'success' },
      null,
      { cause: 'workflow_migration', transitionId: null },
    );
    expect(archived.projects.update).toHaveBeenCalledWith(
      expect.anything(),
      PROJECT_ID,
      expect.objectContaining({ status: 'archived', stageId: STAGE_FINAL }),
    );
  });

  it('subject: секретный проект пропускает только явный awaitingProbe и отбирает строго созревшие ручные вехи (#1416)', async () => {
    const secret = makeAdapter(
      projectRow({
        visibility: 'secret',
        schemeJson: {
          areas: [],
          cards: [
            {
              id: 'c1',
              taskTypeId: '22222222-2222-4222-8222-222222222222',
              folderKindIds: [],
              enabled: true,
              x: 0,
              y: 0,
            },
          ],
          edges: [
            {
              id: 'e1',
              mode: 'auto',
              source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
              target: { kind: 'project_transition', transitionId: 'tr-manual' },
              enabled: true,
            },
            {
              id: 'e2',
              mode: 'auto',
              source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
              target: { kind: 'project_transition', transitionId: 'tr-auto' },
              enabled: true,
            },
          ],
          milestones: [{ transitionId: 'tr-auto', autoApply: true }],
        },
      }),
    );
    const nilActor = { id: '00000000-0000-0000-0000-000000000000', permissions: [] };
    // Без флага awaitingProbe даже nil-UUID получает 404 на секретном проекте (защита от обхода).
    await expect(secret.adapter.subject({} as never, PROJECT_ID, nilActor)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    // С явным флагом awaitingProbe и пустыми правами — допускается для расчёта держателей;
    // без сервиса вех (или пока веха не готова) белый список пуст.
    const probed = await secret.adapter.subject({} as never, PROJECT_ID, nilActor, {
      awaitingProbe: true,
    });
    expect(probed.includeAwaitingTransitionIds).toEqual(new Set());
    expect(secret.adapter.defaultActionRoles).toEqual(['manager', 'assistant']);

    // Когда ручная веха схемы созрела (evalRes.ready === true), её transitionId попадает в белый список.
    const readyMilestones = {
      evaluateMilestone: vi.fn(async (_tx: unknown, _p: unknown, trId: string) => ({
        ready: trId === 'tr-manual',
      })),
    };
    const { resolveReadyManualMilestoneIds } =
      await import('./project-workflow-adapter.helpers.js');
    const ready = await resolveReadyManualMilestoneIds(
      {} as never,
      projectRow({
        schemeJson: {
          areas: [],
          cards: [],
          edges: [
            {
              id: 'e1',
              mode: 'auto',
              source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
              target: { kind: 'project_transition', transitionId: 'tr-manual' },
              enabled: true,
            },
            {
              id: 'e2',
              mode: 'auto',
              source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
              target: { kind: 'project_transition', transitionId: 'tr-auto' },
              enabled: true,
            },
          ],
          milestones: [{ transitionId: 'tr-auto', autoApply: true }],
        },
      }),
      readyMilestones,
    );
    expect(ready).toEqual(new Set(['tr-manual']));
    expect(readyMilestones.evaluateMilestone).toHaveBeenCalledTimes(1);
  });
});
