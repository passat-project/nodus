import { describe, expect, it } from 'vitest';
import { ErrorCode, NODE_LIMITS, type ProjectFolderTree } from '@nodus/contracts';

import type { ProjectNodeRow } from './project-nodes.repository.js';
import { buildCompositionPlan } from './project-composition-plan.js';
import {
  assertAllowedOption,
  assertPresetFieldsUnchanged,
  assertTreeNodeFieldFormulaAllowed,
  mergeFolderFields,
} from './project-composition-plan.helpers.js';
import {
  assertTreeMove,
  assertTreePlacement,
  planSubtreeTreeNodeUpdates,
} from './project-structure.guards.js';

const KIND_STAGE = '11111111-1111-4111-8111-111111111101';
const KIND_BLDG = '11111111-1111-4111-8111-111111111102';
const KIND_KIT = '11111111-1111-4111-8111-111111111103';
const KIND_SEC = '11111111-1111-4111-8111-111111111104';
const LIST_FIELD = '22222222-2222-4222-8222-222222222201';
const PRESET_FIELD = '22222222-2222-4222-8222-222222222202';
const OPT_ALLOWED = '33333333-3333-4333-8333-333333333301';
const OPT_FORBIDDEN = '33333333-3333-4333-8333-333333333302';

const BRANCHED_TREE: ProjectFolderTree = [
  {
    id: 'stage-a',
    parentId: null,
    kindId: KIND_STAGE,
    name: 'Ветка A',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'stage-b',
    parentId: null,
    kindId: KIND_STAGE,
    name: 'Ветка B',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 1,
  },
  {
    id: 'bldg-a',
    parentId: 'stage-a',
    kindId: KIND_BLDG,
    name: 'Группа A',
    mode: 'rows',
    presetFields: { [PRESET_FIELD]: 'admin-locked' },
    sortOrder: 0,
  },
  {
    id: 'bldg-b',
    parentId: 'stage-b',
    kindId: KIND_BLDG,
    name: 'Группа B',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'kit-a',
    parentId: 'bldg-a',
    kindId: KIND_KIT,
    name: 'Элемент A',
    mode: 'list_values',
    listFieldId: LIST_FIELD,
    allowedOptionIds: [OPT_ALLOWED],
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'sec-b',
    parentId: 'bldg-b',
    kindId: KIND_SEC,
    name: 'Раздел B',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
  },
];

describe('project-structure security guards & composition edge cases', () => {
  it('planSubtreeTreeNodeUpdates запрещает перенос папки с потомком, недопустимым в новой ветке', () => {
    const allNodes = [
      { id: 'n-stage-a', parentId: null, kindId: KIND_STAGE, treeNodeId: 'stage-a' },
      { id: 'n-bldg', parentId: 'n-stage-a', kindId: KIND_BLDG, treeNodeId: 'bldg-a' },
      { id: 'n-kit', parentId: 'n-bldg', kindId: KIND_KIT, treeNodeId: 'kit-a' },
    ];
    // Перенос bldg под stage-b (bldg-b) — под bldg-b разрешён только KIND_SEC, не KIND_KIT!
    expect(() =>
      planSubtreeTreeNodeUpdates(BRANCHED_TREE, allNodes, 'n-bldg', 'bldg-b'),
    ).toThrowError(/forbidden/i);
  });

  it('planSubtreeTreeNodeUpdates синхронно ремапит treeNodeId допустимых потомков в новой ветке', () => {
    const treeWithSharedKind: ProjectFolderTree = [
      ...BRANCHED_TREE,
      {
        id: 'kit-b',
        parentId: 'bldg-b',
        kindId: KIND_KIT,
        name: 'Элемент B',
        mode: 'checkbox',
        presetFields: {},
        sortOrder: 1,
      },
    ];
    const allNodes = [
      { id: 'n-stage-a', parentId: null, kindId: KIND_STAGE, treeNodeId: 'stage-a' },
      { id: 'n-bldg', parentId: 'n-stage-a', kindId: KIND_BLDG, treeNodeId: 'bldg-a' },
      { id: 'n-kit', parentId: 'n-bldg', kindId: KIND_KIT, treeNodeId: 'kit-a' },
    ];
    const updates = planSubtreeTreeNodeUpdates(treeWithSharedKind, allNodes, 'n-bldg', 'bldg-b');
    expect(updates).toEqual([{ id: 'n-kit', treeNodeId: 'kit-b' }]);
  });

  it('защищает presetFields от подмены, проверяет allowedOptionIds и избегает коллизии __always_1', () => {
    const treeWithAlways: ProjectFolderTree = [
      ...BRANCHED_TREE,
      {
        id: 'always-a',
        parentId: 'stage-a',
        kindId: KIND_BLDG,
        name: 'Авто',
        mode: 'always',
        presetFields: {},
        sortOrder: 2,
      },
    ];
    const plan = buildCompositionPlan({
      folderTree: treeWithAlways,
      existingNodes: [],
      inputFolders: [
        // Клиент намеренно передал служебный tempId `__always_1`
        { tempId: '__always_1', treeNodeId: 'stage-a', kindId: KIND_STAGE, name: 'Ветка A' },
        {
          tempId: 'b1',
          parentTempId: '__always_1',
          treeNodeId: 'bldg-a',
          kindId: KIND_BLDG,
          name: 'Группа 1',
          customFields: { [PRESET_FIELD]: 'hacked-value' },
        },
        {
          tempId: 'k1',
          parentTempId: 'b1',
          treeNodeId: 'kit-a',
          kindId: KIND_KIT,
          name: 'Ок',
          optionId: OPT_ALLOWED,
        },
      ],
    });
    const b1 = plan.items.find((i) => i.tempId === 'b1')!;
    expect(b1.customFields[PRESET_FIELD]).toBe('admin-locked');
    // Авто-узел не перезаписал клиентский `__always_1`
    const alwaysItem = plan.items.find((i) => i.treeNode.id === 'always-a')!;
    expect(alwaysItem.tempId).not.toBe('__always_1');
    expect(plan.items.filter((i) => i.tempId === '__always_1')).toHaveLength(1);

    // Запрещённая опция справочника отклоняется на сервере
    expect(() =>
      buildCompositionPlan({
        folderTree: treeWithAlways,
        existingNodes: [],
        inputFolders: [
          { tempId: 's1', treeNodeId: 'stage-a', kindId: KIND_STAGE, name: 'Ветка A' },
          { tempId: 'b1', parentTempId: 's1', treeNodeId: 'bldg-a', kindId: KIND_BLDG, name: 'Г1' },
          {
            tempId: 'k2',
            parentTempId: 'b1',
            treeNodeId: 'kit-a',
            kindId: KIND_KIT,
            name: 'Плохой',
            optionId: OPT_FORBIDDEN,
          },
        ],
      }),
    ).toThrowError(/not allowed/);
  });

  it('падает fail-fast при DoS-развороте always-узлов и запрещает legacy parentNodeId без treeNodeId', () => {
    const legacyParent = {
      id: '44444444-4444-4444-8444-444444444401',
      projectId: 'p1',
      parentId: null,
      kindId: KIND_STAGE,
      treeNodeId: null,
      name: 'Старая папка',
      order: 'a0',
      customFields: {},
    } as unknown as ProjectNodeRow;

    expect(() =>
      buildCompositionPlan({
        folderTree: BRANCHED_TREE,
        existingNodes: [legacyParent],
        inputFolders: [
          {
            tempId: 'b1',
            parentNodeId: legacyParent.id,
            treeNodeId: 'bldg-a',
            kindId: KIND_BLDG,
            name: 'В старую',
          },
        ],
      }),
    ).toThrowError(/legacy folder/);

    // DoS-проверка: 200 папок × 10 дочерних always > NODE_LIMITS.nodesPerProject (1000) — fail-fast за миллисекунды
    const manyAlwaysTree: ProjectFolderTree = [
      {
        id: 'r',
        parentId: null,
        kindId: KIND_STAGE,
        name: 'R',
        mode: 'rows',
        presetFields: {},
        sortOrder: 0,
      },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `a_${i}`,
        parentId: 'r',
        kindId: KIND_BLDG,
        name: `Авто ${i}`,
        mode: 'always' as const,
        presetFields: {},
        sortOrder: i,
      })),
    ];
    const inputs = Array.from({ length: 120 }, (_, i) => ({
      tempId: `f_${i}`,
      treeNodeId: 'r',
      kindId: KIND_STAGE,
      name: `Строка ${i}`,
    }));
    const t0 = Date.now();
    expect(() =>
      buildCompositionPlan({
        folderTree: manyAlwaysTree,
        existingNodes: [],
        inputFolders: inputs,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.PROJECT_NODE_LIMIT_REACHED }));
    expect(Date.now() - t0).toBeLessThan(200);
    expect(NODE_LIMITS.nodesPerProject).toBe(1000);
  });

  it('SEC-2.1..2.4: запрещает перенос legacy-папки в защищённую ветку, пустой allowedOptionIds, смену presetFields и неоднозначный kindId', () => {
    const emptyAllowedNode = { ...BRANCHED_TREE[4]!, allowedOptionIds: [] };
    expect(() =>
      assertAllowedOption(emptyAllowedNode, OPT_ALLOWED, undefined, 'Пустой'),
    ).toThrowError(/not allowed/);

    const nonListWithListField = { ...BRANCHED_TREE[2]!, listFieldId: LIST_FIELD };
    expect(mergeFolderFields(nonListWithListField, {}, OPT_FORBIDDEN)[LIST_FIELD]).toBeUndefined();

    expect(() =>
      assertPresetFieldsUnchanged(BRANCHED_TREE[2]!, { [PRESET_FIELD]: 'changed' }, 'П'),
    ).toThrowError(/Preset fields/);
    // SEC-3.1: формула запрещена на полях `presetFields` и ограниченном `listFieldId`
    expect(() =>
      assertTreeNodeFieldFormulaAllowed(BRANCHED_TREE, 'bldg-a', PRESET_FIELD, 'П'),
    ).toThrowError(/Formula is forbidden/);
    expect(() =>
      assertTreeNodeFieldFormulaAllowed(BRANCHED_TREE, 'kit-a', LIST_FIELD, 'К'),
    ).toThrowError(/Formula is forbidden/);
    expect(() =>
      assertTreeNodeFieldFormulaAllowed(BRANCHED_TREE, 'bldg-a', LIST_FIELD, 'П'),
    ).not.toThrow();

    // Два узла одного вида под корнем без `requestedTreeNodeId` → 422
    expect(() => assertTreePlacement(BRANCHED_TREE, null, KIND_STAGE)).toThrowError(/forbidden/i);

    // Legacy-папка запрещённого вида не может перенестись в корень или под tree-родителя
    const legacyBad = { id: 'leg1', parentId: 'leg-p', kindId: KIND_SEC, treeNodeId: null };
    expect(() => assertTreeMove(BRANCHED_TREE, legacyBad, null)).toThrowError(/forbidden/i);
    // Пересортировка legacy-папки внутри своего родителя не блокируется
    expect(
      assertTreeMove(BRANCHED_TREE, legacyBad, { id: 'leg-p', treeNodeId: null }),
    ).toBeUndefined();
    // Перенос legacy-папки разрешённого вида под tree-родителя привязывает её к узлу дерева
    const legacyGood = {
      id: 'leg2',
      parentId: 'leg-p',
      kindId: KIND_KIT,
      treeNodeId: null,
      customFields: { [LIST_FIELD]: OPT_ALLOWED },
    };
    expect(assertTreeMove(BRANCHED_TREE, legacyGood, { id: 'nb', treeNodeId: 'bldg-a' })).toBe(
      'kit-a',
    );
  });
});
