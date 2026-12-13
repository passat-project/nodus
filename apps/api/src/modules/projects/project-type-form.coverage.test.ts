import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  type CustomFieldDefinition,
  type FolderTreeNode,
  type ProjectSchemeDocument,
  type ProjectType,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { createProjectType, updateProjectType } from './project-type-form.js';

const TYPE_ID = '00000000-0000-4000-8000-000000000001';
const SRC_ID = '00000000-0000-4000-8000-000000000002';
const WF_ID = '00000000-0000-4000-8000-000000000003';
const ST_1 = '00000000-0000-4000-8000-000000000004';
const TR_1 = '00000000-0000-4000-8000-000000000005';
const KIND_1 = '00000000-0000-4000-8000-000000000006';
const FIELD_ID = '11111111-1111-4111-8111-111111111111';

/** Создаёт базовое определение кастомного поля для тестов формы типа проекта. */
function makeDef(id: string): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type: 'text',
    name: 'Поле',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
}

/** Создаёт минимальный узел дерева папок с обязательным presetFields. */
const treeNode = (kindId = KIND_1): FolderTreeNode => ({
  id: 'tn1',
  parentId: null,
  kindId,
  mode: 'always',
  name: 'Раздел',
  presetFields: {},
  sortOrder: 0,
});

/** Создаёт базовый набор моков для createProjectType и updateProjectType. */
function makeDeps(
  overrides: {
    current?: ProjectType | null;
    updated?: ProjectType | null;
    nameTaken?: boolean;
    activeKinds?: string[];
    nodeKindRows?: unknown[];
    wf?: unknown;
    withWfBridge?: boolean;
  } = {},
) {
  const baseRow: ProjectType = {
    id: TYPE_ID,
    name: 'Строительство',
    workflowId: WF_ID,
    icon: 'flag',
    color: 'blue',
    form: { fields: [{ fieldId: FIELD_ID, state: 'optional' }] },
    kindIds: [KIND_1],
    folderTree: null,
    roles: [],
    scheme: { areas: [], cards: [], edges: [], milestones: [] },
    defaultTabs: [],
    archivedAt: null,
  };
  const types = {
    lockForms: vi.fn(),
    nameTaken: vi.fn(async () => overrides.nameTaken ?? false),
    findById: vi.fn(async () => (overrides.current !== undefined ? overrides.current : baseRow)),
    create: vi.fn(async (_tx: unknown, data: Record<string, unknown>) => ({ ...baseRow, ...data })),
    update: vi.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) =>
      overrides.updated !== undefined ? overrides.updated : { ...baseRow, ...patch },
    ),
  };
  const registry = {
    lockRegistry: vi.fn(),
    definitions: vi.fn(async () => [makeDef(FIELD_ID)]),
    syncPlaceBindings: vi.fn(async () => undefined),
    copyPlaceBindings: vi.fn(async () => undefined),
    bindingsOfPlace: vi.fn(async () => []),
  };
  const nodeKinds = {
    activeByIds: vi.fn(async () => overrides.activeKinds ?? [KIND_1]),
    list: vi.fn(async () => overrides.nodeKindRows ?? [{ id: KIND_1, archivedAt: null }]),
  };
  const wfDoc = {
    stages: [{ id: ST_1, name: 'Старт', systemState: 'active', isInitial: true }],
    transitions: [
      {
        id: TR_1,
        fromStageId: ST_1,
        toStageId: ST_1,
        rules: { conditions: [], validators: [], steps: [] },
      },
    ],
    actions: [],
  };
  const workflowBridge =
    overrides.withWfBridge === false
      ? undefined
      : {
          createSimpleProjectWorkflow: vi.fn(async () => ({ workflowId: WF_ID })),
          copyProjectWorkflow: vi.fn(async () => ({
            workflowId: WF_ID,
            stageIdMap: new Map([[ST_1, 'st-mapped']]),
            transitionIdMap: new Map([[TR_1, 'tr-mapped']]),
            actionIdMap: new Map(),
          })),
          getProjectInstanceWorkflow: vi.fn(async () =>
            overrides.wf !== undefined ? overrides.wf : { id: WF_ID, document: wfDoc },
          ),
        };
  return {
    types,
    registry,
    nodeKinds,
    workflowBridge,
    eventBus: { emit: vi.fn(async () => undefined) },
    baseRow,
  };
}

describe('project-type-form — покрытие веток', () => {
  it('createProjectType проверяет занятое имя, unknown_field и копирование с actor + авто-вехой', async () => {
    const takenDeps = makeDeps({ nameTaken: true });
    await expect(
      createProjectType(takenDeps as never, {} as never, { name: 'Занято' }, 'u1'),
    ).rejects.toThrow(DomainException);

    const unknownFieldDeps = makeDeps();
    await expect(
      createProjectType(
        unknownFieldDeps as never,
        {} as never,
        {
          name: 'Новый',
          form: {
            fields: [{ fieldId: '00000000-0000-4000-8000-000000000999', state: 'optional' }],
          },
        },
        'u1',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_TYPE_FORM_INVALID,
      details: { reason: 'unknown_field' },
    });

    const copyDeps = makeDeps({
      current: {
        ...makeDeps().baseRow,
        id: SRC_ID,
        scheme: {
          areas: [],
          cards: [],
          edges: [],
          milestones: [{ transitionId: TR_1, autoApply: true }],
        },
      },
    });
    const created = await createProjectType(
      copyDeps as never,
      {} as never,
      {
        name: 'Копия с вехой',
        icon: 'star',
        color: 'green',
        base: { kind: 'copy', typeId: SRC_ID },
      },
      { id: 'u1', permissions: [Permission.WORKFLOW_MANAGE] },
    );
    expect(created.name).toBe('Копия с вехой');
    expect(copyDeps.registry.copyPlaceBindings).toHaveBeenCalled();
  });

  it('updateProjectType проверяет 404, занятое имя, kindIds, folderTree (ошибка и авто-kindIds) и form', async () => {
    await expect(
      updateProjectType(
        makeDeps({ current: null }) as never,
        {} as never,
        TYPE_ID,
        { name: 'X' },
        'u1',
      ),
    ).rejects.toThrow(DomainException);
    await expect(
      updateProjectType(
        makeDeps({ nameTaken: true }) as never,
        {} as never,
        TYPE_ID,
        { name: 'Занято' },
        'u1',
      ),
    ).rejects.toThrow(DomainException);
    await expect(
      updateProjectType(
        makeDeps({ activeKinds: [] }) as never,
        {} as never,
        TYPE_ID,
        { kindIds: [KIND_1] },
        'u1',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_NODE_INVALID });
    await expect(
      updateProjectType(
        makeDeps({ nodeKindRows: [] }) as never,
        {} as never,
        TYPE_ID,
        { folderTree: [treeNode()] },
        'u1',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_FOLDER_TREE_INVALID });

    const okDeps = makeDeps();
    const updated = await updateProjectType(
      okDeps as never,
      {} as never,
      TYPE_ID,
      { form: { fields: [] }, folderTree: [treeNode()] },
      'u1',
    );
    expect(updated.kindIds).toEqual([KIND_1]);
    expect(okDeps.registry.syncPlaceBindings).toHaveBeenCalledWith(
      { kind: 'project_type', id: TYPE_ID },
      [],
      [FIELD_ID],
      expect.anything(),
    );
    await expect(
      updateProjectType(
        makeDeps({ updated: null }) as never,
        {} as never,
        TYPE_ID,
        { name: 'Новое' },
        'u1',
      ),
    ).rejects.toThrow(DomainException);
  });

  it('updateProjectType с scheme проверяет наличие workflowBridge, маршрута, авто-вехи и валидирует схему', async () => {
    const emptyScheme: ProjectSchemeDocument = { areas: [], cards: [], edges: [], milestones: [] };
    await expect(
      updateProjectType(
        makeDeps({ withWfBridge: false }) as never,
        {} as never,
        TYPE_ID,
        { scheme: emptyScheme },
        'u1',
      ),
    ).rejects.toThrow(DomainException);
    await expect(
      updateProjectType(
        makeDeps({ wf: null }) as never,
        {} as never,
        TYPE_ID,
        { scheme: emptyScheme },
        'u1',
      ),
    ).rejects.toThrow(DomainException);
    await expect(
      updateProjectType(
        makeDeps() as never,
        {} as never,
        TYPE_ID,
        { scheme: emptyScheme },
        { id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] },
      ),
    ).resolves.toMatchObject({ id: TYPE_ID });
  });
});
