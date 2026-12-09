import type { CustomFieldValues, ProjectCompositionWorkOverride } from '@nodus/contracts';

/**
 * Типы клиентского состояния структуры проекта (#468 п.6, 8):
 * строки ввода `rows`, точечные правки дерева предпросмотра и переопределения стартовых работ.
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

/** Состояние выбора пользователя в структуре проекта. */
export interface CompositionSelection {
  /** Включённые галочки для узлов режима `checkbox`. */
  checked: Record<string, boolean>;
  /** Добавленные строки для узлов режима `rows`. */
  rows: Record<string, CompositionRowEntry[]>;
  /** Отмеченные `optionId` для узлов режима `list_values`. */
  listValues: Record<string, string[]>;
  /** Временные ключи папок, точечно убранных на шаге предпросмотра. */
  removedTempIds: readonly string[];
  /** Папки, точечно добавленные на шаге предпросмотра в конкретные ветки или корень. */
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
