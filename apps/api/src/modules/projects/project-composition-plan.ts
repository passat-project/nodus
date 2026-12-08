import {
  ErrorCode,
  NODE_LIMITS,
  type CustomFieldValues,
  type FolderTreeNode,
  type ProjectCompositionFolderItem,
  type ProjectFolderTree,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { ProjectNodeRow } from './project-nodes.repository.js';
import { assertTreePlacement } from './project-structure.guards.js';

/**
 * Чистый планировщик создания папок по дереву проекта (#468 п.6–8).
 *
 * Решает четыре задачи ДО обращения к БД на запись:
 * 1. Топологический порядок элементов `input.folders` (родители раньше детей).
 * 2. Автоматическое разворачивание дочерних и корневых узлов с режимом `always`.
 * 3. Дедупликация при повторном запуске: папка в том же `(parentId, treeNodeId)` с тем же
 *    `optionId` (значение `listFieldId`) или тем же нормализованным именем помечается как
 *    уже существующая и повторно не создаётся.
 * 4. Предварительная проверка лимитов `NODE_LIMITS` (всего ≤ 1000, детей ≤ 100, глубина ≤ 10)
 *    с точными числами до создания первой папки.
 */

/** Один элемент исполнения в плане состава папок. */
export interface PlannedCompositionFolder {
  /** Временный ключ элемента (клиентский или сгенерированный для `always`). */
  tempId: string;
  /** Ссылка на существующего родителя в БД (или `null` для корня). */
  parentNodeId: string | null;
  /** Ссылка на временный ключ родителя из этого же плана (если родитель новый). */
  parentTempId: string | null;
  /** Узел дерева папок проекта. */
  treeNode: FolderTreeNode;
  /** Тип папки (`node_kinds.id`). */
  kindId: string;
  /** Имя папки для создания (непустое). */
  name: string;
  /** Значение атрибута-списка (для `list_values`). */
  optionId: string | null;
  /** Объединённые значения атрибутов (пресеты узла + ввод строки + `optionId`). */
  customFields: CustomFieldValues;
  /** Если папка уже существует в проекте — её id (не создаётся повторно). */
  existingNodeId: string | null;
  /** Глубина папки в дереве (корень = 1). */
  depth: number;
}

/** Итоговый план создания состава папок. */
export interface CompositionPlan {
  /** Упорядоченный список элементов (родители всегда перед детьми). */
  items: PlannedCompositionFolder[];
  /** Количество реально создаваемых папок (без уже существующих). */
  toCreateCount: number;
  /** Количество пропущенных (уже существующих) папок. */
  skippedExistingCount: number;
}

/** Нормализует имя папки для сравнения при дедупликации повторного запуска. */
function normName(value: string): string {
  return value.trim().toLowerCase();
}

/** Ищет уже существующую папку проекта в том же месте для дедупликации (#468 п.8). */
function findExistingMatch(
  existing: readonly ProjectNodeRow[],
  parentId: string | null,
  treeNode: FolderTreeNode,
  name: string,
  optionId: string | null,
): ProjectNodeRow | undefined {
  const candidates = existing.filter(
    (node) => node.parentId === parentId && node.treeNodeId === treeNode.id,
  );
  if (candidates.length === 0) return undefined;
  if (treeNode.mode === 'list_values' && optionId && treeNode.listFieldId) {
    const byOption = candidates.find((node) => {
      const cf = node.customFields as Record<string, unknown> | null;
      return cf?.[treeNode.listFieldId!] === optionId;
    });
    if (byOption) return byOption;
  }
  const targetName = normName(name);
  return candidates.find((node) => normName(node.name) === targetName);
}

/** Вычисляет глубину существующей папки проекта (корень = 1). */
function existingDepth(byId: ReadonlyMap<string, ProjectNodeRow>, nodeId: string | null): number {
  let depth = 0;
  let curr = nodeId ? byId.get(nodeId) : undefined;
  while (curr && depth <= NODE_LIMITS.depth + 2) {
    depth += 1;
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return depth;
}

/** Топологически сортирует пользовательские папки: сначала без `parentTempId`, затем дети. */
function topoSortFolders(
  folders: readonly ProjectCompositionFolderItem[],
): ProjectCompositionFolderItem[] {
  const byTempId = new Map(folders.map((f) => [f.tempId, f] as const));
  const result: ProjectCompositionFolderItem[] = [];
  const state = new Map<string, number>();

  const visit = (item: ProjectCompositionFolderItem): void => {
    const s = state.get(item.tempId) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      throw new DomainException(ErrorCode.PROJECT_NODE_CYCLE, 'Cycle in composition folders', {
        tempId: item.tempId,
      });
    }
    state.set(item.tempId, 1);
    if (item.parentTempId) {
      const parent = byTempId.get(item.parentTempId);
      if (!parent) {
        throw new DomainException(
          ErrorCode.PROJECT_NODE_INVALID,
          'Parent temporary folder not found',
          { tempId: item.tempId, parentTempId: item.parentTempId },
        );
      }
      visit(parent);
    }
    state.set(item.tempId, 2);
    result.push(item);
  };

  for (const folder of folders) visit(folder);
  return result;
}

/** Собирает эффективные значения атрибутов папки из пресетов узла, строки ввода и `optionId`. */
function mergeFolderFields(
  treeNode: FolderTreeNode,
  inputFields?: CustomFieldValues,
  optionId?: string | null,
): CustomFieldValues {
  const merged: CustomFieldValues = {
    ...(treeNode.presetFields ?? {}),
    ...(inputFields ?? {}),
  };
  if (optionId && treeNode.listFieldId) {
    merged[treeNode.listFieldId] = optionId;
  }
  return merged;
}

/**
 * Строит полный план создания состава папок с дедупликацией, авто-разворотом узлов `always`
 * и предварительной проверкой всех лимитов `NODE_LIMITS` до записи в БД.
 */
export function buildCompositionPlan(params: {
  folderTree: ProjectFolderTree;
  existingNodes: readonly ProjectNodeRow[];
  inputFolders: readonly ProjectCompositionFolderItem[];
  /** Включать ли недостающие корневые узлы `always` (true при создании проекта / запуске в корне). */
  includeRootAlways?: boolean;
}): CompositionPlan {
  const { folderTree, existingNodes, inputFolders, includeRootAlways = false } = params;
  const treeById = new Map(folderTree.map((n) => [n.id, n] as const));
  const existingById = new Map(existingNodes.map((n) => [n.id, n] as const));
  const plannedByTempId = new Map<string, PlannedCompositionFolder>();
  const items: PlannedCompositionFolder[] = [];
  const sorted = topoSortFolders(inputFolders);

  const registerPlanned = (entry: PlannedCompositionFolder): void => {
    plannedByTempId.set(entry.tempId, entry);
    items.push(entry);
  };

  for (const raw of sorted) {
    const treeNode = treeById.get(raw.treeNodeId);
    if (!treeNode) {
      throw new DomainException(
        ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
        'Folder tree node does not exist in project tree',
        { treeNodeId: raw.treeNodeId, folderName: raw.name ?? '' },
      );
    }

    let parentNodeId: string | null = null;
    let parentTempId: string | null = null;
    let parentTreeNodeId: string | null = null;
    let depth = 1;

    if (raw.parentTempId) {
      const parentPlan = plannedByTempId.get(raw.parentTempId)!;
      if (parentPlan.existingNodeId) {
        parentNodeId = parentPlan.existingNodeId;
        parentTempId = null;
      } else {
        parentTempId = parentPlan.tempId;
      }
      parentTreeNodeId = parentPlan.treeNode.id;
      depth = parentPlan.depth + 1;
    } else if (raw.parentNodeId) {
      const existingParent = existingById.get(raw.parentNodeId);
      if (!existingParent) {
        throw new DomainException(
          ErrorCode.PROJECT_NODE_INVALID,
          'Parent folder does not belong to this project',
          { parentNodeId: raw.parentNodeId, folderName: raw.name ?? treeNode.name },
        );
      }
      parentNodeId = existingParent.id;
      parentTreeNodeId = existingParent.treeNodeId ?? null;
      depth = existingDepth(existingById, existingParent.id) + 1;
    }

    assertTreePlacement(
      folderTree,
      parentTreeNodeId !== null
        ? { id: parentNodeId ?? parentTempId ?? '', treeNodeId: parentTreeNodeId }
        : null,
      raw.kindId,
      treeNode.id,
    );

    const effectiveName = raw.name?.trim() || treeNode.name;
    const optionId = raw.optionId ?? null;
    const match =
      parentTempId === null
        ? findExistingMatch(existingNodes, parentNodeId, treeNode, effectiveName, optionId)
        : undefined;

    registerPlanned({
      tempId: raw.tempId,
      parentNodeId,
      parentTempId,
      treeNode,
      kindId: raw.kindId,
      name: effectiveName,
      optionId,
      customFields: mergeFolderFields(treeNode, raw.customFields, optionId),
      existingNodeId: match?.id ?? null,
      depth,
    });
  }

  // Автоматически добавляем недостающие узлы с режимом `always` (корневые и дочерние).
  let alwaysSeq = 0;
  const ensureAlwaysChildren = (
    parentNodeId: string | null,
    parentTempId: string | null,
    parentTreeNodeId: string | null,
    parentDepth: number,
  ): void => {
    const alwaysNodes = folderTree.filter(
      (n) => n.parentId === parentTreeNodeId && n.mode === 'always',
    );
    for (const childTreeNode of alwaysNodes) {
      const alreadyPlanned = items.some(
        (it) =>
          it.treeNode.id === childTreeNode.id &&
          it.parentNodeId === parentNodeId &&
          it.parentTempId === parentTempId,
      );
      if (alreadyPlanned) continue;

      const match =
        parentTempId === null
          ? findExistingMatch(existingNodes, parentNodeId, childTreeNode, childTreeNode.name, null)
          : undefined;
      alwaysSeq += 1;
      const tempId = `__always_${alwaysSeq}`;
      const entry: PlannedCompositionFolder = {
        tempId,
        parentNodeId,
        parentTempId,
        treeNode: childTreeNode,
        kindId: childTreeNode.kindId,
        name: childTreeNode.name,
        optionId: null,
        customFields: mergeFolderFields(childTreeNode),
        existingNodeId: match?.id ?? null,
        depth: parentDepth + 1,
      };
      registerPlanned(entry);
      ensureAlwaysChildren(match?.id ?? null, match ? null : tempId, childTreeNode.id, entry.depth);
    }
  };

  if (includeRootAlways) {
    ensureAlwaysChildren(null, null, null, 0);
  }
  // Для каждой запланированной папки гарантируем её дочерние `always`-узлы.
  for (const item of [...items]) {
    ensureAlwaysChildren(
      item.existingNodeId,
      item.existingNodeId ? null : item.tempId,
      item.treeNode.id,
      item.depth,
    );
  }

  // Предварительная проверка лимитов NODE_LIMITS ДО создания первой папки (#468 «Правила»).
  const toCreate = items.filter((it) => it.existingNodeId === null);
  if (existingNodes.length + toCreate.length > NODE_LIMITS.nodesPerProject) {
    throw new DomainException(ErrorCode.PROJECT_NODE_LIMIT_REACHED, 'Project node limit exceeded', {
      kind: 'nodes_per_project',
      limit: NODE_LIMITS.nodesPerProject,
      current: existingNodes.length,
      requested: toCreate.length,
    });
  }

  const childrenCount = new Map<string, number>();
  for (const node of existingNodes) {
    const key = `db:${node.parentId ?? 'root'}`;
    childrenCount.set(key, (childrenCount.get(key) ?? 0) + 1);
  }
  for (const item of toCreate) {
    if (item.depth > NODE_LIMITS.depth) {
      throw new DomainException(
        ErrorCode.PROJECT_NODE_LIMIT_REACHED,
        'Project depth limit exceeded',
        {
          kind: 'depth',
          limit: NODE_LIMITS.depth,
          current: item.depth,
          folderName: item.name,
        },
      );
    }
    const parentKey = item.parentTempId
      ? `tmp:${item.parentTempId}`
      : `db:${item.parentNodeId ?? 'root'}`;
    const nextCount = (childrenCount.get(parentKey) ?? 0) + 1;
    if (nextCount > NODE_LIMITS.childrenPerParent) {
      throw new DomainException(
        ErrorCode.PROJECT_NODE_LIMIT_REACHED,
        'Project children per parent limit exceeded',
        {
          kind: 'children_per_parent',
          limit: NODE_LIMITS.childrenPerParent,
          current: nextCount,
          folderName: item.name,
        },
      );
    }
    childrenCount.set(parentKey, nextCount);
  }

  return {
    items,
    toCreateCount: toCreate.length,
    skippedExistingCount: items.length - toCreate.length,
  };
}
