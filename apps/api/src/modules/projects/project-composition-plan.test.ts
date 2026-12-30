import { describe, expect, it } from 'vitest';
import { ErrorCode, NODE_LIMITS, type ProjectFolderTree } from '@nodus/contracts';

import { buildCompositionPlan } from './project-composition-plan.js';
import type { ProjectNodeRow } from './project-nodes.repository.js';
import { assertTreeMove, assertTreePlacement } from './project-structure.guards.js';

const KIND_STAGE = '11111111-1111-4111-8111-111111111101';
const KIND_BLDG = '11111111-1111-4111-8111-111111111102';
const KIND_KIT = '11111111-1111-4111-8111-111111111103';
const LIST_FIELD = '22222222-2222-4222-8222-222222222201';
const OPT_AR = '33333333-3333-4333-8333-333333333301';
const OPT_KJ = '33333333-3333-4333-8333-333333333302';
const PROJ_ID = '44444444-4444-4444-8444-444444444401';

const TREE: ProjectFolderTree = [
  {
    id: 'n-stage',
    parentId: null,
    kindId: KIND_STAGE,
    name: 'Этап',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'n-always',
    parentId: 'n-stage',
    kindId: KIND_BLDG,
    name: 'Общий блок',
    mode: 'always',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'n-bldg',
    parentId: 'n-stage',
    kindId: KIND_BLDG,
    name: 'Позиция',
    mode: 'rows',
    presetFields: {},
    sortOrder: 1,
  },
  {
    id: 'n-kit',
    parentId: 'n-bldg',
    kindId: KIND_KIT,
    name: 'Набор',
    mode: 'list_values',
    listFieldId: LIST_FIELD,
    presetFields: {},
    sortOrder: 0,
  },
];

function row(
  partial: Partial<ProjectNodeRow> & { id: string; kindId: string; name: string },
): ProjectNodeRow {
  return {
    projectId: PROJ_ID,
    parentId: null,
    treeNodeId: null,
    description: '',
    customFields: {},
    indicatorValues: {},
    order: 'a0',
    createdAt: new Date('2026-12-08T10:00:00.000Z'),
    ...partial,
  };
}

describe('buildCompositionPlan (#468)', () => {
  it('топологически упорядочивает детей после родителей и разворачивает узлы always', () => {
    const plan = buildCompositionPlan({
      folderTree: TREE,
      existingNodes: [],
      inputFolders: [
        {
          tempId: 't-kit',
          parentTempId: 't-bldg',
          treeNodeId: 'n-kit',
          kindId: KIND_KIT,
          name: 'Набор А',
          optionId: OPT_AR,
        },
        {
          tempId: 't-bldg',
          parentTempId: 't-stage',
          treeNodeId: 'n-bldg',
          kindId: KIND_BLDG,
          name: 'Позиция 1',
        },
        {
          tempId: 't-stage',
          treeNodeId: 'n-stage',
          kindId: KIND_STAGE,
          name: 'Этап 1',
        },
      ],
    });

    const ids = plan.items.map((it) => it.tempId);
    expect(ids.indexOf('t-stage')).toBeLessThan(ids.indexOf('t-bldg'));
    expect(ids.indexOf('t-bldg')).toBeLessThan(ids.indexOf('t-kit'));
    // Узел always внутри этапа добавлен автоматически.
    expect(plan.items.some((it) => it.treeNode.id === 'n-always')).toBe(true);
    expect(plan.toCreateCount).toBe(4);
    expect(plan.skippedExistingCount).toBe(0);
    // В наборе проставлено значение атрибута-списка из optionId.
    const kit = plan.items.find((it) => it.tempId === 't-kit')!;
    expect(kit.customFields[LIST_FIELD]).toBe(OPT_AR);
  });

  it('при повторном запуске пропускает существующие папки по optionId и имени и создаёт только новое', () => {
    const existingStage = row({
      id: '55555555-5555-4555-8555-555555555501',
      kindId: KIND_STAGE,
      treeNodeId: 'n-stage',
      name: 'Этап 1',
    });
    const existingAlways = row({
      id: '55555555-5555-4555-8555-555555555502',
      parentId: existingStage.id,
      kindId: KIND_BLDG,
      treeNodeId: 'n-always',
      name: 'Общий блок',
    });
    const existingBldg = row({
      id: '55555555-5555-4555-8555-555555555503',
      parentId: existingStage.id,
      kindId: KIND_BLDG,
      treeNodeId: 'n-bldg',
      name: 'Позиция 1',
    });
    const existingKit = row({
      id: '55555555-5555-4555-8555-555555555504',
      parentId: existingBldg.id,
      kindId: KIND_KIT,
      treeNodeId: 'n-kit',
      name: 'Набор А',
      customFields: { [LIST_FIELD]: OPT_AR },
    });

    const plan = buildCompositionPlan({
      folderTree: TREE,
      existingNodes: [existingStage, existingAlways, existingBldg, existingKit],
      inputFolders: [
        { tempId: 's1', treeNodeId: 'n-stage', kindId: KIND_STAGE, name: 'этап 1' },
        {
          tempId: 'b1',
          parentTempId: 's1',
          treeNodeId: 'n-bldg',
          kindId: KIND_BLDG,
          name: 'Позиция 1',
        },
        {
          tempId: 'k1',
          parentTempId: 'b1',
          treeNodeId: 'n-kit',
          kindId: KIND_KIT,
          name: 'Другое имя, но та же опция',
          optionId: OPT_AR,
        },
        {
          tempId: 'k2',
          parentTempId: 'b1',
          treeNodeId: 'n-kit',
          kindId: KIND_KIT,
          name: 'Новый набор Б',
          optionId: OPT_KJ,
        },
      ],
    });

    expect(plan.toCreateCount).toBe(1);
    expect(plan.skippedExistingCount).toBe(4);
    const created = plan.items.find((it) => it.existingNodeId === null)!;
    expect(created.tempId).toBe('k2');
    expect(created.parentNodeId).toBe(existingBldg.id);
    expect(created.parentTempId).toBeNull();
  });

  it('отклоняет чужой parentNodeId (IDOR) и превышение лимита папок до записи', () => {
    expect(() =>
      buildCompositionPlan({
        folderTree: TREE,
        existingNodes: [],
        inputFolders: [
          {
            tempId: 'b1',
            parentNodeId: '99999999-9999-4999-8999-999999999999',
            treeNodeId: 'n-bldg',
            kindId: KIND_BLDG,
            name: 'Чужой родитель',
          },
        ],
      }),
    ).toThrowError(/does not belong/);

    const existingMany = Array.from({ length: NODE_LIMITS.nodesPerProject }, (_, i) =>
      row({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        kindId: KIND_STAGE,
        name: `N${i}`,
      }),
    );
    try {
      buildCompositionPlan({
        folderTree: TREE,
        existingNodes: existingMany,
        inputFolders: [{ tempId: 's1', treeNodeId: 'n-stage', kindId: KIND_STAGE, name: 'Лишний' }],
      });
      expect.unreachable('should throw limit error');
    } catch (err) {
      expect(err).toMatchObject({
        code: ErrorCode.PROJECT_NODE_LIMIT_REACHED,
        details: expect.objectContaining({
          limit: NODE_LIMITS.nodesPerProject,
          current: NODE_LIMITS.nodesPerProject,
        }),
      });
    }
  });
});

describe('assertTreePlacement & assertTreeMove (#468 п.3)', () => {
  it('без дерева и под старыми папками без treeNodeId действует свободный порядок', () => {
    expect(assertTreePlacement(null, null, KIND_KIT)).toBeNull();
    expect(assertTreePlacement(TREE, { id: 'old', treeNodeId: null }, KIND_STAGE)).toBeNull();
    expect(
      assertTreeMove(TREE, { id: 'old', parentId: null, kindId: KIND_KIT, treeNodeId: null }, null),
    ).toBeUndefined();
  });

  it('запрещает создавать и переносить папку в неразрешённое деревом место', () => {
    expect(assertTreePlacement(TREE, null, KIND_STAGE)).toBe('n-stage');
    expect(() => assertTreePlacement(TREE, null, KIND_KIT)).toThrowError(/forbidden/);
    expect(() =>
      assertTreeMove(
        TREE,
        { id: 'f1', parentId: null, kindId: KIND_STAGE, treeNodeId: 'n-stage' },
        { id: 'b1', treeNodeId: 'n-bldg' },
      ),
    ).toThrowError(/forbidden/);
  });
});
