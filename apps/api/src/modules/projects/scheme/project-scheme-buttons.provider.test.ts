import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  projectFolderTreeSchema,
  projectSchemeDocumentSchema,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import { ProjectSchemeButtonsProvider } from './project-scheme-buttons.provider.js';

const P1 = '11111111-1111-4111-8111-111111111111';
const SRC_F = '22222222-2222-4222-8222-222222222222';
const OK_F = '33333333-3333-4333-8333-333333333333';
const OTHER_F = '44444444-4444-4444-8444-444444444444';
const MGR = '55555555-5555-4555-8555-555555555555';
const U_OK = '66666666-6666-4666-8666-666666666666';
const U_OUT = '77777777-7777-4777-8777-777777777777';
const TR1 = '88888888-8888-4888-8888-888888888888';
const T_SRC = '99999999-9999-4999-8999-999999999999';
const T_CONF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TTYPE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeScheme(assignToPicked = true): ProjectSchemeDocument {
  return projectSchemeDocumentSchema.parse({
    areas: [
      { id: 'a-src', treeNodeId: 'tn-src', position: { x: 0, y: 0 } },
      { id: 'a-ok', treeNodeId: 'tn-ok', position: { x: 0, y: 0 } },
      { id: 'a-other', treeNodeId: 'tn-other', position: { x: 0, y: 0 } },
    ],
    cards: [
      {
        id: 'c-src',
        areaId: 'a-src',
        typeId: TTYPE,
        name: 'Источник',
        title: { kind: 'literal', value: 'Источник' },
        assignee: { kind: 'project_role', role: 'manager' },
        position: { x: 0, y: 0 },
      },
      {
        id: 'c-target',
        areaId: 'a-ok',
        typeId: TTYPE,
        name: 'Задание',
        title: { kind: 'literal', value: 'Задание' },
        deadline: { kind: 'workdays', days: 3 },
        assignee: { kind: 'project_role', role: 'manager' },
        quantity: {
          kind: 'per_pick',
          source: 'scheme_areas',
          areaIds: ['a-ok'],
          defaultAreaIds: ['a-ok'],
          assignToPicked,
          untilClosed: true,
          reusePreviousOnRepeat: false,
        },
        place: 'source_subtask',
        joinMode: 'each',
        position: { x: 0, y: 0 },
      },
    ],
    edges: [
      {
        id: 'e-btn',
        mode: 'by_button',
        source: { kind: 'card', cardId: 'c-src', trigger: 'button', transitionId: TR1 },
        target: { kind: 'card', cardId: 'c-target' },
      },
    ],
    milestones: [],
  });
}

describe('ProjectSchemeButtonsProvider (#38)', () => {
  function setup(opts?: { visibility?: 'open' | 'secret'; assignToPicked?: boolean }) {
    const project = {
      id: P1,
      name: 'Секрет',
      managerId: MGR,
      visibility: opts?.visibility ?? 'secret',
      archivedAt: null,
      customFields: {},
      folderTreeJson: projectFolderTreeSchema.parse([
        { id: 'tn-src', parentId: null, kindId: TTYPE, mode: 'always', name: 'ОВ', sortOrder: 0 },
        { id: 'tn-ok', parentId: null, kindId: TTYPE, mode: 'always', name: 'АР', sortOrder: 1 },
        {
          id: 'tn-other',
          parentId: null,
          kindId: TTYPE,
          mode: 'always',
          name: 'Чужая',
          sortOrder: 2,
        },
      ]),
      schemeJson: makeScheme(opts?.assignToPicked ?? true),
    };
    const nodes = [
      {
        id: SRC_F,
        parentId: null,
        treeNodeId: 'tn-src',
        kindId: TTYPE,
        name: 'ОВ1',
        customFields: {},
      },
      {
        id: OK_F,
        parentId: null,
        treeNodeId: 'tn-ok',
        kindId: TTYPE,
        name: 'АР1',
        customFields: {},
      },
      {
        id: OTHER_F,
        parentId: null,
        treeNodeId: 'tn-other',
        kindId: TTYPE,
        name: 'Чужая',
        customFields: {},
      },
    ];
    const tasks = [
      {
        id: T_SRC,
        typeId: TTYPE,
        nodeId: SRC_F,
        originCardId: 'c-src',
        stageId: 's1',
        stageName: 'В работе',
        stageSortOrder: 1,
        systemState: 'active',
        outcome: null,
        assigneeId: MGR,
        title: 'ОВ1',
        customFields: {},
      },
      {
        id: T_CONF,
        typeId: TTYPE,
        nodeId: OK_F,
        originCardId: null,
        stageId: 's1',
        stageName: 'В работе',
        stageSortOrder: 1,
        systemState: 'active',
        outcome: null,
        assigneeId: U_OUT,
        title: 'Секретная',
        customFields: {},
      },
    ];
    const engine = { createWorkForCardInTx: vi.fn(async () => 'created-1') };
    const provider = new ProjectSchemeButtonsProvider(
      { findById: vi.fn(async () => project) } as never,
      { listByProject: vi.fn(async () => nodes) } as never,
      {
        rowsOfProject: vi.fn(async () => [{ projectId: P1, userId: U_OK, source: 'member' }]),
      } as never,
      { resolveRoleUserId: vi.fn(async () => null) } as never,
      engine as never,
      {
        filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
        findRefs: vi.fn(async (ids: string[]) =>
          ids.map((id) => ({ id, displayName: `User ${id}` })),
        ),
      } as never,
      { projectSchemeTasks: vi.fn(async () => tasks) } as never,
      {
        refs: vi.fn(async () => [
          { id: T_SRC, name: 'ОВ1', deleted: false, projectId: P1, nodeId: SRC_F },
        ]),
        visibleForMany: vi.fn(async () => new Set<string>([T_SRC])),
      } as never,
    );
    return { provider, engine };
  }

  it('не раскрывает исполнителя невидимой конфиденциальной задачи в inputsForButton', async () => {
    const { provider } = setup({ visibility: 'open' });
    const inputs = await provider.inputsForButton(
      {} as never,
      { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
      { id: U_OK, permissions: [] },
    );
    expect(inputs).toHaveLength(1);
    const okPick = inputs[0]!.picks?.find((p) => p.value === OK_F);
    expect(okPick?.assignee?.id).not.toBe(U_OUT);
    expect(okPick?.defaultChecked).toBe(true);
  });

  it('отклоняет 422 при попытке передать папку вне разрешённых областей (`areaIds`)', async () => {
    const { provider } = setup();
    await expect(
      provider.executeForButton(
        {} as never,
        { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
        { id: MGR, permissions: [] },
        { 'scheme_edge:e-btn': { picks: [OTHER_F], assignees: { [OTHER_F]: U_OK } } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('отклоняет 422 при попытке назначить не-участника секретного проекта даже при assignToPicked=false', async () => {
    const { provider } = setup({ visibility: 'secret', assignToPicked: false });
    await expect(
      provider.executeForButton(
        {} as never,
        { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
        { id: MGR, permissions: [] },
        { 'scheme_edge:e-btn': { picks: [OK_F], assignees: { [OK_F]: U_OUT } } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('игнорирует overrideDeadline когда у карточки фиксированный срок workdays и передаёт dedupeMode=open_only', async () => {
    const { provider, engine } = setup();
    const ids = await provider.executeForButton(
      {} as never,
      { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
      { id: MGR, permissions: [] },
      {
        'scheme_edge:e-btn': {
          picks: [OK_F],
          assignees: { [OK_F]: U_OK },
          deadlines: { [OK_F]: '2027-01-01T00:00:00.000Z' },
        },
      },
    );
    expect(ids).toEqual(['created-1']);
    expect(engine.createWorkForCardInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        overrideAssigneeId: U_OK,
        overrideDeadline: undefined,
        dedupeMode: 'open_only',
      }),
    );
  });

  it('дедуплицирует повторные picks и учитывает ручной выбор assignees при assignToPicked=false', async () => {
    const { provider, engine } = setup({ visibility: 'secret', assignToPicked: false });
    const ids = await provider.executeForButton(
      {} as never,
      { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
      { id: MGR, permissions: [] },
      {
        'scheme_edge:e-btn': {
          picks: [OK_F, OK_F],
          assignees: { [OK_F]: U_OK },
        },
      },
    );
    expect(ids).toEqual(['created-1']);
    expect(engine.createWorkForCardInTx).toHaveBeenCalledTimes(1);
    expect(engine.createWorkForCardInTx).toHaveBeenCalledWith(
      expect.objectContaining({ overrideAssigneeId: U_OK }),
    );
  });

  it('не утекает исполнитель конфиденциальной задачи в executeForButton при пустом assignees', async () => {
    const { provider, engine } = setup({ visibility: 'open', assignToPicked: true });
    await provider.executeForButton(
      {} as never,
      { kind: 'task_transition', taskId: T_SRC, transitionId: TR1 },
      { id: U_OK, permissions: [] },
      { 'scheme_edge:e-btn': { picks: [OK_F] } },
    );
    // Исполнитель невидимой задачи U_OUT проигнорирован — назначен фолбэк роли карточки (MGR).
    expect(engine.createWorkForCardInTx).toHaveBeenCalledWith(
      expect.objectContaining({ overrideAssigneeId: MGR }),
    );
  });
});
