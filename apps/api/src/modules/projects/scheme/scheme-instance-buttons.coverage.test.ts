import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, ProjectSchemeCard, ProjectSchemeEdge } from '@nodus/contracts';

import {
  buildDescriptorForSchemeCard,
  buildSchemeEdgeStepDescriptor,
  collectOpenIssuedByValue,
  secretAllowedUserIds,
  type SchemeCardDescriptorDeps,
} from './project-scheme-buttons-desc.helpers.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const U_MGR = '00000000-0000-4000-8000-000000000010';
const U_OTHER = '00000000-0000-4000-8000-000000000011';
const TTYPE = '00000000-0000-4000-8000-000000000030';

/** Создаёт пользователя для тестов дескрипторов кнопок. */
const makeUser = (id: string): AuthUser => ({
  id,
  email: `${id}@nodus.by`,
  displayName: id,
  permissions: [],
});

/** Создаёт базовую карточку схемы для тестов дескрипторов. */
function makeCard(id: string, overrides: Partial<ProjectSchemeCard> = {}): ProjectSchemeCard {
  return {
    id,
    areaId: null,
    typeId: TTYPE,
    name: `Карточка ${id}`,
    title: { kind: 'literal', value: id },
    description: null,
    fields: [],
    deadline: { kind: 'none' },
    assignee: { kind: 'project_role', role: 'manager' },
    createdBy: 'scheme',
    quantity: { kind: 'single' },
    place: 'area_folder',
    joinMode: 'all',
    condition: null,
    enabled: true,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
    ...overrides,
  };
}

/** Создаёт `per_pick`-настройку количества для карточки. */
const perPickQty = (
  source: 'employees' | 'scheme_areas' | 'departments' | 'field',
  extra: Record<string, unknown> = {},
) =>
  ({
    kind: 'per_pick',
    source,
    assignToPicked: false,
    untilClosed: false,
    reusePreviousOnRepeat: false,
    ...extra,
  }) as ProjectSchemeCard['quantity'];

describe('project-scheme-buttons-desc.helpers — покрытие веток', () => {
  it('buildSchemeEdgeStepDescriptor покрывает режимы picks, pickPeople, assignToPicked и ask', () => {
    const perPick = makeCard('c1', {
      assignee: { kind: 'ask' },
      quantity: perPickQty('employees', { assignToPicked: true }),
    });
    const picks = [{ value: 'v1', label: 'V1' } as never];
    const defRef = { id: U_MGR, name: 'РП' };
    const desc = (c: ProjectSchemeCard, p: typeof picks | null, pickPeople = false) =>
      buildSchemeEdgeStepDescriptor({
        stepId: 's',
        card: c,
        projectId: P1,
        picks: p,
        defaultAssignee: defRef,
        pickPeople,
      });
    expect(desc(perPick, picks)).toMatchObject({ assignee: 'editable', defaultAssignee: null });
    expect(desc(perPick, null, true)).toMatchObject({
      assignee: null,
      defaultAssignee: null,
      pickPeople: true,
    });
    expect(desc(makeCard('c2'), picks)).toMatchObject({
      assignee: 'editable',
      defaultAssignee: null,
    });
    expect(desc(makeCard('c3', { assignee: { kind: 'ask' } }), null, true)).toMatchObject({
      assignee: 'required',
      defaultAssignee: defRef,
    });
  });

  it('secretAllowedUserIds, collectOpenIssuedByValue и buildDescriptorForSchemeCard покрывают все source-ветки', async () => {
    const profiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      findRefs: vi.fn(async () => []),
    };
    const participants = {
      rowsOfProject: vi.fn(async () => [
        { userId: U_OTHER, source: 'manual' },
        { userId: 'obs-1', source: 'observer' },
      ]),
    };
    expect(
      await secretAllowedUserIds(
        {} as never,
        { id: P1, visibility: 'open', managerId: U_MGR },
        participants as never,
        profiles as never,
      ),
    ).toBeNull();
    const secretIds = await secretAllowedUserIds(
      {} as never,
      { id: P1, visibility: 'secret', managerId: U_MGR },
      participants as never,
      profiles as never,
    );
    expect([...(secretIds ?? [])]).toEqual([U_MGR, U_OTHER]);

    const edge: ProjectSchemeEdge = {
      id: 'e1',
      source: { kind: 'project_action', actionId: 'a1' },
      target: { kind: 'card', cardId: 'c1' },
      mode: 'by_button',
      enabled: true,
    };
    const cardUntil = makeCard('c1', {
      quantity: perPickQty('departments', { departmentIds: ['d1'], untilClosed: true }),
    });
    const task = (id: string, title: string, val: string) => ({
      id,
      title,
      originCardId: 'c1',
      originStepId: 'edge:e1',
      originValueKey: `src:${val}`,
      systemState: 'active',
    });
    const ctx = {
      project: {
        id: P1,
        visibility: 'open',
        managerId: U_MGR,
        customFields: {},
        folderTreeJson: [],
      } as never,
      scheme: { areas: [], cards: [cardUntil], edges: [edge], milestones: [] },
      allNodes: [],
      nodesById: new Map(),
      nodesByTreeNodeId: new Map(),
      matchingEdges: [],
      allTasks: [task('t-vis', 'Видимая', 'v1'), task('t-hid', 'Скрытая', 'v2')],
      sourceFolder: null,
      sourceTask: null,
      projectValues: { f1: ['v1'] },
      fieldIdByNumber: new Map(),
      optionLabels: new Map([['v1', 'Опция 1']]),
    } as never;

    const noRefs = await collectOpenIssuedByValue({
      ctx,
      edge,
      card: cardUntil,
      sourceRecordId: 'src',
      actor: makeUser(U_MGR),
    });
    expect(noRefs.get('v1')).toEqual({ taskId: null, name: null });
    const withRefs = await collectOpenIssuedByValue({
      ctx,
      edge,
      card: cardUntil,
      sourceRecordId: 'src',
      actor: makeUser(U_MGR),
      taskRefs: { visibleForMany: vi.fn(async () => new Set(['t-vis'])) } as never,
    });
    expect(withRefs.get('v1')).toEqual({ taskId: 't-vis', name: 'Видимая' });
    expect(withRefs.get('v2')).toEqual({ taskId: null, name: null });

    const deps: SchemeCardDescriptorDeps = {
      participants: participants as never,
      roleResolver: { resolveForTypePreview: vi.fn(async () => U_MGR) } as never,
      profiles: profiles as never,
      org: { departmentRefs: vi.fn(async () => []), headsOf: vi.fn(async () => []) } as never,
      resolveDefaultAssigneeRef: vi.fn(async () => ({ id: U_MGR, name: 'РП' })),
    };
    const build = (c: ProjectSchemeCard) =>
      buildDescriptorForSchemeCard(deps, {} as never, ctx, edge, c, 'st', 'src', makeUser(U_MGR));
    expect((await build(makeCard('s')))?.picks).toBeNull();
    expect(
      (
        await build(
          makeCard('emp', { quantity: perPickQty('employees', { assignToPicked: true }) }),
        )
      )?.pickPeople,
    ).toBe(true);
    expect(
      (
        await build(
          makeCard('area', {
            quantity: perPickQty('scheme_areas', { areaIds: [], defaultAreaIds: [] }),
          }),
        )
      )?.picks,
    ).toEqual([]);
    expect((await build(cardUntil))?.picks).toEqual([]);
    expect(
      (await build(makeCard('fld', { quantity: perPickQty('field', { field: 'cf.f1' }) })))?.picks,
    ).toBeDefined();
    expect(
      await build(makeCard('bad', { quantity: { kind: 'per_pick', source: 'unknown' } as never })),
    ).toBeNull();
  });
});
