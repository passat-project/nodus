import { describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  ProjectSchemeCard,
  ProjectSchemeDocument,
} from '@nodus/contracts';

import {
  asSchemeRecord,
  collectEffectiveStartCards,
  extractOptionLabelsFromDefinitions,
  findSchemeWorkOverride,
  prepareSchemeWorkPayload,
  resolveBuiltInProjectRoleUserId,
  resolveSchemeWorkAssignee,
} from './project-scheme-engine.helpers.js';
import { groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const F1 = '00000000-0000-4000-8000-000000000010';
const F_PARENT = '00000000-0000-4000-8000-000000000011';
const MGR = '00000000-0000-4000-8000-000000000020';
const U_ASST = '00000000-0000-4000-8000-000000000021';
const U_OBS = '00000000-0000-4000-8000-000000000022';
const U_MEM = '00000000-0000-4000-8000-000000000023';
const TTYPE = '00000000-0000-4000-8000-000000000030';
const CF_1 = '11111111-1111-4111-8111-111111111111';
const CF_2 = '22222222-2222-4222-8222-222222222222';

/** Создаёт базовую карточку схемы проекта для тестов хелперов движка. */
function makeCard(id: string, overrides: Partial<ProjectSchemeCard> = {}): ProjectSchemeCard {
  return {
    id,
    areaId: null,
    typeId: TTYPE,
    name: `Карточка ${id}`,
    title: { kind: 'literal', value: `Название ${id}` },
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
    portsCollapsed: false,
    position: { x: 0, y: 0 },
    ...overrides,
  };
}

/** Создаёт авто-связь между двумя карточками схемы. */
const autoEdge = (id: string, from: string, to: string) => ({
  id,
  mode: 'auto' as const,
  source: { kind: 'card' as const, cardId: from, trigger: 'completed' as const },
  target: { kind: 'card' as const, cardId: to },
  enabled: true,
});

describe('project-scheme-engine.helpers — покрытие веток', () => {
  it('asSchemeRecord, extractOptionLabelsFromDefinitions и findSchemeWorkOverride', () => {
    expect(asSchemeRecord(null)).toEqual({});
    expect(asSchemeRecord([1, 2])).toEqual({});
    expect(asSchemeRecord({ k: 1 })).toEqual({ k: 1 });

    const labels = extractOptionLabelsFromDefinitions([
      { id: CF_1, settings: {} },
      { id: CF_2, settings: { options: [{ id: 'o1', label: 'Метка 1' }, { id: 123 }] } },
    ] as unknown as CustomFieldDefinition[]);
    expect(labels.get('o1')).toBe('Метка 1');
    expect(labels.size).toBe(1);

    expect(findSchemeWorkOverride(undefined, 'c1', null, undefined)).toBeUndefined();
    const overrides = [
      { cardId: 'c1', folderNodeId: null, folderTempId: null, assigneeId: MGR },
      { cardId: 'c2', folderNodeId: F1, assigneeId: U_ASST },
      { cardId: 'c3', folderTempId: 'tmp-1', assigneeId: U_MEM },
    ];
    const tempMap = new Map([['tmp-1', F1]]);
    expect(findSchemeWorkOverride(overrides, 'c1', null, tempMap)?.assigneeId).toBe(MGR);
    expect(findSchemeWorkOverride(overrides, 'c2', F1, tempMap)?.assigneeId).toBe(U_ASST);
    expect(findSchemeWorkOverride(overrides, 'c3', F1, tempMap)?.assigneeId).toBe(U_MEM);
    expect(findSchemeWorkOverride(overrides, 'c3', 'other', tempMap)).toBeUndefined();
  });

  it('prepareSchemeWorkPayload собирает предков, описание и поля со значениями и формулами', () => {
    const pNode = {
      id: F_PARENT,
      parentId: null,
      treeNodeId: 'tn-p',
      kindId: 'k-p',
      name: 'Корпус',
      customFields: {},
    } as never;
    const folder = {
      id: F1,
      parentId: F_PARENT,
      treeNodeId: 'tn-1',
      kindId: 'k-1',
      name: 'Этаж',
      customFields: {},
    } as never;
    const formula = {
      kind: 'system' as const,
      source: { kind: 'folder_nearest' as const, kindId: 'k-p' },
      entity: 'node' as const,
      key: 'name',
    };
    const card = makeCard('c1', {
      description: { kind: 'literal', value: 'Описание работы' },
      fields: [
        { field: `cf.${CF_1}`, value: { kind: 'value', value: 'прямое' } },
        { field: `cf.${CF_2}`, value: { kind: 'formula', formula } },
        { field: 'not_cf_key' as never, value: { kind: 'value', value: 1 } },
      ],
    });
    const res = prepareSchemeWorkPayload({
      project: { id: P1, name: 'Проект', customFields: {} } as never,
      card,
      folder,
      allNodes: [pNode, folder],
      fieldIdByNumber: new Map(),
      extraCustomFields: { extra: 42 },
    });
    expect(res).toEqual({
      title: 'Название c1',
      description: 'Описание работы',
      customFields: { extra: 42, [CF_1]: 'прямое', [CF_2]: 'Корпус' },
    });
  });

  it('resolveBuiltInProjectRoleUserId и resolveSchemeWorkAssignee покрывают роли, фолбэки и override', async () => {
    const project = { id: P1, managerId: MGR, visibility: 'open' } as never;
    const rows = [
      { userId: U_ASST, source: 'assistant' },
      { userId: U_OBS, source: 'observer' },
      { userId: U_MEM, source: 'member' },
    ];
    const participants = { rowsOfProject: vi.fn(async () => rows) } as never;
    const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never;

    expect(await resolveBuiltInProjectRoleUserId({ project, role: 'manager', participants })).toBe(
      MGR,
    );
    expect(
      await resolveBuiltInProjectRoleUserId({ project, role: 'assistant', participants, profiles }),
    ).toBe(U_ASST);
    expect(await resolveBuiltInProjectRoleUserId({ project, role: 'observer', participants })).toBe(
      U_OBS,
    );
    expect(
      await resolveBuiltInProjectRoleUserId({
        project,
        role: 'participant',
        participants,
        profiles,
      }),
    ).toBe(U_MEM);
    expect(
      await resolveBuiltInProjectRoleUserId({
        project,
        role: 'assistant',
        participants: { rowsOfProject: vi.fn(async () => []) } as never,
      }),
    ).toBeNull();

    const roleResolver = {
      resolveForProject: vi
        .fn()
        .mockResolvedValueOnce({ userId: U_MEM, roleName: 'ГИП' })
        .mockResolvedValueOnce({ userId: null, roleName: 'ГАП' }),
    } as never;
    const resolve = (c: ProjectSchemeCard, override: string | null = null) =>
      resolveSchemeWorkAssignee({
        tx: {} as never,
        project,
        card: c,
        overrideAssigneeId: override,
        participants,
        roleResolver,
      });

    expect(await resolve(makeCard('c1'), U_ASST)).toEqual({
      assigneeId: U_ASST,
      fallbackNote: null,
    });
    expect(
      await resolve(makeCard('c1', { assignee: { kind: 'project_role', role: 'assistant' } })),
    ).toEqual({ assigneeId: U_ASST, fallbackNote: null });
    expect(
      await resolve(makeCard('c1', { assignee: { kind: 'project_type_role', fieldId: CF_1 } })),
    ).toEqual({ assigneeId: U_MEM, fallbackNote: null });
    expect(
      (await resolve(makeCard('c1', { assignee: { kind: 'project_type_role', fieldId: CF_1 } })))
        .assigneeId,
    ).toBe(MGR);
    expect((await resolve(makeCard('c1', { assignee: { kind: 'ask' } }))).fallbackNote).toContain(
      'Карточка c1',
    );
  });

  it('collectEffectiveStartCards учитывает human-карточки и joinMode=all с активными входящими связями', () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [
        makeCard('c-man', { createdBy: 'human' }),
        makeCard('c-off', { enabled: false }),
        makeCard('c-active'),
        makeCard('c-join', { joinMode: 'all' }),
      ],
      edges: [autoEdge('e1', 'c-off', 'c-join'), autoEdge('e2', 'c-active', 'c-join')],
      milestones: [],
    };
    const ids = collectEffectiveStartCards(scheme, {}, groupNodesByTreeNodeId([]), new Map()).map(
      (c) => c.id,
    );
    expect(ids).toEqual(['c-active']);
  });
});
