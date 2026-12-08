import {
  ErrorCode,
  NODE_LIMITS,
  type CustomFieldValues,
  type FolderTreeNode,
  type ProjectCompositionFolderItem,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { ProjectNodeRow } from './project-nodes.repository.js';

/** Нормализует имя папки для сравнения при дедупликации повторного запуска. */
export function normName(value: string): string {
  return value.trim().toLowerCase();
}

/** Ищет уже существующую папку проекта в том же месте для дедупликации (#468 п.8). */
export function findExistingMatch(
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
export function existingDepth(
  byId: ReadonlyMap<string, ProjectNodeRow>,
  nodeId: string | null,
): number {
  let depth = 0;
  let curr = nodeId ? byId.get(nodeId) : undefined;
  while (curr && depth <= NODE_LIMITS.depth + 2) {
    depth += 1;
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return depth;
}

/** Топологически сортирует пользовательские папки: сначала без `parentTempId`, затем дети. */
export function topoSortFolders(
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

/**
 * Собирает эффективные значения атрибутов папки:
 * пользовательский ввод (строка), затем неизменяемые пресеты узла дерева (`presetFields`)
 * поверх ввода (защита от подмены настроек админа) и значение `optionId` для `list_values`.
 */
export function mergeFolderFields(
  treeNode: FolderTreeNode,
  inputFields?: CustomFieldValues,
  optionId?: string | null,
): CustomFieldValues {
  const merged: CustomFieldValues = {
    ...(inputFields ?? {}),
    ...(treeNode.presetFields ?? {}),
  };
  if (optionId && treeNode.listFieldId) {
    merged[treeNode.listFieldId] = optionId;
  }
  return merged;
}

/** Проверяет ограничение `allowedOptionIds` узла `list_values` на сервере (security-аудит). */
export function assertAllowedOption(
  treeNode: FolderTreeNode,
  optionId: string | null,
  inputFields: CustomFieldValues | undefined,
  folderName: string,
): void {
  if (treeNode.mode !== 'list_values' || !treeNode.allowedOptionIds?.length) return;
  const allowed = new Set(treeNode.allowedOptionIds);
  const rawFieldOpt =
    treeNode.listFieldId && typeof inputFields?.[treeNode.listFieldId] === 'string'
      ? (inputFields[treeNode.listFieldId] as string)
      : null;
  const effectiveOpt = optionId ?? rawFieldOpt;
  if (!effectiveOpt || !allowed.has(effectiveOpt)) {
    throw new DomainException(
      ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
      'List option is not allowed for this folder tree node',
      { treeNodeId: treeNode.id, optionId: effectiveOpt, folderName },
    );
  }
}
