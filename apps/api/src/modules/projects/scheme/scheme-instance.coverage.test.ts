import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  type AuthUser,
  type FolderTreeNode,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  assertLockedProjectVisible,
  assertNoRestrictedAutoMilestonesAdded,
  assertProjectSchemeEditable,
  canUserEditProjectScheme,
  mergeFiredEdgeIds,
  schemeCardContextSnapshot,
  schemeContentSnapshot,
  validateInstanceFolderTreeOrThrow,
} from './scheme-instance.helpers.js';

const P1 = '00000000-0000-4000-8000-000000000001';
const U_MGR = '00000000-0000-4000-8000-000000000010';
const U_OTHER = '00000000-0000-4000-8000-000000000011';
const K1 = '00000000-0000-4000-8000-000000000020';
const K2 = '00000000-0000-4000-8000-000000000021';
const TTYPE = '00000000-0000-4000-8000-000000000030';

/** Создаёт пользователя для тестов схемы инстанса. */
const makeUser = (id: string, permissions: string[] = []): AuthUser => ({
  id,
  email: `${id}@nodus.by`,
  displayName: id,
  permissions,
});

/** Создаёт минимальный узел дерева папок с обязательным presetFields. */
const treeNode = (kindId: string): FolderTreeNode => ({
  id: 'tn1',
  parentId: null,
  kindId,
  mode: 'always',
  name: 'Раздел',
  presetFields: {},
  sortOrder: 0,
});

/** Создаёт базовую карточку схемы для тестов инстанса. */
function makeCard(id: string, areaId: string | null = null): ProjectSchemeCard {
  return {
    id,
    areaId,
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
  };
}

/** Создаёт авто-связь между карточками для тестов обхода графа. */
const autoEdge = (id: string, from: string, to: string) => ({
  id,
  source: { kind: 'card' as const, cardId: from, trigger: 'completed' as const },
  target: { kind: 'card' as const, cardId: to },
  mode: 'auto' as const,
  enabled: true,
});

describe('scheme-instance.helpers — покрытие веток', () => {
  it('mergeFiredEdgeIds разворачивает card:, milestone:, прямые ключи и originStepId задач', () => {
    const scheme: Pick<ProjectSchemeDocument, 'edges'> = {
      edges: [
        autoEdge('e-card', 'c0', 'c1'),
        {
          id: 'e-ms',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: 'tr-1' },
          mode: 'auto',
          enabled: true,
        },
      ],
    };
    const merged = mergeFiredEdgeIds(
      ['card:c1', 'milestone:tr-1', 'e-direct'],
      [{ originStepId: 'edge:e-btn' }, { originStepId: null }, { originStepId: 'other:1' }],
      scheme,
    );
    expect(new Set(merged)).toEqual(new Set(['e-card', 'e-ms', 'e-direct', 'e-btn']));
    expect(mergeFiredEdgeIds(['card:c1', 'milestone:tr-1'], [])).toEqual([]);
  });

  it('validateInstanceFolderTreeOrThrow проверяет смену kindId/удаление узлов с папками и ошибки дерева', async () => {
    const deps = {
      nodeKinds: {
        list: vi.fn(async () => [
          { id: K1, archivedAt: null },
          { id: K2, archivedAt: null },
        ]),
      } as never,
      customFields: { definitions: vi.fn(async () => [{ id: 'f1', type: 'enum' }]) } as never,
    };
    await expect(
      validateInstanceFolderTreeOrThrow(
        deps,
        P1,
        [treeNode(K2)],
        [
          { treeNodeId: 'tn1', kindId: K1 },
          { treeNodeId: null, kindId: K1 },
        ],
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_SCHEME_PASSED_LOCKED });
    await expect(
      validateInstanceFolderTreeOrThrow(deps, P1, [treeNode('missing-kind')], []),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_FOLDER_TREE_INVALID,
    });
    await expect(
      validateInstanceFolderTreeOrThrow(
        deps,
        P1,
        [treeNode(K1)],
        [{ treeNodeId: 'tn1', kindId: K1 }],
      ),
    ).resolves.toBeUndefined();
  });

  it('проверяет права редактирования, видимость секретного проекта, снимки и авто-вехи', async () => {
    const activeProj = { id: P1, managerId: U_MGR, archivedAt: null, visibility: 'secret' };
    const archivedProj = { id: P1, managerId: U_MGR, archivedAt: new Date(), visibility: 'open' };
    expect(canUserEditProjectScheme(makeUser(U_OTHER), activeProj)).toBe(false);
    expect(
      canUserEditProjectScheme(makeUser(U_OTHER, [Permission.PROJECT_SETUP_MANAGE]), activeProj),
    ).toBe(true);
    expect(() => assertProjectSchemeEditable(makeUser(U_MGR), archivedProj)).toThrow(
      DomainException,
    );
    expect(() => assertProjectSchemeEditable(makeUser(U_OTHER), activeProj)).toThrow(
      DomainException,
    );

    const hasParticipant = { rowsOfProject: vi.fn(async () => [{ userId: U_OTHER }]) };
    await expect(
      assertLockedProjectVisible(makeUser(U_OTHER), activeProj, hasParticipant, {} as never),
    ).resolves.toBeUndefined();
    await expect(
      assertLockedProjectVisible(
        makeUser('outsider'),
        activeProj,
        { rowsOfProject: vi.fn(async () => []) },
        {} as never,
      ),
    ).rejects.toThrow(DomainException);

    expect(
      schemeContentSnapshot({ b: 2, a: 1, position: { x: 9 }, collapsed: true, skip: undefined }),
    ).toBe('{"a":1,"b":2}');
    expect(schemeCardContextSnapshot(undefined, makeCard('c1'))).toBe('');
    const cyclic: ProjectSchemeDocument = {
      areas: [
        {
          id: 'a1',
          treeNodeId: 'tn1',
          condition: null,
          position: { x: 0, y: 0 },
          collapsed: false,
        },
      ],
      cards: [makeCard('c1', 'a1'), makeCard('c2')],
      edges: [autoEdge('e1', 'c1', 'c2'), autoEdge('e2', 'c2', 'c1')],
      milestones: [],
    };
    expect(schemeCardContextSnapshot(cyclic, cyclic.cards[1]!)).toContain('"id":"a1"');

    const nextAuto: ProjectSchemeDocument = {
      ...cyclic,
      milestones: [{ transitionId: 'tr-1', autoApply: true }],
    };
    const emptyRules = { conditions: [], validators: [], steps: [] };
    expect(() =>
      assertNoRestrictedAutoMilestonesAdded({
        user: makeUser(U_OTHER, [Permission.WORKFLOW_MANAGE]),
        previousScheme: cyclic,
        nextScheme: nextAuto,
        transitions: [],
      }),
    ).not.toThrow();
    expect(() =>
      assertNoRestrictedAutoMilestonesAdded({
        user: makeUser(U_OTHER),
        previousScheme: cyclic,
        nextScheme: nextAuto,
        transitions: [{ id: 'tr-1', rules: emptyRules }],
        canExecuteOpenTransitions: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertNoRestrictedAutoMilestonesAdded({
        user: makeUser(U_OTHER),
        previousScheme: cyclic,
        nextScheme: nextAuto,
        transitions: [{ id: 'tr-1', press: { title: 'Ок' }, rules: emptyRules }],
      }),
    ).toThrow(DomainException);
  });
});
