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
import {
  assertAllowedOption,
  existingDepth,
  findExistingMatch,
  mergeFolderFields,
  topoSortFolders,
} from './project-composition-plan.helpers.js';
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
  const plannedKeys = new Set<string>();
  const items: PlannedCompositionFolder[] = [];
  const sorted = topoSortFolders(inputFolders);
  let toCreateCount = 0;

  /** Проверяет лимиты узлов на проект и глубины в режиме fail-fast (защита от DoS). */
  const checkLimitsIncremental = (entry: PlannedCompositionFolder): void => {
    if (entry.existingNodeId !== null) return;
    toCreateCount += 1;
    if (existingNodes.length + toCreateCount > NODE_LIMITS.nodesPerProject) {
      throw new DomainException(
        ErrorCode.PROJECT_NODE_LIMIT_REACHED,
        'Project node limit exceeded',
        {
          kind: 'nodes_per_project',
          limit: NODE_LIMITS.nodesPerProject,
          current: existingNodes.length,
          requested: toCreateCount,
        },
      );
    }
    if (entry.depth > NODE_LIMITS.depth) {
      throw new DomainException(
        ErrorCode.PROJECT_NODE_LIMIT_REACHED,
        'Project depth limit exceeded',
        {
          kind: 'depth',
          limit: NODE_LIMITS.depth,
          current: entry.depth,
          folderName: entry.name,
        },
      );
    }
  };

  const registerPlanned = (entry: PlannedCompositionFolder): void => {
    checkLimitsIncremental(entry);
    plannedByTempId.set(entry.tempId, entry);
    plannedKeys.add(`${entry.parentNodeId ?? ''}|${entry.parentTempId ?? ''}|${entry.treeNode.id}`);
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
    let parentForGuard: { id: string; treeNodeId?: string | null } | null = null;
    let depth = 1;

    if (raw.parentTempId) {
      const parentPlan = plannedByTempId.get(raw.parentTempId)!;
      if (parentPlan.existingNodeId) {
        parentNodeId = parentPlan.existingNodeId;
        parentTempId = null;
      } else {
        parentTempId = parentPlan.tempId;
      }
      parentForGuard = {
        id: parentNodeId ?? parentTempId ?? '',
        treeNodeId: parentPlan.treeNode.id,
      };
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
      if (!existingParent.treeNodeId) {
        throw new DomainException(
          ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
          'Cannot place tree composition folder under a legacy folder without treeNodeId',
          { parentNodeId: existingParent.id, folderName: raw.name?.trim() || treeNode.name },
        );
      }
      parentNodeId = existingParent.id;
      parentForGuard = existingParent;
      depth = existingDepth(existingById, existingParent.id) + 1;
    }

    const effectiveName = raw.name?.trim() || treeNode.name;
    try {
      assertTreePlacement(folderTree, parentForGuard, raw.kindId, treeNode.id);
    } catch (err) {
      if (err instanceof DomainException) {
        throw new DomainException(
          err.code,
          err.message,
          { ...(err.details ?? {}), folderName: effectiveName },
          err.httpStatus,
        );
      }
      throw err;
    }

    const optionId = raw.optionId ?? null;
    assertAllowedOption(treeNode, optionId, raw.customFields, effectiveName);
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

  // Индекс дочерних `always`-узлов по `parentId` (O(1) выборка вместо повторного filter).
  const alwaysByParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    if (node.mode !== 'always') continue;
    const list = alwaysByParent.get(node.parentId) ?? [];
    list.push(node);
    alwaysByParent.set(node.parentId, list);
  }

  // Автоматически добавляем недостающие узлы с режимом `always` (корневые и дочерние).
  let alwaysSeq = 0;
  const nextAlwaysTempId = (): string => {
    let candidate: string;
    do {
      alwaysSeq += 1;
      candidate = `__always_${alwaysSeq}`;
    } while (plannedByTempId.has(candidate));
    return candidate;
  };

  const ensureAlwaysChildren = (
    parentNodeId: string | null,
    parentTempId: string | null,
    parentTreeNodeId: string | null,
    parentDepth: number,
    visitedTreeNodeIds: ReadonlySet<string>,
  ): void => {
    if (parentDepth >= NODE_LIMITS.depth) return;
    const alwaysNodes = alwaysByParent.get(parentTreeNodeId) ?? [];
    for (const childTreeNode of alwaysNodes) {
      if (visitedTreeNodeIds.has(childTreeNode.id)) continue;
      const key = `${parentNodeId ?? ''}|${parentTempId ?? ''}|${childTreeNode.id}`;
      if (plannedKeys.has(key)) continue;

      const match =
        parentTempId === null
          ? findExistingMatch(existingNodes, parentNodeId, childTreeNode, childTreeNode.name, null)
          : undefined;
      const tempId = nextAlwaysTempId();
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
      const nextVisited = new Set(visitedTreeNodeIds);
      nextVisited.add(childTreeNode.id);
      ensureAlwaysChildren(
        match?.id ?? null,
        match ? null : tempId,
        childTreeNode.id,
        entry.depth,
        nextVisited,
      );
    }
  };

  if (includeRootAlways) {
    ensureAlwaysChildren(null, null, null, 0, new Set());
  }
  // Для каждой запланированной папки гарантируем её дочерние `always`-узлы.
  for (const item of [...items]) {
    ensureAlwaysChildren(
      item.existingNodeId,
      item.existingNodeId ? null : item.tempId,
      item.treeNode.id,
      item.depth,
      new Set([item.treeNode.id]),
    );
  }

  // Предварительная проверка лимита детей у одного родителя ДО создания первой папки.
  const toCreate = items.filter((it) => it.existingNodeId === null);
  const childrenCount = new Map<string, number>();
  for (const node of existingNodes) {
    const key = `db:${node.parentId ?? 'root'}`;
    childrenCount.set(key, (childrenCount.get(key) ?? 0) + 1);
  }
  for (const item of toCreate) {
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
