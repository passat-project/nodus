import { describe, expect, it } from 'vitest';
import type { ProjectFolderTree } from '@nodus/contracts';

import { assertCreateCompositionAllowed } from './project-composition-plan.helpers.js';

const KIND_STAGE = '11111111-1111-4111-8111-111111111101';
const KIND_ITEM = '11111111-1111-4111-8111-111111111102';

/** Дерево для проверки серверной валидации границ формы при создании проекта (I8, #468). */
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
    id: 'n-common',
    parentId: null,
    kindId: KIND_STAGE,
    name: 'Общий раздел',
    mode: 'always',
    presetFields: {},
    sortOrder: 1,
  },
  {
    id: 'n-item',
    parentId: 'n-stage',
    kindId: KIND_ITEM,
    name: 'Позиция',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
];

describe('assertCreateCompositionAllowed (I8, #468 security)', () => {
  it('отклоняет workOverrides без блока starter_works и невынесенные узлы без folder_tree_preview', () => {
    const formWithOnlyStage = {
      fields: [{ kind: 'folder_node' as const, treeNodeId: 'n-stage' }],
    };
    expect(() =>
      assertCreateCompositionAllowed(formWithOnlyStage, TREE, {
        folders: [],
        workOverrides: [{ cardId: 'c1', assigneeId: KIND_STAGE }],
      }),
    ).toThrowError(/Starter works/);

    // Вынесенный узел `n-stage` и `always`-узел `n-common` разрешены; невынесенный `n-item` без preview — запрещён.
    expect(() =>
      assertCreateCompositionAllowed(formWithOnlyStage, TREE, {
        folders: [
          { tempId: 'f1', treeNodeId: 'n-stage', kindId: KIND_STAGE, name: 'Этап 1' },
          { tempId: 'f2', treeNodeId: 'n-common', kindId: KIND_STAGE, name: 'Общий раздел' },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      assertCreateCompositionAllowed(formWithOnlyStage, TREE, {
        folders: [{ tempId: 'f1', treeNodeId: 'n-item', kindId: KIND_ITEM, name: 'Позиция 1' }],
      }),
    ).toThrowError(/not exposed/);

    // С блоками `folder_tree_preview` и `starter_works` разрешены любые узлы и `workOverrides`.
    const fullForm = {
      fields: [
        { kind: 'folder_tree_preview' as const, id: 'dtree001' },
        { kind: 'starter_works' as const, id: 'dworks01' },
      ],
    };
    expect(() =>
      assertCreateCompositionAllowed(fullForm, TREE, {
        folders: [{ tempId: 'f1', treeNodeId: 'n-item', kindId: KIND_ITEM, name: 'Позиция 1' }],
        workOverrides: [{ cardId: 'c1', assigneeId: KIND_STAGE }],
      }),
    ).not.toThrow();
  });

  it('при форме только со starter_works пропускает always-узлы для привязки workOverrides, но отклоняет не-always и пустую форму', () => {
    const onlyWorksForm = {
      fields: [{ kind: 'starter_works' as const, id: 'dworks01' }],
    };
    // `always`-узел с привязанным `workOverrides` разрешён.
    expect(() =>
      assertCreateCompositionAllowed(onlyWorksForm, TREE, {
        folders: [
          { tempId: 't-common', treeNodeId: 'n-common', kindId: KIND_STAGE, name: 'Общий раздел' },
        ],
        workOverrides: [{ cardId: 'c1', folderTempId: 't-common', assigneeId: KIND_STAGE }],
      }),
    ).not.toThrow();
    // Невынесенный не-`always` узел при форме только со `starter_works` по-прежнему запрещён.
    expect(() =>
      assertCreateCompositionAllowed(onlyWorksForm, TREE, {
        folders: [{ tempId: 'f1', treeNodeId: 'n-item', kindId: KIND_ITEM, name: 'Позиция 1' }],
      }),
    ).toThrowError(/not exposed/);
    // Без единого элемента структуры в форме отклоняются даже `always`-узлы.
    expect(() =>
      assertCreateCompositionAllowed({ fields: [] }, TREE, {
        folders: [
          { tempId: 't-common', treeNodeId: 'n-common', kindId: KIND_STAGE, name: 'Общий раздел' },
        ],
      }),
    ).toThrowError(/not enabled/);
  });
});
