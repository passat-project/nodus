import type {
  CustomFieldDefinition,
  FolderTreeNode,
  NodeKind,
  ProjectCompositionFolderItem,
  ProjectCompositionInput,
  ProjectFolderTree,
  ProjectNode,
} from '@nodus/contracts';
import { effectiveNodeForm, formSlots, isCustomFieldValueFilled } from '@nodus/contracts';

import type { CompositionSelection, PreviewFolderItem } from './composition-model.js';

/** Проверяет, есть ли уже такая папка среди существующих папок проекта (#468 п.8). */
export function findExistingCompositionNode(
  existingNodes: readonly ProjectNode[],
  parentNodeId: string | null,
  treeNode: FolderTreeNode,
  name: string,
  optionId: string | null,
): ProjectNode | undefined {
  const candidates = existingNodes.filter(
    (n) => n.parentId === parentNodeId && n.treeNodeId === treeNode.id,
  );
  if (candidates.length === 0) return undefined;
  if (treeNode.mode === 'list_values' && optionId && treeNode.listFieldId) {
    const byOpt = candidates.find((n) => n.customFields[treeNode.listFieldId!] === optionId);
    if (byOpt) return byOpt;
  }
  const target = name.trim().toLowerCase();
  return candidates.find((n) => n.name.trim().toLowerCase() === target);
}

/**
 * Преобразует предпросмотр в контрактный `ProjectCompositionInput` для отправки на сервер.
 * Генерирует короткие детерминированные `tempId` (`f1`, `f2`, … ≤ 16 символов) с ремапом
 * `parentTempId`, чтобы длинные пути с UUID всегда укладывались в контракт `max(64)` (#468).
 */
export function previewToCompositionInput(
  preview: readonly PreviewFolderItem[],
): ProjectCompositionInput {
  const shortIdMap = new Map<string, string>();
  preview.forEach((item, index) => {
    shortIdMap.set(item.tempId, `f${index + 1}`);
  });
  const folders: ProjectCompositionFolderItem[] = preview.map((item) => {
    const mappedParentTempId = item.parentTempId ? shortIdMap.get(item.parentTempId) : undefined;
    return {
      tempId: shortIdMap.get(item.tempId)!,
      ...(item.parentNodeId ? { parentNodeId: item.parentNodeId } : {}),
      ...(mappedParentTempId ? { parentTempId: mappedParentTempId } : {}),
      treeNodeId: item.treeNodeId,
      kindId: item.kindId,
      name: item.name,
      ...(Object.keys(item.customFields).length > 0 ? { customFields: item.customFields } : {}),
      ...(item.optionId ? { optionId: item.optionId } : {}),
    };
  });
  return { folders };
}

/**
 * Проверяет, есть ли в активных строках режима `rows` незаполненные обязательные поля вида папки.
 * Используется для блокировки кнопок «Далее» / «Создать» до заполнения обязательных полей (#468).
 */
export function hasMissingCompositionRowFields(params: {
  folderTree: ProjectFolderTree | null | undefined;
  selection: CompositionSelection;
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
}): boolean {
  const { folderTree, selection, kindsById, nodeFieldDefs } = params;
  if (!folderTree || folderTree.length === 0) return false;
  for (const node of folderTree) {
    if (node.mode !== 'rows') continue;
    const rows = (selection.rows[node.id] ?? []).filter((r) => r.name.trim().length > 0);
    if (rows.length === 0) continue;
    const kind = kindsById.get(node.kindId);
    if (!kind) continue;
    const requiredIds = formSlots(effectiveNodeForm(kind, nodeFieldDefs))
      .filter(
        (slot) =>
          slot.state === 'required' &&
          !Object.prototype.hasOwnProperty.call(node.presetFields ?? {}, slot.fieldId),
      )
      .map((slot) => nodeFieldDefs.find((d) => d.id === slot.fieldId))
      .filter((d): d is CustomFieldDefinition => d !== undefined && d.type !== 'counter')
      .map((d) => d.id);
    for (const row of rows) {
      if (requiredIds.some((id) => !isCustomFieldValueFilled(row.customFields[id]))) {
        return true;
      }
    }
  }
  return false;
}
