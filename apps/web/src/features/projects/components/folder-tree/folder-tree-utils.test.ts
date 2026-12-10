import { describe, expect, it } from 'vitest';
import { FOLDER_TREE_LIMITS, type FolderTreeNode } from '@nodus/contracts';

import {
  addFolderTreeNode,
  flattenFolderTree,
  isTreeDescendant,
  moveFolderTreeNode,
  patchFolderTreeNode,
  removeFolderTreeNode,
  treeNodeDepth,
  treeSubtreeHeight,
} from './folder-tree-utils.js';

const K1 = '00000000-0000-4000-8000-000000000001';
const K2 = '00000000-0000-4000-8000-000000000002';

function makeNode(overrides: Partial<FolderTreeNode> & { id: string }): FolderTreeNode {
  return {
    parentId: null,
    kindId: K1,
    name: overrides.id,
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
    ...overrides,
  };
}

describe('folder-tree-utils', () => {
  it('добавляет узлы в корень и внутрь родителя и ограничивает глубину', () => {
    let tree: FolderTreeNode[] = [];
    let parentId: string | null = null;
    for (let depth = 1; depth <= FOLDER_TREE_LIMITS.depth; depth += 1) {
      const res = addFolderTreeNode(tree, {
        parentId,
        kindId: K1,
        defaultName: `Уровень ${depth}`,
      });
      expect(res).not.toBeNull();
      tree = res!.tree;
      parentId = res!.created.id;
      expect(treeNodeDepth(tree, parentId)).toBe(depth);
    }
    // На уровне depth + 1 добавление блокируется
    const overflow = addFolderTreeNode(tree, {
      parentId,
      kindId: K1,
      defaultName: 'Слишком глубоко',
    });
    expect(overflow).toBeNull();
    expect(treeSubtreeHeight(tree, tree[0]!.id)).toBe(FOLDER_TREE_LIMITS.depth);
  });

  it('переносит узел к другому родителю и защищает от циклов и переполнения глубины', () => {
    const tree: FolderTreeNode[] = [
      makeNode({ id: 'a', name: 'A', sortOrder: 0 }),
      makeNode({ id: 'b', parentId: 'a', name: 'B', sortOrder: 0 }),
      makeNode({ id: 'c', parentId: 'b', name: 'C', sortOrder: 0 }),
      makeNode({ id: 'd', name: 'D', sortOrder: 1 }),
    ];

    expect(isTreeDescendant(tree, 'c', 'a')).toBe(true);
    expect(isTreeDescendant(tree, 'a', 'c')).toBe(false);

    // Перенос родителя внутрь своего потомка игнорируется
    const cycleAttempt = moveFolderTreeNode(tree, 'a', 'c');
    expect(cycleAttempt.find((n) => n.id === 'a')?.parentId).toBeNull();

    // Корректный перенос B под D
    const moved = moveFolderTreeNode(tree, 'b', 'd');
    expect(moved.find((n) => n.id === 'b')?.parentId).toBe('d');
    expect(treeNodeDepth(moved, 'c')).toBe(3);
  });

  it('удаляет узел вместе со всем его поддеревом и корректно строит плоский список', () => {
    const tree: FolderTreeNode[] = [
      makeNode({ id: 'r1', name: 'Б', sortOrder: 1 }),
      makeNode({ id: 'r2', name: 'А', sortOrder: 0 }),
      makeNode({ id: 'c1', parentId: 'r2', kindId: K2, name: 'Ветка', sortOrder: 0 }),
      makeNode({ id: 'g1', parentId: 'c1', kindId: K2, name: 'Лист', sortOrder: 0 }),
    ];

    const flat = flattenFolderTree(tree);
    expect(flat.map((row) => [row.node.id, row.depth])).toEqual([
      ['r2', 0],
      ['c1', 1],
      ['g1', 2],
      ['r1', 0],
    ]);

    const afterRemove = removeFolderTreeNode(tree, 'r2');
    expect(afterRemove.map((n) => n.id)).toEqual(['r1']);

    const patched = patchFolderTreeNode(afterRemove, 'r1', { mode: 'always', name: 'Общий' });
    expect(patched[0]?.mode).toBe('always');
    expect(patched[0]?.name).toBe('Общий');
  });
});
