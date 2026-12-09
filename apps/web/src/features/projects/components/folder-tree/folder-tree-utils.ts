import { FOLDER_TREE_LIMITS, type FolderTreeNode } from '@nodus/contracts';

/**
 * Чистые операции редактирования дерева папок типа проекта (#468 п.1–2).
 * Используются конструктором дерева и покрыты unit-тестами.
 */

/** Генерирует устойчивый идентификатор узла дерева (`ft_<8 символов>`). */
export function newFolderTreeNodeId(random: () => number = Math.random): string {
  let id = 'ft_';
  for (let i = 0; i < 8; i += 1) id += Math.floor(random() * 36).toString(36);
  return id;
}

/** Глубина узла в дереве (корень = 1). */
export function treeNodeDepth(tree: readonly FolderTreeNode[], id: string): number {
  const byId = new Map(tree.map((n) => [n.id, n] as const));
  let depth = 1;
  let curr = byId.get(id);
  while (curr?.parentId && depth <= FOLDER_TREE_LIMITS.depth + 2) {
    depth += 1;
    curr = byId.get(curr.parentId);
  }
  return depth;
}

/** Максимальная высота поддерева узла (лист = 1). */
export function treeSubtreeHeight(tree: readonly FolderTreeNode[], id: string): number {
  const children = tree.filter((n) => n.parentId === id);
  if (children.length === 0) return 1;
  return 1 + Math.max(...children.map((c) => treeSubtreeHeight(tree, c.id)));
}

/** Проверяет, является ли `candidateId` потомком `ancestorId`. */
export function isTreeDescendant(
  tree: readonly FolderTreeNode[],
  candidateId: string,
  ancestorId: string,
): boolean {
  const byId = new Map(tree.map((n) => [n.id, n] as const));
  let curr = byId.get(candidateId);
  let steps = 0;
  while (curr?.parentId && steps <= FOLDER_TREE_LIMITS.nodes) {
    if (curr.parentId === ancestorId) return true;
    curr = byId.get(curr.parentId);
    steps += 1;
  }
  return false;
}

/** Добавляет новый узел выбранного типа папки в корень или внутрь родителя. */
export function addFolderTreeNode(
  tree: readonly FolderTreeNode[],
  params: { parentId: string | null; kindId: string; defaultName: string },
): { tree: FolderTreeNode[]; created: FolderTreeNode } | null {
  if (tree.length >= FOLDER_TREE_LIMITS.nodes) return null;
  const parentDepth = params.parentId ? treeNodeDepth(tree, params.parentId) : 0;
  if (parentDepth + 1 > FOLDER_TREE_LIMITS.depth) return null;

  const siblings = tree.filter((n) => n.parentId === params.parentId);
  const created: FolderTreeNode = {
    id: newFolderTreeNodeId(),
    parentId: params.parentId,
    kindId: params.kindId,
    name: params.defaultName,
    mode: 'checkbox',
    presetFields: {},
    sortOrder: siblings.length,
  };
  return { tree: [...tree, created], created };
}

/** Переносит узел (вместе с поддеревом) к новому родителю (`null` — корень). */
export function moveFolderTreeNode(
  tree: readonly FolderTreeNode[],
  nodeId: string,
  targetParentId: string | null,
): FolderTreeNode[] {
  const node = tree.find((n) => n.id === nodeId);
  if (!node || node.parentId === targetParentId) return [...tree];
  if (targetParentId === nodeId) return [...tree];
  if (targetParentId && isTreeDescendant(tree, targetParentId, nodeId)) return [...tree];

  const targetDepth = targetParentId ? treeNodeDepth(tree, targetParentId) : 0;
  const height = treeSubtreeHeight(tree, nodeId);
  if (targetDepth + height > FOLDER_TREE_LIMITS.depth) return [...tree];

  const targetSiblings = tree.filter((n) => n.parentId === targetParentId && n.id !== nodeId);
  return tree.map((n) =>
    n.id === nodeId ? { ...n, parentId: targetParentId, sortOrder: targetSiblings.length } : n,
  );
}

/**
 * Переносит узел относительно целевой строки дерева (`before` / `inside` / `after`)
 * с перенумерацией `sortOrder` братьев, чтобы вложенный узел сразу отображался на месте.
 */
export function moveFolderTreeNodeRelative(
  tree: readonly FolderTreeNode[],
  nodeId: string,
  targetId: string,
  placement: 'before' | 'inside' | 'after',
): FolderTreeNode[] {
  if (nodeId === targetId) return [...tree];
  const node = tree.find((n) => n.id === nodeId);
  const target = tree.find((n) => n.id === targetId);
  if (!node || !target) return [...tree];
  if (isTreeDescendant(tree, targetId, nodeId)) return [...tree];

  const nextParentId = placement === 'inside' ? target.id : target.parentId;
  const targetDepth = nextParentId ? treeNodeDepth(tree, nextParentId) : 0;
  const height = treeSubtreeHeight(tree, nodeId);
  if (targetDepth + height > FOLDER_TREE_LIMITS.depth) return [...tree];

  const siblings = tree
    .filter((n) => n.parentId === nextParentId && n.id !== nodeId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));

  const moved: FolderTreeNode = { ...node, parentId: nextParentId };
  if (placement === 'inside') {
    siblings.push(moved);
  } else {
    const idx = siblings.findIndex((s) => s.id === targetId);
    const insertAt = idx < 0 ? siblings.length : placement === 'before' ? idx : idx + 1;
    siblings.splice(insertAt, 0, moved);
  }

  const orderById = new Map(siblings.map((s, idx) => [s.id, idx] as const));
  return tree.map((n) => {
    if (n.id === nodeId) {
      return { ...n, parentId: nextParentId, sortOrder: orderById.get(n.id) ?? 0 };
    }
    const nextOrder = orderById.get(n.id);
    return nextOrder !== undefined ? { ...n, sortOrder: nextOrder } : n;
  });
}

/** Удаляет узел и всё его поддерево. */
export function removeFolderTreeNode(
  tree: readonly FolderTreeNode[],
  nodeId: string,
): FolderTreeNode[] {
  const toDrop = new Set<string>([nodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of tree) {
      if (node.parentId && toDrop.has(node.parentId) && !toDrop.has(node.id)) {
        toDrop.add(node.id);
        changed = true;
      }
    }
  }
  return tree.filter((n) => !toDrop.has(n.id));
}

/** Обновляет свойства одного узла дерева. */
export function patchFolderTreeNode(
  tree: readonly FolderTreeNode[],
  nodeId: string,
  patch: Partial<FolderTreeNode>,
): FolderTreeNode[] {
  return tree.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
}

/** Возвращает плоский упорядоченный список узлов с их глубиной (для рендера дерева). */
export function flattenFolderTree(
  tree: readonly FolderTreeNode[],
): { node: FolderTreeNode; depth: number }[] {
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of tree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }

  const out: { node: FolderTreeNode; depth: number }[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number): void => {
    for (const child of byParent.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      out.push({ node: child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
