import { describe, expect, it } from 'vitest';
import type { FolderTreeNode, ProjectSchemeDocument } from '@nodus/contracts';

import {
  addWorkdays,
  computeSchemeCardProgress,
  findLcaTreeNodeId,
  resolveScopedTargetFolders,
  resolveTaskSchemeCardId,
  resolveTransparentTargets,
} from './scheme-graph.helpers.js';

/**
 * Тесты чистых графовых алгоритмов схемы проекта (#38 п.6–15):
 * рабочие дни, скоупинг по ближайшему общему предку (LCA), прозрачность
 * выключенных карточек/областей, сопоставление ручных задач и прогресс карточек.
 */

const K_STAGE = '00000000-0000-4000-8000-000000000010';
const K_BLDG = '00000000-0000-4000-8000-000000000011';
const K_ITEM = '00000000-0000-4000-8000-000000000012';
const T_WORK = '00000000-0000-4000-8000-000000000020';

const TREE: FolderTreeNode[] = [
  {
    id: 'tn_stage',
    parentId: null,
    kindId: K_STAGE,
    name: 'Уровень 1',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'tn_bldg',
    parentId: 'tn_stage',
    kindId: K_BLDG,
    name: 'Уровень 2',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'tn_a',
    parentId: 'tn_bldg',
    kindId: K_ITEM,
    name: 'Ветка А',
    mode: 'list_values',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'tn_b',
    parentId: 'tn_bldg',
    kindId: K_ITEM,
    name: 'Ветка Б',
    mode: 'list_values',
    presetFields: {},
    sortOrder: 1,
  },
];

const NODES = [
  {
    id: 'n_s1',
    parentId: null,
    kindId: K_STAGE,
    treeNodeId: 'tn_stage',
    name: 'S1',
    customFields: {},
  },
  {
    id: 'n_b1',
    parentId: 'n_s1',
    kindId: K_BLDG,
    treeNodeId: 'tn_bldg',
    name: 'B1',
    customFields: {},
  },
  {
    id: 'n_b2',
    parentId: 'n_s1',
    kindId: K_BLDG,
    treeNodeId: 'tn_bldg',
    name: 'B2',
    customFields: {},
  },
  {
    id: 'n_a1',
    parentId: 'n_b1',
    kindId: K_ITEM,
    treeNodeId: 'tn_a',
    name: 'A1',
    customFields: {},
  },
  {
    id: 'n_b1_item',
    parentId: 'n_b1',
    kindId: K_ITEM,
    treeNodeId: 'tn_b',
    name: 'B1-item',
    customFields: {},
  },
  {
    id: 'n_b2_item',
    parentId: 'n_b2',
    kindId: K_ITEM,
    treeNodeId: 'tn_b',
    name: 'B2-item',
    customFields: {},
  },
];

function makeCard(id: string, areaId: string | null, enabled = true) {
  return {
    id,
    areaId,
    typeId: T_WORK,
    name: `Card ${id}`,
    title: { kind: 'literal' as const, value: id },
    description: null,
    fields: [],
    deadline: { kind: 'none' as const },
    assignee: { kind: 'project_role' as const, role: 'manager' as const },
    createdBy: 'scheme' as const,
    quantity: { kind: 'single' as const },
    place: 'area_folder' as const,
    joinMode: 'all' as const,
    condition: null,
    enabled,
    position: { x: 0, y: 0 },
    portsCollapsed: false,
  };
}

describe('scheme-graph.helpers (#38)', () => {
  it('addWorkdays пропускает субботу и воскресенье', () => {
    // 2026-12-11 — пятница; +1 рабочий день = понедельник 2026-12-14.
    const friday = new Date('2026-12-11T10:00:00.000Z');
    const next = addWorkdays(friday, 1);
    expect(next.toISOString().slice(0, 10)).toBe('2026-12-14');
  });

  it('LCA и скоупинг по общему предку: папка в B1 находит целевую папку только внутри B1', () => {
    expect(findLcaTreeNodeId(TREE, 'tn_a', 'tn_b')).toBe('tn_bldg');
    const scoped = resolveScopedTargetFolders({
      folderTree: TREE,
      allNodes: NODES,
      sourceFolderId: 'n_a1',
      targetTreeNodeId: 'tn_b',
    });
    expect(scoped.map((n) => n.id)).toEqual(['n_b1_item']);

    // Из уровня проекта (sourceFolderId = null) находятся все папки целевого узла дерева.
    const all = resolveScopedTargetFolders({
      folderTree: TREE,
      allNodes: NODES,
      sourceFolderId: null,
      targetTreeNodeId: 'tn_b',
    });
    expect(all.map((n) => n.id)).toEqual(['n_b1_item', 'n_b2_item']);
  });

  it('прозрачность выключенной карточки пропускает связь насквозь к следующей активной', () => {
    const scheme: ProjectSchemeDocument = {
      areas: [],
      cards: [makeCard('c1', null, true), makeCard('c2', null, false), makeCard('c3', null, true)],
      edges: [
        {
          id: 'e1',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
          mode: 'auto',
          enabled: true,
        },
        {
          id: 'e2',
          source: { kind: 'card', cardId: 'c2', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c3' },
          mode: 'auto',
          enabled: true,
        },
      ],
      milestones: [],
    };
    const targets = resolveTransparentTargets({
      scheme,
      edge: scheme.edges[0]!,
      projectValues: {},
      nodesByTreeNodeId: new Map(),
    });
    expect(targets.targetCardIds).toEqual(['c3']);
  });

  it('resolveTaskSchemeCardId сопоставляет и задачи схемы (originCardId), и ручные задачи по типу+папке', () => {
    const scheme: ProjectSchemeDocument = {
      areas: [
        {
          id: 'a1',
          treeNodeId: 'tn_a',
          condition: null,
          position: { x: 0, y: 0 },
          collapsed: false,
        },
      ],
      cards: [makeCard('c_area', 'a1', true)],
      edges: [],
      milestones: [],
    };
    const nodesById = new Map(NODES.map((n) => [n.id, n] as const));
    const manualTask = {
      id: 't1',
      number: 1,
      title: 'Manual',
      typeId: T_WORK,
      nodeId: 'n_a1',
      stageId: 'st1',
      stageName: 'В работе',
      stageSortOrder: 0,
      systemState: 'active',
      outcome: null,
      assigneeId: null,
      customFields: {},
      createdAt: new Date(),
      originCardId: null,
      originStepId: null,
      originValueKey: null,
    };
    expect(resolveTaskSchemeCardId(scheme, manualTask, nodesById)).toBe('c_area');
    // Конфиденциальная задача, не созданная самой схемой, не участвует в фолбэке по typeId.
    expect(
      resolveTaskSchemeCardId(scheme, { ...manualTask, confidential: true }, nodesById),
    ).toBeNull();
    // Конфиденциальная задача с явным originCardId от схемы сохраняет привязку к своей карточке.
    expect(
      resolveTaskSchemeCardId(
        scheme,
        { ...manualTask, confidential: true, originCardId: 'c_area' },
        nodesById,
      ),
    ).toBe('c_area');

    const progress = computeSchemeCardProgress(scheme, [manualTask], NODES);
    expect(progress.firedCardIds).toEqual(['c_area']);
    expect(progress.completedCardIds).toEqual(['c_area']);
  });
});
