import {
  ErrorCode,
  isProjectFolderNodeElement,
  isProjectFolderTreePreviewElement,
  isProjectStarterWorksElement,
  NODE_LIMITS,
  sameCustomFieldValue,
  type CustomFieldValue,
  type CustomFieldValues,
  type FolderTreeNode,
  type ProjectCompositionFolderItem,
  type ProjectCompositionInput,
  type ProjectFolderTree,
  type ProjectTypeForm,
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
  if (treeNode.mode === 'list_values' && optionId && treeNode.listFieldId) {
    merged[treeNode.listFieldId] = optionId;
  }
  return merged;
}

/** Проверяет ограничение `allowedOptionIds` узла `list_values` на сервере (security-аудит). */
export function assertAllowedOption(
  treeNode: FolderTreeNode,
  optionId: string | null,
  inputFields: Record<string, unknown> | undefined,
  folderName: string,
): void {
  if (treeNode.mode !== 'list_values' || treeNode.allowedOptionIds == null) return;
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

/** Проверяет, что предзаданные поля (`presetFields`) узла дерева не изменены и не очищены. */
export function assertPresetFieldsUnchanged(
  treeNode: FolderTreeNode,
  values: Record<string, unknown> | undefined,
  folderName: string,
): void {
  const presets = treeNode.presetFields;
  if (!presets) return;
  for (const [fieldId, expected] of Object.entries(presets)) {
    const actual = values?.[fieldId];
    if (
      actual === undefined ||
      !sameCustomFieldValue(actual as CustomFieldValue | null, expected)
    ) {
      throw new DomainException(
        ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
        'Preset fields of folder tree node cannot be changed',
        { treeNodeId: treeNode.id, fieldId, folderName },
      );
    }
  }
}

/** Проверяет совместимость фактических полей папки с пресетами и `allowedOptionIds` узла дерева. */
export function isTreeNodeCompatibleWithFields(
  treeNode: FolderTreeNode,
  rawFields: unknown,
): boolean {
  const values =
    rawFields !== null && typeof rawFields === 'object'
      ? (rawFields as Record<string, unknown>)
      : {};
  const presets = treeNode.presetFields;
  if (presets) {
    for (const [fieldId, expected] of Object.entries(presets)) {
      const actual = values[fieldId];
      if (
        actual === undefined ||
        !sameCustomFieldValue(actual as CustomFieldValue | null, expected)
      ) {
        return false;
      }
    }
  }
  if (treeNode.mode === 'list_values' && treeNode.allowedOptionIds != null) {
    const allowed = new Set(treeNode.allowedOptionIds);
    const opt =
      treeNode.listFieldId && typeof values[treeNode.listFieldId] === 'string'
        ? (values[treeNode.listFieldId] as string)
        : null;
    if (!opt || !allowed.has(opt)) return false;
  }
  return true;
}

/**
 * Проверяет на сервере границы ввода `composition` при `POST /api/v1/projects` (I8, #468):
 * - `workOverrides` разрешены только если в форме создания типа есть блок `starter_works`;
 * - `folders` разрешены только если в форме есть `folder_node`, `folder_tree_preview` или `starter_works`
 *   (в последнем случае нужны `always`-папки для привязки `workOverrides` по `folderTempId`);
 * - без `folder_tree_preview` принимаются строго `always`-узлы и узлы, вынесенные в `folder_node`.
 */
export function assertCreateCompositionAllowed(
  effectiveForm: ProjectTypeForm,
  folderTree: ProjectFolderTree | null | undefined,
  composition: ProjectCompositionInput | undefined,
): void {
  if (!composition) return;
  const hasStarterWorks = effectiveForm.fields.some(isProjectStarterWorksElement);
  if ((composition.workOverrides?.length ?? 0) > 0 && !hasStarterWorks) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Starter works overrides are not enabled on project creation form',
    );
  }
  if (composition.folders.length === 0) return;

  const hasTreePreview = effectiveForm.fields.some(isProjectFolderTreePreviewElement);
  const exposedNodeIds = new Set(
    effectiveForm.fields.filter(isProjectFolderNodeElement).map((el) => el.treeNodeId),
  );
  if (!hasTreePreview && exposedNodeIds.size === 0 && !hasStarterWorks) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Project composition is not enabled on project creation form',
    );
  }
  if (!hasTreePreview) {
    const alwaysIds = new Set(
      (folderTree ?? []).filter((node) => node.mode === 'always').map((node) => node.id),
    );
    for (const folder of composition.folders) {
      if (!exposedNodeIds.has(folder.treeNodeId) && !alwaysIds.has(folder.treeNodeId)) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Folder tree node is not exposed on project creation form',
          { treeNodeId: folder.treeNodeId },
        );
      }
    }
  }
}

/**
 * Запрещает установку/снятие пользовательской формулы папки на защищённых полях узла дерева:
 * `presetFields` и `listFieldId` с ограничением `allowedOptionIds` (SEC-3.1).
 */
export function assertTreeNodeFieldFormulaAllowed(
  folderTree: readonly FolderTreeNode[] | null | undefined,
  treeNodeId: string | null | undefined,
  fieldId: string,
  folderName: string,
): void {
  const matched = treeNodeId ? folderTree?.find((entry) => entry.id === treeNodeId) : undefined;
  if (!matched) return;
  const isPreset =
    matched.presetFields !== undefined &&
    Object.prototype.hasOwnProperty.call(matched.presetFields, fieldId);
  const isRestrictedList =
    matched.mode === 'list_values' &&
    matched.allowedOptionIds != null &&
    matched.listFieldId === fieldId;
  if (isPreset || isRestrictedList) {
    throw new DomainException(
      ErrorCode.PROJECT_TREE_PLACEMENT_FORBIDDEN,
      'Formula is forbidden on preset or restricted list field of folder tree node',
      { treeNodeId: matched.id, fieldId, folderName },
    );
  }
}

/** Применяет пресеты и проверяет `allowedOptionIds` при создании папки в узле дерева (SEC-2.1). */
export function prepareTreeCreateFields(
  folderTree: readonly FolderTreeNode[] | null | undefined,
  treeNodeId: string | null,
  customFields: CustomFieldValues | undefined,
  folderName: string,
): CustomFieldValues | undefined {
  const matched = treeNodeId ? folderTree?.find((entry) => entry.id === treeNodeId) : undefined;
  if (!matched) return customFields;
  assertAllowedOption(matched, null, customFields, folderName || matched.name);
  return mergeFolderFields(matched, customFields);
}

/** Проверяет сохранность `presetFields` и `allowedOptionIds` при обновлении папки (SEC-2.1). */
export function assertTreeUpdateFields(
  folderTree: readonly FolderTreeNode[] | null | undefined,
  treeNodeId: string | null | undefined,
  values: Record<string, unknown>,
  folderName: string,
): void {
  const matched = treeNodeId ? folderTree?.find((entry) => entry.id === treeNodeId) : undefined;
  if (!matched) return;
  assertPresetFieldsUnchanged(matched, values, folderName);
  assertAllowedOption(matched, null, values, folderName);
}
