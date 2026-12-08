import type {
  CustomFieldValues,
  FolderTreeNode,
  ProjectCompositionWorkOverride,
  ProjectFolderTree,
  ProjectNode,
} from '@nodus/contracts';

import { findExistingCompositionNode as findExisting } from './composition-submit.js';

/**
 * Чистая модель элемента формы «Состав проекта» (#468 п.6, 8):
 * хранит выбор пользователя по узлам дерева, разворачивает его в предпросмотр
 * итогового дерева с учётом уже существующих папок («уже есть») и точечных
 * правок веток (убрать/добавить папку), и собирает `ProjectCompositionInput`.
 */

/** Одна строка, добавленная пользователем для узла с режимом `rows`. */
export interface CompositionRowEntry {
  id: string;
  name: string;
  customFields: CustomFieldValues;
}

/** Точечно добавленная папка на шаге предпросмотра. */
export interface CompositionExtraFolder {
  tempId: string;
  parentTempId: string | null;
  parentNodeId: string | null;
  treeNodeId: string;
  kindId: string;
  name: string;
  optionId: string | null;
  customFields: CustomFieldValues;
}

/** Состояние выбора пользователя в элементе «Состав проекта». */
export interface CompositionSelection {
  /** Включённые галочки для узлов режима `checkbox`. */
  checked: Record<string, boolean>;
  /** Добавленные строки для узлов режима `rows`. */
  rows: Record<string, CompositionRowEntry[]>;
  /** Отмеченные `optionId` для узлов режима `list_values` (единый набор на всех родителей). */
  listValues: Record<string, string[]>;
  /** Временные ключи папок, точечно убранных на шаге предпросмотра. */
  removedTempIds: readonly string[];
  /** Папки, точечно добавленные на шаге предпросмотра в конкретные ветки. */
  extraFolders: readonly CompositionExtraFolder[];
  /** Переопределения исполнителей и сроков стартовых работ (#38 п.16). */
  workOverrides?: readonly ProjectCompositionWorkOverride[];
}

/** Один элемент разросшегося дерева предпросмотра. */
export interface PreviewFolderItem {
  tempId: string;
  parentTempId: string | null;
  parentNodeId: string | null;
  treeNodeId: string;
  kindId: string;
  name: string;
  optionId: string | null;
  customFields: CustomFieldValues;
  depth: number;
  alreadyExists: boolean;
  existingNodeId: string | null;
  isAlways: boolean;
}

/** Инициализирует выбор по умолчанию (подставляет `defaultOptionIds` для `list_values`). */
export function initCompositionSelection(
  folderTree: ProjectFolderTree | null | undefined,
): CompositionSelection {
  const listValues: Record<string, string[]> = {};
  for (const node of folderTree ?? []) {
    if (node.mode === 'list_values' && node.defaultOptionIds?.length) {
      listValues[node.id] = [...node.defaultOptionIds];
    }
  }
  return {
    checked: {},
    rows: {},
    listValues,
    removedTempIds: [],
    extraFolders: [],
  };
}

/**
 * Разворачивает выбор пользователя по дереву папок в итоговое предпросмотр-дерево
 * с пометками «уже есть» и точечными правками (убрать/добавить в конкретной ветке).
 */
export function buildCompositionPreview(params: {
  folderTree: ProjectFolderTree;
  selection: CompositionSelection;
  existingNodes: readonly ProjectNode[];
  /** Подписи значений справочников: `optionId -> label`. */
  optionLabels: ReadonlyMap<string, string>;
}): PreviewFolderItem[] {
  const { folderTree, selection, existingNodes, optionLabels } = params;
  const removed = new Set(selection.removedTempIds);
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }

  const out: PreviewFolderItem[] = [];
  const extrasByParent = new Map<string, CompositionExtraFolder[]>();
  for (const extra of selection.extraFolders) {
    const key = extra.parentTempId ?? `db:${extra.parentNodeId ?? 'root'}`;
    const list = extrasByParent.get(key) ?? [];
    list.push(extra);
    extrasByParent.set(key, list);
  }

  /** Рекурсивно добавляет точечно вставленные папки (`extraFolders`) и их `always`/вложенные `extra`-ветки. */
  const pushExtrasFor = (
    parentTempId: string,
    parentExistingNodeId: string | null,
    depth: number,
  ): void => {
    const directExtras = [
      ...(extrasByParent.get(parentTempId) ?? []),
      ...(parentExistingNodeId ? (extrasByParent.get(`db:${parentExistingNodeId}`) ?? []) : []),
    ];
    for (const extra of directExtras) {
      if (removed.has(extra.tempId)) continue;
      const treeNode = folderTree.find((n) => n.id === extra.treeNodeId);
      const match =
        parentExistingNodeId !== null && treeNode
          ? findExisting(existingNodes, parentExistingNodeId, treeNode, extra.name, extra.optionId)
          : undefined;
      const extraItem: PreviewFolderItem = {
        tempId: extra.tempId,
        parentTempId: parentExistingNodeId ? null : parentTempId,
        parentNodeId: parentExistingNodeId,
        treeNodeId: extra.treeNodeId,
        kindId: extra.kindId,
        name: extra.name,
        optionId: extra.optionId,
        customFields: extra.customFields,
        depth,
        alreadyExists: Boolean(match),
        existingNodeId: match?.id ?? null,
        isAlways: false,
      };
      out.push(extraItem);
      walkAlwaysOnly(
        extra.treeNodeId,
        extraItem.existingNodeId,
        extraItem.existingNodeId ? null : extraItem.tempId,
        extraItem.depth + 1,
      );
      pushExtrasFor(extraItem.tempId, extraItem.existingNodeId, extraItem.depth + 1);
    }
  };

  const pushAndWalk = (item: PreviewFolderItem, treeNodeId: string): void => {
    if (removed.has(item.tempId)) return;
    out.push(item);
    walkChildren(
      treeNodeId,
      item.existingNodeId,
      item.existingNodeId ? null : item.tempId,
      item.depth + 1,
    );
    pushExtrasFor(item.tempId, item.existingNodeId, item.depth + 1);
  };

  /** Разворачивает дочерние узлы режима `always` и вложенные `extra` для точечно добавленной папки. */
  const walkAlwaysOnly = (
    parentTreeNodeId: string,
    parentNodeId: string | null,
    parentTempId: string | null,
    depth: number,
  ): void => {
    const prefix = parentTempId ?? (parentNodeId ? `n:${parentNodeId}` : 'root');
    for (const node of byParent.get(parentTreeNodeId) ?? []) {
      if (node.mode !== 'always') continue;
      const tempId = `${prefix}/${node.id}`;
      if (removed.has(tempId)) continue;
      const match =
        parentTempId === null
          ? findExisting(existingNodes, parentNodeId, node, node.name, null)
          : undefined;
      const child: PreviewFolderItem = {
        tempId,
        parentTempId,
        parentNodeId,
        treeNodeId: node.id,
        kindId: node.kindId,
        name: node.name,
        optionId: null,
        customFields: { ...(node.presetFields ?? {}) },
        depth,
        alreadyExists: Boolean(match),
        existingNodeId: match?.id ?? null,
        isAlways: true,
      };
      out.push(child);
      walkAlwaysOnly(
        node.id,
        child.existingNodeId,
        child.existingNodeId ? null : child.tempId,
        depth + 1,
      );
      pushExtrasFor(child.tempId, child.existingNodeId, depth + 1);
    }
  };

  const walkChildren = (
    parentTreeNodeId: string | null,
    parentNodeId: string | null,
    parentTempId: string | null,
    depth: number,
  ): void => {
    const prefix = parentTempId ?? (parentNodeId ? `n:${parentNodeId}` : 'root');
    const children = byParent.get(parentTreeNodeId) ?? [];

    for (const node of children) {
      if (node.mode === 'always') {
        const tempId = `${prefix}/${node.id}`;
        const match =
          parentTempId === null
            ? findExisting(existingNodes, parentNodeId, node, node.name, null)
            : undefined;
        pushAndWalk(
          {
            tempId,
            parentTempId,
            parentNodeId,
            treeNodeId: node.id,
            kindId: node.kindId,
            name: node.name,
            optionId: null,
            customFields: { ...(node.presetFields ?? {}) },
            depth,
            alreadyExists: Boolean(match),
            existingNodeId: match?.id ?? null,
            isAlways: true,
          },
          node.id,
        );
      } else if (node.mode === 'checkbox') {
        if (!selection.checked[node.id]) continue;
        const tempId = `${prefix}/${node.id}`;
        const match =
          parentTempId === null
            ? findExisting(existingNodes, parentNodeId, node, node.name, null)
            : undefined;
        pushAndWalk(
          {
            tempId,
            parentTempId,
            parentNodeId,
            treeNodeId: node.id,
            kindId: node.kindId,
            name: node.name,
            optionId: null,
            customFields: { ...(node.presetFields ?? {}) },
            depth,
            alreadyExists: Boolean(match),
            existingNodeId: match?.id ?? null,
            isAlways: false,
          },
          node.id,
        );
      } else if (node.mode === 'rows') {
        const rows = selection.rows[node.id] ?? [];
        for (const row of rows) {
          const name = row.name.trim();
          if (!name) continue;
          const tempId = `${prefix}/${node.id}:${row.id}`;
          const match =
            parentTempId === null
              ? findExisting(existingNodes, parentNodeId, node, name, null)
              : undefined;
          pushAndWalk(
            {
              tempId,
              parentTempId,
              parentNodeId,
              treeNodeId: node.id,
              kindId: node.kindId,
              name,
              optionId: null,
              customFields: { ...(node.presetFields ?? {}), ...row.customFields },
              depth,
              alreadyExists: Boolean(match),
              existingNodeId: match?.id ?? null,
              isAlways: false,
            },
            node.id,
          );
        }
      } else if (node.mode === 'list_values') {
        const selectedIds = selection.listValues[node.id] ?? [];
        for (const optionId of selectedIds) {
          const label = optionLabels.get(optionId);
          if (!label) continue;
          const tempId = `${prefix}/${node.id}:${optionId}`;
          const match =
            parentTempId === null
              ? findExisting(existingNodes, parentNodeId, node, label, optionId)
              : undefined;
          const cf: CustomFieldValues = { ...(node.presetFields ?? {}) };
          if (node.listFieldId) cf[node.listFieldId] = optionId;
          pushAndWalk(
            {
              tempId,
              parentTempId,
              parentNodeId,
              treeNodeId: node.id,
              kindId: node.kindId,
              name: label,
              optionId,
              customFields: cf,
              depth,
              alreadyExists: Boolean(match),
              existingNodeId: match?.id ?? null,
              isAlways: false,
            },
            node.id,
          );
        }
      }
    }
  };

  walkChildren(null, null, null, 0);
  return out;
}

export { hasMissingCompositionRowFields, previewToCompositionInput } from './composition-submit.js';
