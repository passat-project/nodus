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

/**
 * Оставляет в дереве только записи, подходящие под активные фильтры (черновики / закреплённые),
 * вместе с их родительскими папками для сохранения контекста иерархии.
 */
export function filterKbTreeItems(
  items: readonly KbTreeItem[],
  opts: { draftsOnly: boolean; pinnedOnly: boolean },
): readonly KbTreeItem[] {
  if (!opts.draftsOnly && !opts.pinnedOnly) return items;
  const keepIds = new Set<string>();
  for (const item of items) {
    const matchDraft = !opts.draftsOnly || item.status === 'draft';
    const matchPin = !opts.pinnedOnly || item.isPinned;
    if (matchDraft && matchPin) {
      keepIds.add(item.id);
      for (const ancestorId of collectKbAncestorIds(items, item.id)) {
        keepIds.add(ancestorId);
      }
    }
  }
  return items.filter((item) => keepIds.has(item.id));
}

/** Границы и дефолты ширины левой панели дерева базы знаний в пикселях. */
export const KB_TREE_MIN_WIDTH = 200;
export const KB_TREE_MAX_WIDTH = 460;
export const KB_TREE_DEFAULT_WIDTH = 272;
export const KB_TREE_EMBEDDED_WIDTH = 240;

/** Ключ хранения пользовательской ширины дерева БЗ в `localStorage`. */
function kbTreeWidthStorageKey(embedded: boolean): string {
  return embedded ? 'nodus-kb-tree-width-embedded-v1' : 'nodus-kb-tree-width-v1';
}

/** Зажимает ширину панели дерева в допустимый диапазон `[KB_TREE_MIN_WIDTH, KB_TREE_MAX_WIDTH]`. */
export function clampKbTreeWidth(width: number): number {
  return Math.min(Math.max(Math.round(width), KB_TREE_MIN_WIDTH), KB_TREE_MAX_WIDTH);
}

/** Читает сохранённую ширину левой панели дерева БЗ из `localStorage` (с откатом на дефолт). */
export function readKbTreeWidth(embedded: boolean): number {
  const fallback = embedded ? KB_TREE_EMBEDDED_WIDTH : KB_TREE_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(kbTreeWidthStorageKey(embedded));
    const parsed = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(parsed) ? clampKbTreeWidth(parsed) : fallback;
  } catch {
    return fallback;
  }
}

/** Сохраняет выбранную пользователем ширину левой панели дерева БЗ в `localStorage`. */
export function writeKbTreeWidth(embedded: boolean, width: number): void {
  try {
    window.localStorage.setItem(kbTreeWidthStorageKey(embedded), String(clampKbTreeWidth(width)));
  } catch {
    // Игнорируем отказ хранилища в приватном режиме или jsdom.
  }
}

/** Находит первую неархивную статью внутри указанной папки (при переходе по прямой ссылке на папку). */
export function pickFirstKbPageInFolder(
  items: readonly KbTreeItem[],
  folderId: string,
): string | null {
  const branches = buildKbTree(items);
  const findBranch = (list: readonly KbTreeBranch[]): KbTreeBranch | null => {
    for (const node of list) {
      if (node.item.id === folderId) return node;
      const found = findBranch(node.children);
      if (found) return found;
    }
    return null;
  };
  const root = findBranch(branches);
  if (!root) return null;
  const stack = [...root.children];
  while (stack.length > 0) {
    const current = stack.shift()!;
    if (current.item.kind === 'page' && current.item.status !== 'archived') {
      return current.item.id;
    }
    stack.unshift(...current.children);
  }
  return null;
}
