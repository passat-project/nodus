import { vi } from 'vitest';
import { Permission, type AuthUser, type FolderActionDef, type NodeKind } from '@nodus/contracts';

import { FolderActionsService } from './folder-actions.service.js';

export const PROJECT_ID = '10000000-0000-4000-8000-000000000001';
export const NODE_ID = '20000000-0000-4000-8000-000000000002';
export const KIND_ID = '30000000-0000-4000-8000-000000000003';
export const ACTION_ID = '40000000-0000-4000-8000-000000000004';
export const FIELD_ID = '50000000-0000-4000-8000-000000000005';
export const EXTRA_FIELD_ID = '50000000-0000-4000-8000-000000000099';
export const MANAGER_ID = '60000000-0000-4000-8000-000000000001';
export const OTHER_ID = '60000000-0000-4000-8000-000000000002';
export const ADMIN_ID = '60000000-0000-4000-8000-000000000003';

/** Создаёт тестового пользователя с указанными правами. */
export const userOf = (id: string, displayName: string, permissions: Permission[] = []) =>
  ({ id, displayName, permissions }) as unknown as AuthUser;

export const managerUser = userOf(MANAGER_ID, 'Руководитель');
export const otherUser = userOf(OTHER_ID, 'Сотрудник');
export const adminUser = userOf(ADMIN_ID, 'Администратор', [Permission.PROJECT_MANAGE]);

/** Фабрика тестового вида папки с одним действием. */
export function makeKind(overrides: Partial<FolderActionDef> = {}): NodeKind {
  return {
    id: KIND_ID,
    name: 'Документ',
    icon: 'fileText',
    color: 'blue',
    archivedAt: null,
    form: { fields: [] },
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

/** Собирает моки зависимостей и экземпляр `FolderActionsService` для unit-тестов. */
export function setupFolderActionsTest(kind: NodeKind = makeKind()) {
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
    evaluateActionConditions: vi.fn(async () => true),
    evaluateActionValidators: vi.fn(async () => ({
      blockedBy: [] as { kind: string; title: string }[],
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
