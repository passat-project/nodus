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
 * Строит двустороннюю карту соответствия между стабильными длинными `preview.tempId`
 * и короткими контрактными идентификаторами (`f1`, `f2`, … ≤ 16 символов) для API.
 */
export function buildCompositionShortIdMap(preview: readonly PreviewFolderItem[]): {
  toShort: Map<string, string>;
  toLong: Map<string, string>;
} {
  const toShort = new Map<string, string>();
  const toLong = new Map<string, string>();
  preview.forEach((item, index) => {
    const shortId = `f${index + 1}`;
    toShort.set(item.tempId, shortId);
    toLong.set(shortId, item.tempId);
  });
  return { toShort, toLong };
}

/**
 * Преобразует предпросмотр в контрактный `ProjectCompositionInput` для отправки на сервер.
 * Генерирует короткие детерминированные `tempId` (`f1`, `f2`, … ≤ 16 символов) с ремапом
 * `parentTempId`, чтобы длинные пути с UUID всегда укладывались в контракт `max(64)` (#468).
 */
export function previewToCompositionInput(
  preview: readonly PreviewFolderItem[],
): ProjectCompositionInput {
  const { toShort: shortIdMap } = buildCompositionShortIdMap(preview);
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

/** Незаполненное обязательное поле у одной из создаваемых папок состава (#468). */
export interface MissingCompositionField {
  folderName: string;
  fieldName: string;
}

/**
 * Проверяет ВСЕ создаваемые папки предпросмотра (`!alreadyExists`, включая `rows`, `list_values`,
 * `checkbox` и `always`) на незаполненные обязательные поля их видов папок.
 * Гарантирует, что кнопка «Создать» не пропустит форму со скрытым обязательным полем папки.
 */
export function findMissingCompositionFields(params: {
  preview: readonly PreviewFolderItem[];
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
}): MissingCompositionField[] {
  const { preview, kindsById, nodeFieldDefs } = params;
  if (preview.length === 0 || kindsById.size === 0) return [];
  const defsById = new Map(nodeFieldDefs.map((d) => [d.id, d] as const));
  const missing: MissingCompositionField[] = [];
  const seen = new Set<string>();

  for (const item of preview) {
    if (item.alreadyExists) continue;
    const kind = kindsById.get(item.kindId);
    if (!kind) continue;
    const requiredSlots = formSlots(effectiveNodeForm(kind, nodeFieldDefs)).filter(
      (slot) => slot.state === 'required',
    );
    for (const slot of requiredSlots) {
      const def = defsById.get(slot.fieldId);
      if (!def || def.type === 'counter') continue;
      if (def.defaultValue != null && isCustomFieldValueFilled(def.defaultValue)) continue;
      if (isCustomFieldValueFilled(item.customFields[def.id])) continue;
      const key = `${item.name}|${def.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      missing.push({ folderName: item.name, fieldName: def.name });
    }
  }
  return missing;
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
      .filter(
        (d): d is CustomFieldDefinition =>
          d !== undefined &&
          d.type !== 'counter' &&
          !(d.defaultValue != null && isCustomFieldValueFilled(d.defaultValue)),
      )
      .map((d) => d.id);
    for (const row of rows) {
      if (requiredIds.some((id) => !isCustomFieldValueFilled(row.customFields[id]))) {
        return true;
      }
    }
  }
  return false;
}
