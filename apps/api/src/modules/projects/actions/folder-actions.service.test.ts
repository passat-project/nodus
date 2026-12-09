import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  PROJECT_EVENTS,
  Permission,
  type AuthUser,
  type FolderActionDef,
  type NodeKind,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { FolderActionsService } from './folder-actions.service.js';

const PROJECT_ID = '10000000-0000-4000-8000-000000000001';
const NODE_ID = '20000000-0000-4000-8000-000000000002';
const KIND_ID = '30000000-0000-4000-8000-000000000003';
const ACTION_ID = '40000000-0000-4000-8000-000000000004';
const FIELD_ID = '50000000-0000-4000-8000-000000000005';
const EXTRA_FIELD_ID = '50000000-0000-4000-8000-000000000099';
const MANAGER_ID = '60000000-0000-4000-8000-000000000001';
const OTHER_ID = '60000000-0000-4000-8000-000000000002';
const ADMIN_ID = '60000000-0000-4000-8000-000000000003';

const userOf = (id: string, displayName: string, permissions: Permission[] = []) =>
  ({ id, displayName, permissions }) as unknown as AuthUser;
const managerUser = userOf(MANAGER_ID, 'Руководитель');
const otherUser = userOf(OTHER_ID, 'Сотрудник');
const adminUser = userOf(ADMIN_ID, 'Администратор', [Permission.PROJECT_MANAGE]);

function makeKind(overrides: Partial<FolderActionDef> = {}): NodeKind {
  return {
    id: KIND_ID,
    name: 'Документ',
    icon: 'fileText',
    color: 'blue',
    archivedAt: null,
    form: { fields: [] },
    capabilities: [],
    indicators: [],
    actions: [
      {
        id: ACTION_ID,
        name: 'Запустить проверку',
        display: 'primary',
        sortOrder: 0,
        rules: {
          deciders: [{ kind: 'project_role', role: 'manager' }],
          conditions: [],
          validators: [],
          steps: [],
        },
        form: {
          enabled: true,
          fields: [{ field: `cf.${FIELD_ID}`, required: true }],
          comment: 'required',
        },
        ...overrides,
      },
    ],
  };
}

function setup(kind: NodeKind = makeKind()) {
  const node = {
    id: NODE_ID,
    projectId: PROJECT_ID,
    parentId: null,
    kindId: KIND_ID,
    name: 'Том 1',
    customFields: {},
    indicatorValues: {},
    order: 'a0',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
  };
  const eventBus = { emit: vi.fn(async () => void 0) };
  const projects = { assertVisible: vi.fn(async () => void 0) };
  const projectsRepo = {
    findById: vi.fn(async () => ({
      id: PROJECT_ID,
      managerId: MANAGER_ID,
      visibility: 'open',
      status: 'active',
    })),
  };
  const participants = {
    rowsOfProject: vi.fn(async () => [{ userId: MANAGER_ID, source: 'manager' }]),
  };
  const nodes = { findInProject: vi.fn(async () => node) };
  const kinds = { findById: vi.fn(async () => kind) };
  const writer = {
    lockNode: vi.fn(async () => void 0),
    writeNode: vi.fn(async () => true),
    writeNodeUserPatch: vi.fn(async () => true),
  };
  const indicatorRecalc = { recalcNode: vi.fn(async () => true) };
  const indicatorHydrator = { hydrateMany: vi.fn(async () => new Map()) };
  const workflowBridge = {
    predicatePasses: vi.fn(() => true),
    evaluateActionRules: vi.fn(async () => ({
      visible: true,
      blockedBy: [],
      canOverride: false,
      overrideForbidden: false,
    })),
    stepInputsForNode: vi.fn(async () => []),
    runNodeActionSteps: vi.fn(async () => ({
      createdTaskIds: ['70000000-0000-4000-8000-000000000001'],
    })),
  };
  const roles = { effectiveRoleIds: vi.fn(async () => []) };
  const runTx = (fn: (tx: unknown) => unknown) => fn({});
  const service = new FolderActionsService(
    { run: runTx, runRetryable: runTx } as never,
    eventBus as never,
    projects as never,
    projectsRepo as never,
    participants as never,
    nodes as never,
    kinds as never,
    writer as never,
    indicatorRecalc as never,
    indicatorHydrator as never,
    workflowBridge as never,
    roles as never,
  );
  return { service, eventBus, projects, projectsRepo, writer, indicatorRecalc, workflowBridge };
}

describe('FolderActionsService (#865, security & execution)', () => {
  it('неуполномоченный сотрудник не видит действие и получает 403 при прямом вызове', async () => {
    const { service, workflowBridge } = setup();
    const list = await service.available(otherUser, PROJECT_ID, NODE_ID);
    expect(list.actions).toEqual([]);

    await expect(
      service.execute(otherUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED });
    expect(workflowBridge.runNodeActionSteps).not.toHaveBeenCalled();
  });

  it('чужой пользователь без доступа к проекту получает 404 (без оракула)', async () => {
    const { service, projects } = setup();
    projects.assertVisible.mockRejectedValueOnce(DomainException.notFound('Project not found'));
    await expect(service.available(otherUser, PROJECT_ID, NODE_ID)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('обязательные поля и комментарий окна проверяются сервером (422), а чужие поля игнорируются', async () => {
    const { service, writer, eventBus, indicatorRecalc } = setup();

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID });

    const res = await service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
      form: {
        comment: 'В проверку',
        fields: { customFields: { [FIELD_ID]: 'v1', [EXTRA_FIELD_ID]: 'hack' } },
      },
    });
    expect(res.adminBypass).toBe(false);
    expect(res.createdTaskIds).toEqual(['70000000-0000-4000-8000-000000000001']);
    // Записано ТОЛЬКО разрешённое окном поле через writeNodeUserPatch (без trusted:true); EXTRA_FIELD_ID отброшен.
    expect(writer.writeNodeUserPatch).toHaveBeenCalledTimes(1);
    expect(writer.writeNodeUserPatch).toHaveBeenCalledWith({}, managerUser, PROJECT_ID, NODE_ID, {
      [FIELD_ID]: 'v1',
    });
    expect(indicatorRecalc.recalcNode).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({
        projectId: PROJECT_ID,
        nodeId: NODE_ID,
        actionId: ACTION_ID,
        comment: 'В проверку',
      }),
      expect.objectContaining({
        actorId: MANAGER_ID,
        aggregateType: 'project',
        aggregateId: PROJECT_ID,
      }),
    );
  });

  it('администратор с project.manage может нажать действие с пометкой adminBypass в истории', async () => {
    const { service, eventBus } = setup(
      makeKind({ form: { enabled: false, fields: [], comment: 'hidden' } }),
    );
    const res = await service.execute(adminUser, PROJECT_ID, NODE_ID, ACTION_ID, {});
    expect(res.adminBypass).toBe(true);
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({ adminBypass: true }),
      expect.anything(),
    );
  });

  it('блокировка валидатором даёт 409; запрет обхода — 403', async () => {
    const { service, workflowBridge } = setup(
      makeKind({ form: { enabled: false, fields: [], comment: 'hidden' } }),
    );
    workflowBridge.evaluateActionRules.mockResolvedValueOnce({
      visible: true,
      blockedBy: [{ kind: 'formula', title: 'Не готово' } as never],
      canOverride: false,
      overrideForbidden: false,
    });
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED });

    workflowBridge.evaluateActionRules.mockResolvedValueOnce({
      visible: true,
      blockedBy: [{ kind: 'formula', title: 'Запрет' } as never],
      canOverride: false,
      overrideForbidden: true,
    });
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        override: true,
        reason: 'Срочно',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_GATE_OVERRIDE_FORBIDDEN });
  });

  it('архивный проект: available пуст, execute отклоняется (422); overrideReason пишется отдельно', async () => {
    const { service, projectsRepo, workflowBridge, eventBus } = setup(
      makeKind({ form: { enabled: true, fields: [], comment: 'optional' } }),
    );
    const archived = {
      id: PROJECT_ID,
      managerId: MANAGER_ID,
      visibility: 'open',
      status: 'archived',
    };
    projectsRepo.findById.mockResolvedValueOnce(archived);
    expect(await service.available(managerUser, PROJECT_ID, NODE_ID)).toEqual({ actions: [] });

    projectsRepo.findById.mockResolvedValueOnce(archived);
    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    workflowBridge.evaluateActionRules.mockResolvedValueOnce({
      visible: true,
      blockedBy: [{ kind: 'formula', title: 'Не проверено' } as never],
      canOverride: true,
      overrideForbidden: false,
    });
    await service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
      override: true,
      reason: 'Согласовано ГИП',
      form: { comment: 'Комментарий окна' },
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      PROJECT_EVENTS.NODE_ACTION_EXECUTED,
      expect.objectContaining({
        comment: 'Комментарий окна',
        overrideReason: 'Согласовано ГИП',
        overriddenGates: ['Не проверено'],
      }),
      expect.anything(),
    );
  });

  it('form.steps: неизвестный или не-интерактивный шаг отклоняется 422, интерактивный проходит (#1109)', async () => {
    const notifyStep = {
      kind: 'notify' as const,
      id: 'notify-1',
      condition: null,
      recipients: [{ kind: 'project_role' as const, role: 'manager' as const }],
      text: { kind: 'text' as const, text: 'Готово' },
    };
    const createStep = {
      kind: 'create_tasks' as const,
      id: 'create-1',
      condition: null,
      templateId: '',
      place: { kind: 'same_folder' as const },
      mode: { kind: 'single' as const },
      untilClosed: true,
      form: false,
    };
    const { service, workflowBridge } = setup(
      makeKind({
        form: { enabled: false, fields: [], comment: 'hidden' },
        rules: {
          deciders: [{ kind: 'project_role', role: 'manager' }],
          conditions: [],
          validators: [],
          steps: [notifyStep, createStep],
        },
      }),
    );

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        form: { steps: { 'notify-1': {}, ghost: {} } },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      httpStatus: 422,
      details: { actionId: ACTION_ID, missing: [], unexpected: ['steps.notify-1', 'steps.ghost'] },
    });
    expect(workflowBridge.runNodeActionSteps).not.toHaveBeenCalled();

    await expect(
      service.execute(managerUser, PROJECT_ID, NODE_ID, ACTION_ID, {
        form: { steps: { 'create-1': {} } },
      }),
    ).resolves.toMatchObject({ adminBypass: false });
    expect(workflowBridge.runNodeActionSteps).toHaveBeenCalledTimes(1);
  });
});
