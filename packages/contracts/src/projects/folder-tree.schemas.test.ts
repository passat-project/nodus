import { describe, expect, it } from 'vitest';

import {
  allowedChildTreeNodes,
  allowedKindIdsFromTree,
  checkFolderTree,
  isFolderTreeActive,
  isTreePlacementAllowed,
  projectCompositionInputSchema,
  projectFolderTreeSchema,
  type FolderTreeNode,
} from './folder-tree.schemas.js';

const KIND_A = '11111111-1111-4111-8111-111111111101';
const KIND_B = '11111111-1111-4111-8111-111111111102';
const KIND_C = '11111111-1111-4111-8111-111111111103';
const LIST_FIELD = '22222222-2222-4222-8222-222222222201';
const OPT_1 = '33333333-3333-4333-8333-333333333301';
const OPT_2 = '33333333-3333-4333-8333-333333333302';

/** Собирает валидное ветвистое дерево для тестов. */
function sampleTree(): FolderTreeNode[] {
  return projectFolderTreeSchema.parse([
    {
      id: 'root-a',
      parentId: null,
      kindId: KIND_A,
      name: 'Ветка А',
      mode: 'checkbox',
      sortOrder: 0,
    },
    { id: 'root-b', parentId: null, kindId: KIND_A, name: 'Ветка Б', mode: 'always', sortOrder: 1 },
    {
      id: 'child-rows',
      parentId: 'root-b',
      kindId: KIND_B,
      name: 'Объекты',
      mode: 'rows',
      sortOrder: 0,
    },
    {
      id: 'leaf-list',
      parentId: 'child-rows',
      kindId: KIND_C,
      name: 'По списку',
      mode: 'list_values',
      listFieldId: LIST_FIELD,
      allowedOptionIds: [OPT_1, OPT_2],
      defaultOptionIds: [OPT_1],
      sortOrder: 0,
    },
  ]);
}

describe('folder-tree.schemas', () => {
  it('распознаёт активность дерева, уникальные виды и дочерние узлы', () => {
    expect(isFolderTreeActive(null)).toBe(false);
    expect(isFolderTreeActive([])).toBe(false);

    const tree = sampleTree();
    expect(isFolderTreeActive(tree)).toBe(true);
    expect(allowedKindIdsFromTree(tree)).toEqual([KIND_A, KIND_B, KIND_C]);
    expect(allowedChildTreeNodes(tree, null).map((n) => n.id)).toEqual(['root-a', 'root-b']);
    expect(allowedChildTreeNodes(tree, 'root-b').map((n) => n.id)).toEqual(['child-rows']);
    expect(allowedChildTreeNodes(tree, 'root-a')).toEqual([]);
  });

  it('проверяет закон размещения папок по дереву и свободный порядок без дерева', () => {
    const tree = sampleTree();

    // Без дерева разрешено всё.
    expect(
      isTreePlacementAllowed({
        tree: null,
        parentTreeNodeId: null,
        childTreeNodeId: null,
        childKindId: KIND_C,
      }),
    ).toEqual({ ok: true, matchedNodeId: null });

    // Под старой папкой без узла дерева действует свободный порядок.
    expect(
      isTreePlacementAllowed({
        tree,
        parentTreeNodeId: null,
        parentLegacyFree: true,
        childTreeNodeId: null,
        childKindId: KIND_C,
      }),
    ).toEqual({ ok: true, matchedNodeId: null });

    // В корне KIND_A встречается дважды: без явного treeNodeId неоднозначно → отказ.
    expect(
      isTreePlacementAllowed({
        tree,
        parentTreeNodeId: null,
        childTreeNodeId: null,
        childKindId: KIND_A,
      }),
    ).toEqual({ ok: false });

    // С явным treeNodeId в корне → успех.
    expect(
      isTreePlacementAllowed({
        tree,
        parentTreeNodeId: null,
        childTreeNodeId: 'root-a',
        childKindId: KIND_A,
      }),
    ).toEqual({ ok: true, matchedNodeId: 'root-a' });

    // Под root-b единственный узел KIND_B → автосопоставление без явного treeNodeId.
    expect(
      isTreePlacementAllowed({
        tree,
        parentTreeNodeId: 'root-b',
        childTreeNodeId: null,
        childKindId: KIND_B,
      }),
    ).toEqual({ ok: true, matchedNodeId: 'child-rows' });

    // Нельзя создать KIND_A внутри child-rows.
    expect(
      isTreePlacementAllowed({
        tree,
        parentTreeNodeId: 'child-rows',
        childTreeNodeId: 'root-a',
        childKindId: KIND_A,
      }),
    ).toEqual({ ok: false });
  });

  it('выявляет ошибки структуры дерева: дубли, циклы, глубину, архивные виды и список', () => {
    const valid = sampleTree();
    expect(
      checkFolderTree(valid, {
        knownKindIds: new Set([KIND_A, KIND_B, KIND_C]),
        activeKindIds: new Set([KIND_A, KIND_B, KIND_C]),
        listFieldIds: new Set([LIST_FIELD]),
      }),
    ).toEqual([]);

    const broken: FolderTreeNode[] = [
      {
        id: 'n1',
        parentId: 'n2',
        kindId: KIND_A,
        name: 'Цикл 1',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
      {
        id: 'n2',
        parentId: 'n1',
        kindId: KIND_B,
        name: 'Цикл 2',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
      {
        id: 'n3',
        parentId: 'ghost',
        kindId: KIND_C,
        name: 'Без родителя',
        mode: 'list_values',
        presetFields: {},
        sortOrder: 0,
      },
    ];
    const problems = checkFolderTree(broken, {
      knownKindIds: new Set([KIND_A, KIND_B]),
      activeKindIds: new Set([KIND_A]),
    });
    const codes = new Set(problems.map((p) => p.code));
    expect(codes.has('cycle')).toBe(true);
    expect(codes.has('missing_parent')).toBe(true);
    expect(codes.has('unknown_kind')).toBe(true);
    expect(codes.has('archived_kind')).toBe(true);
    expect(codes.has('missing_list_field')).toBe(true);
  });

  it('валидирует ввод элемента «Состав проекта» с вложенными папками и переопределениями работ', () => {
    const parsed = projectCompositionInputSchema.parse({
      folders: [
        {
          tempId: 'f1',
          parentNodeId: null,
          parentTempId: null,
          treeNodeId: 'root-b',
          kindId: KIND_A,
          name: 'Корневая',
        },
        {
          tempId: 'f2',
          parentTempId: 'f1',
          treeNodeId: 'child-rows',
          kindId: KIND_B,
          name: 'Вложенная',
        },
      ],
      workOverrides: [
        {
          folderTempId: 'f2',
          cardId: 'card-1',
          assigneeId: '44444444-4444-4444-8444-444444444401',
          deadline: '2026-12-20T12:00:00.000Z',
        },
      ],
    });
    expect(parsed.folders).toHaveLength(2);
    expect(parsed.workOverrides).toHaveLength(1);
  });
});
