import type { KbTreeItem } from '@nodus/contracts';

/** Узел иерархического дерева базы знаний с отсортированными дочерними элементами. */
export interface KbTreeBranch {
  item: KbTreeItem;
  depth: number;
  children: KbTreeBranch[];
}

/**
 * Строит иерархическое дерево из плоского списка узлов `KbTreeItem[]`.
 * Порядок сиблингов задаётся `sortOrder ASC`, затем алфавитно по заголовку.
 */
export function buildKbTree(items: readonly KbTreeItem[]): KbTreeBranch[] {
  const byParent = new Map<string | null, KbTreeItem[]>();
  const existingIds = new Set(items.map((item) => item.id));

  for (const item of items) {
    const parentKey = item.parentId && existingIds.has(item.parentId) ? item.parentId : null;
    const bucket = byParent.get(parentKey) ?? [];
    bucket.push(item);
    byParent.set(parentKey, bucket);
  }

  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'ru'));
  }

  const visited = new Set<string>();
  const build = (parentId: string | null, depth: number): KbTreeBranch[] => {
    const children = byParent.get(parentId) ?? [];
    const branches: KbTreeBranch[] = [];
    for (const item of children) {
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      branches.push({
        item,
        depth,
        children: build(item.id, depth + 1),
      });
    }
    return branches;
  };

  return build(null, 0);
}

/**
 * Находит первую подходящую статью для автоматического открытия в базе знаний:
 * приоритет — закреплённая статья, затем первая опубликованная статья в порядке обхода дерева.
 */
export function pickDefaultKbPageId(items: readonly KbTreeItem[]): string | null {
  const activePages = items.filter((item) => item.kind === 'page' && item.status !== 'archived');
  if (activePages.length === 0) return null;

  const pinned = activePages.find((item) => item.isPinned);
  if (pinned) return pinned.id;

  const branches = buildKbTree(items);
  const stack = [...branches];
  while (stack.length > 0) {
    const current = stack.shift()!;
    if (current.item.kind === 'page' && current.item.status !== 'archived') {
      return current.item.id;
    }
    stack.unshift(...current.children);
  }
  return activePages[0]?.id ?? null;
}

/** Собирает ID всех предков указанного узла, чтобы автоматически раскрыть его ветку в дереве. */
export function collectKbAncestorIds(
  items: readonly KbTreeItem[],
  targetId: string | null,
): string[] {
  if (!targetId) return [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const ancestors: string[] = [];
  const visited = new Set<string>([targetId]);
  let current = byId.get(targetId);
  while (current?.parentId) {
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    ancestors.push(current.parentId);
    current = byId.get(current.parentId);
  }
  return ancestors;
}
