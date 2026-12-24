import {
  allowedChildTreeNodes,
  ErrorCode,
  isTreePlacementAllowed,
  kindAllowedByType,
  type NodeKind,
  type ProjectFolderTree,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { NodeKindsRepository } from './project-node-kinds.repository.js';
import type { ProjectTypesRepository } from './project-types.repository.js';
import { isTreeNodeCompatibleWithFields } from './project-composition-plan.helpers.js';
import { nodeInvalid, type TreeNodeLike } from './project-structure.tree.js';

/**
 * Гарды структуры (#467, #556): вид папки для создания/смены (живой и
 * допустимый типу проекта), вид существующей папки (архивный допустим),
 * родитель и уникальность шифра. Вынесены из сервиса — I5.
 */

/** Живой и допустимый типу проекта вид: архивный — 409, чужой типу — 422.
 *  При `skipTypeKindCheck: true` (проект использует собственную копию `folderTree`)
 *  проверяется только активность вида без сверки с текущим `project_types.kindIds` (ADR-0065 п.9). */
export async function assertKindAlive(
  kinds: NodeKindsRepository,
  types: ProjectTypesRepository,
  tx: TransactionClient,
  typeId: string,
  kindId: string,
  opts?: { skipTypeKindCheck?: boolean },
): Promise<NodeKind> {
  // FOR SHARE: архивация вида ждёт коммита создания папки (и наоборот) —
  // папка не создастся с видом, заархивированным в ту же миллисекунду.
  const kind = await kinds.findActiveForShare(tx, kindId);
  if (!kind) {
    if (await kinds.findById(kindId, tx)) {
      throw new DomainException(ErrorCode.PROJECT_NODE_KIND_ARCHIVED, 'Node kind is archived', {
        kindId,
      });
    }
    throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node kind is not available', {
      kindId,
    });
  }
  if (!opts?.skipTypeKindCheck) {
    const type = await types.findById(typeId, tx);
    if (type && !kindAllowedByType(type.kindIds, kindId)) {
      throw new DomainException(
        ErrorCode.PROJECT_NODE_KIND_NOT_ALLOWED,
        'Node kind is not allowed for this project type',
        { kindId, typeId },
      );
    }
  }
  return kind;
}

/** Вид существующей папки: архивный допустим (папка живёт), удалённый — 422. */
export async function kindOf(
  kinds: NodeKindsRepository,
  tx: TransactionClient,
  kindId: string,
): Promise<NodeKind> {
  const kind = await kinds.findById(kindId, tx);
  if (kind) return kind;
  throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node kind is not available', {
    kindId,
  });
}

export function assertParent(
  tree: readonly TreeNodeLike[],
  parentId: string | null,
): TreeNodeLike | null {
  if (parentId === null) return null;
  const parent = tree.find((entry) => entry.id === parentId);
  if (!parent) throw nodeInvalid(parentId);
  return parent;
}

/**
 * Проверяет, можно ли удалить папку структуры (#467, #456): запрещено удаление
 * папки с дочерними узлами, привязанными задачами, строками реестров или живыми сообщениями чата.
 */
export async function assertNodeRemovable(
  deps: {
    hasChildren: boolean;
    hasTasks: boolean;
    hasChatMessages: () => Promise<boolean>;
    hasRegistryRows?: () => Promise<boolean>;
  },
  nodeId: string,
): Promise<void> {
  if (deps.hasChildren) {
    throw new DomainException(ErrorCode.PROJECT_NODE_NOT_EMPTY, 'Node has child nodes', { nodeId });
  }
  if (deps.hasTasks) {
    throw new DomainException(ErrorCode.PROJECT_NODE_NOT_EMPTY, 'Node has tasks', { nodeId });
  }
  if (deps.hasRegistryRows && (await deps.hasRegistryRows())) {
    throw new DomainException(ErrorCode.PROJECT_NODE_NOT_EMPTY, 'Node has registry rows', {
      nodeId,
    });
  }
  if (await deps.hasChatMessages()) {
    throw new DomainException(ErrorCode.PROJECT_NODE_NOT_EMPTY, 'Node has chat messages', {
      nodeId,
    });
  }
}

/**
 * Закон создания папок по дереву типа/проекта (#468 п.3):
 * - Если дерево не собрано (`null` или пусто) — прежний свободный порядок, возвращает `null`.
 * - Если родительская папка создана до появления дерева (`parent.treeNodeId === null`) —
 *   под ней действует прежний свободный порядок, возвращает `null`.
 * - Иначе папка обязана попасть в разрешённый узел дерева (либо явно переданный
 *   `requestedTreeNodeId`, либо единственный подходящий по `kindId`), иначе 422 `PROJECT_TREE_PLACEMENT_FORBIDDEN`.
 */
export function assertTreePlacement(
  folderTree: ProjectFolderTree | null,
  parent: { id: string; treeNodeId?: string | null } | null,
  kindId: string,
  requestedTreeNodeId?: string | null,
): string | null {
  if (!folderTree || folderTree.length === 0) return null;
  if (parent !== null && !parent.treeNodeId) return null;
  const parentTreeNodeId = parent?.treeNodeId ?? null;
  const allowed = allowedChildTreeNodes(folderTree, parentTreeNodeId);
  if (requestedTreeNodeId) {
    const match = allowed.find((n) => n.id === requestedTreeNodeId && n.kindId === kindId);
    if (!match) {
      throw new DomainException(
        ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
        'Folder placement is forbidden by project folder tree',
        { parentTreeNodeId, kindId, treeNodeId: requestedTreeNodeId },
      );
    }
    return match.id;
  }
  // Согласовано с `isTreePlacementAllowed`: без явного `requestedTreeNodeId` допускаем
  // автоматический выбор только при единственном разрешённом узле этого вида (SEC-2.4).
  const byKind = allowed.filter((n) => n.kindId === kindId);
  if (byKind.length !== 1) {
    throw new DomainException(
      ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
      'Folder placement is forbidden by project folder tree',
      { parentTreeNodeId, kindId },
    );
  }
  return byKind[0]!.id;
}

/**
 * Закон переноса папки по дереву проекта (#468 п.3, security-аудит):
 * - Пересортировка legacy-папки (`treeNodeId === null`) внутри того же родителя и перенос
 *   под legacy-родителя не блокируются.
 * - Любой перенос в корень или под tree-родителя проверяется по дереву папок (в том числе
 *   для legacy-папок при смене родителя) и привязывает папку к однозначно совместимому узлу.
 */
export function assertTreeMove(
  folderTree: ProjectFolderTree | null,
  node: {
    id: string;
    parentId: string | null;
    kindId: string;
    treeNodeId?: string | null;
    customFields?: unknown;
  },
  targetParent: { id: string; treeNodeId?: string | null } | null,
): string | null | undefined {
  if (!folderTree || folderTree.length === 0) return undefined;
  const targetParentId = targetParent?.id ?? null;
  if (!node.treeNodeId && node.parentId === targetParentId) return undefined;
  if (targetParent !== null && !targetParent.treeNodeId) return undefined;
  const parentTreeNodeId = targetParent?.treeNodeId ?? null;
  // Сначала проверяем точное совпадение узла (перенос внутри одного вида родителя).
  if (node.treeNodeId) {
    const exact = isTreePlacementAllowed({
      tree: folderTree,
      parentTreeNodeId,
      childTreeNodeId: node.treeNodeId,
      childKindId: node.kindId,
    });
    if (exact.ok) return exact.matchedNodeId;
  }
  // Иначе ищем разрешённый и совместимый с полями папки узел того же типа в новом месте.
  const allowed = allowedChildTreeNodes(folderTree, parentTreeNodeId);
  const candidates = allowed.filter((n) => n.kindId === node.kindId);
  const compatible = candidates.filter((n) => isTreeNodeCompatibleWithFields(n, node.customFields));
  if (compatible.length !== 1) {
    throw new DomainException(
      ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
      'Folder move target is forbidden by project folder tree',
      { nodeId: node.id, parentTreeNodeId, kindId: node.kindId },
    );
  }
  return compatible[0]!.id;
}

/**
 * Проверяет всё поддерево потомков папки при смене её `treeNodeId` (перенос в другую ветку
 * или смена вида папки, #468 п.3 / security-аудит).
 * Возвращает список обновлений `treeNodeId` потомков, если все потомки допустимы;
 * иначе выбрасывает `PROJECT_TREE_PLACEMENT_FORBIDDEN`.
 */
export function planSubtreeTreeNodeUpdates(
  folderTree: ProjectFolderTree | null,
  allNodes: readonly {
    id: string;
    parentId: string | null;
    kindId: string;
    treeNodeId?: string | null;
    customFields?: unknown;
  }[],
  rootNodeId: string,
  nextRootTreeNodeId: string | null,
): { id: string; treeNodeId: string }[] {
  if (!folderTree || folderTree.length === 0 || !nextRootTreeNodeId) return [];
  const childrenMap = new Map<
    string | null,
    {
      id: string;
      parentId: string | null;
      kindId: string;
      treeNodeId?: string | null;
      customFields?: unknown;
    }[]
  >();
  for (const n of allNodes) {
    const list = childrenMap.get(n.parentId) ?? [];
    list.push(n);
    childrenMap.set(n.parentId, list);
  }

  const updates: { id: string; treeNodeId: string }[] = [];
  const visited = new Set<string>([rootNodeId]);

  const walk = (parentId: string, parentTreeNodeId: string): void => {
    const allowed = allowedChildTreeNodes(folderTree, parentTreeNodeId);
    for (const child of childrenMap.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const exact = child.treeNodeId
        ? allowed.find((n) => n.id === child.treeNodeId && n.kindId === child.kindId)
        : undefined;
      let matched = exact;
      if (!matched) {
        const compatible = allowed
          .filter((n) => n.kindId === child.kindId)
          .filter((n) => isTreeNodeCompatibleWithFields(n, child.customFields));
        if (compatible.length === 1) matched = compatible[0];
      }
      if (!matched) {
        throw new DomainException(
          ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
          'Child folder is forbidden in the new branch of project folder tree',
          { nodeId: child.id, parentTreeNodeId, kindId: child.kindId },
        );
      }
      if (matched.id !== child.treeNodeId) {
        updates.push({ id: child.id, treeNodeId: matched.id });
      }
      walk(child.id, matched.id);
    }
  };

  walk(rootNodeId, nextRootTreeNodeId);
  return updates;
}
