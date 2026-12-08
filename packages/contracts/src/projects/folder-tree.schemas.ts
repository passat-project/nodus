import { z } from 'zod';

import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';

/**
 * Дерево папок типа проекта и ввод элемента «Состав проекта» (#468, ADR-0065 п.1–3).
 *
 * Дерево задаёт иерархию типов папок для типа проекта:
 * - служит шаблоном для стартовой формы («Состав проекта»);
 * - выступает законом ручного создания и переноса папок;
 * - если `folderTree === null` (дерево не собрано), действует прежний свободный порядок.
 *
 * Общая грамматика фронта и бэка (исключение patterns.md): оба слоя обязаны
 * проверять дерево и размещение папок одной функцией.
 */

/** Режим узла дерева папок в стартовой форме (ADR-0065 п.2). */
export const folderTreeNodeModeSchema = z.enum(['always', 'checkbox', 'rows', 'list_values']);
export type FolderTreeNodeMode = z.infer<typeof folderTreeNodeModeSchema>;

/** Лимиты дерева папок типа проекта и пакетного ввода состава (соответствуют NODE_LIMITS). */
export const FOLDER_TREE_LIMITS = {
  /** Максимум узлов в шаблоне дерева типа проекта. */
  nodes: 100,
  /** Максимальная глубина шаблона дерева (совпадает с `NODE_LIMITS.depth = 10`). */
  depth: 10,
  /** Максимум допустимых значений справочника в узле `list_values`. */
  options: 200,
  /** Максимум папок в одном запуске элемента «Состав проекта» (`NODE_LIMITS.nodesPerProject = 1000`). */
  compositionFolders: 1000,
  /** Максимум ручных переопределений стартовых работ в одном запуске. */
  workOverrides: 500,
} as const;

/** Идентификатор узла дерева папок (UUID или стабильный системный ключ). */
export const folderTreeNodeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'invalid tree node id');

/** Один узел дерева папок типа проекта. */
export const folderTreeNodeSchema = z
  .object({
    /** Уникальный идентификатор узла в пределах дерева. */
    id: folderTreeNodeIdSchema,
    /** Родительский узел дерева; `null` — корневой узел проекта. */
    parentId: folderTreeNodeIdSchema.nullable(),
    /** Тип папки (`node_kinds.id`), который создаётся этим узлом. */
    kindId: z.uuid(),
    /** Название узла (отображается в конструкторе, стартовой форме и области схемы). */
    name: z.string().trim().min(1).max(120),
    /** Режим создания папок этого узла в стартовой форме. */
    mode: folderTreeNodeModeSchema,
    /** Заранее заданные значения полей папки (`fieldId -> value`). */
    presetFields: customFieldValuesInputSchema.default({}),
    /** Идентификатор атрибута-списка (`enum`/`multienum`) для режима `list_values`. */
    listFieldId: z.uuid().nullable().optional(),
    /** Ограничение допустимых значений справочника (`null` — все активные значения). */
    allowedOptionIds: z.array(z.uuid()).max(FOLDER_TREE_LIMITS.options).nullable().optional(),
    /** Значения справочника, отмеченные по умолчанию в режиме `list_values`. */
    defaultOptionIds: z.array(z.uuid()).max(FOLDER_TREE_LIMITS.options).optional(),
    /** Порядок среди соседних узлов одного родителя. */
    sortOrder: z.number().int().min(0).default(0),
  })
  .strict();
export type FolderTreeNode = z.infer<typeof folderTreeNodeSchema>;

/** Дерево папок типа проекта (`null` — дерево не собрано, действует свободный порядок). */
export const projectFolderTreeSchema = z.array(folderTreeNodeSchema).max(FOLDER_TREE_LIMITS.nodes);
export type ProjectFolderTree = z.infer<typeof projectFolderTreeSchema>;

/** Код ошибки проверки дерева папок типа проекта. */
export const folderTreeProblemCodeSchema = z.enum([
  'duplicate_node_id',
  'missing_parent',
  'cycle',
  'depth_exceeded',
  'unknown_kind',
  'archived_kind',
  'missing_list_field',
  'invalid_list_field',
  'default_option_not_allowed',
]);
export type FolderTreeProblemCode = z.infer<typeof folderTreeProblemCodeSchema>;

/** Проблема, обнаруженная при проверке дерева папок. */
export interface FolderTreeProblem {
  code: FolderTreeProblemCode;
  nodeId: string;
}

/** Факты внешней среды для валидации дерева папок. */
export interface FolderTreeValidationFacts {
  /** Множество всех известных (в том числе архивных) типов папок. */
  knownKindIds?: ReadonlySet<string>;
  /** Множество живых (неархивных) типов папок. */
  activeKindIds?: ReadonlySet<string>;
  /** Множество идентификаторов атрибутов типа `enum` / `multienum`. */
  listFieldIds?: ReadonlySet<string>;
}

/** Возвращает `true`, если дерево папок собрано и действует как закон создания. */
export function isFolderTreeActive(
  tree: readonly FolderTreeNode[] | null | undefined,
): tree is readonly FolderTreeNode[] {
  return Array.isArray(tree) && tree.length > 0;
}

/** Толерантное чтение дерева папок из JSONB (`null` — дерево не собрано). */
export function projectFolderTreeOf(raw: unknown): ProjectFolderTree | null {
  if (raw === null || raw === undefined) return null;
  const parsed = projectFolderTreeSchema.safeParse(raw);
  return parsed.success && parsed.data.length > 0 ? parsed.data : null;
}

/** Возвращает уникальные id типов папок, присутствующие в дереве. */
export function allowedKindIdsFromTree(tree: readonly FolderTreeNode[]): string[] {
  return [...new Set(tree.map((node) => node.kindId))];
}

/** Возвращает узлы дерева, разрешённые для создания под указанным узлом (`null` — в корне). */
export function allowedChildTreeNodes(
  tree: readonly FolderTreeNode[],
  parentTreeNodeId: string | null,
): FolderTreeNode[] {
  return tree
    .filter((node) => node.parentId === parentTreeNodeId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
}

/**
 * Проверяет закон создания и переноса папки по дереву типа проекта (#468 п.3):
 * - если дерево не собрано — разрешено (действует прежний порядок по `kindIds`);
 * - если родительская папка создана до появления дерева (`parentHasNoTreeNode = true`) —
 *   под ней действует прежний свободный порядок;
 * - иначе `childTreeNodeId` обязан существовать в дереве, иметь нужный `kindId` и
 *   лежать ровно под `parentTreeNodeId`.
 */
export function isTreePlacementAllowed(params: {
  tree: readonly FolderTreeNode[] | null | undefined;
  parentTreeNodeId: string | null;
  /** Истина, если родитель — существующая папка без `treeNodeId` (создана до дерева). */
  parentLegacyFree?: boolean;
  childTreeNodeId: string | null | undefined;
  childKindId: string;
}): { ok: true; matchedNodeId: string | null } | { ok: false } {
  const { tree, parentTreeNodeId, parentLegacyFree, childTreeNodeId, childKindId } = params;
  if (!isFolderTreeActive(tree)) {
    return { ok: true, matchedNodeId: childTreeNodeId ?? null };
  }
  if (parentLegacyFree) {
    return { ok: true, matchedNodeId: childTreeNodeId ?? null };
  }
  const candidates = tree.filter(
    (node) => node.parentId === parentTreeNodeId && node.kindId === childKindId,
  );
  if (childTreeNodeId) {
    const exact = candidates.find((node) => node.id === childTreeNodeId);
    return exact ? { ok: true, matchedNodeId: exact.id } : { ok: false };
  }
  // Если клиент не передал `treeNodeId`, но в этом месте разрешён ровно один узел этого типа — сопоставляем однозначно.
  if (candidates.length === 1) {
    return { ok: true, matchedNodeId: candidates[0]!.id };
  }
  return { ok: false };
}

/**
 * Валидирует структуру дерева папок: уникальность id, отсутствие циклов,
 * существование родителей, глубину ≤ `NODE_LIMITS.depth`, живые типы папок и поля списков.
 */
export function checkFolderTree(
  tree: readonly FolderTreeNode[],
  facts: FolderTreeValidationFacts = {},
): FolderTreeProblem[] {
  const problems: FolderTreeProblem[] = [];
  const byId = new Map<string, FolderTreeNode>();

  for (const node of tree) {
    if (byId.has(node.id)) {
      problems.push({ code: 'duplicate_node_id', nodeId: node.id });
    } else {
      byId.set(node.id, node);
    }
  }

  for (const node of tree) {
    if (node.parentId !== null && !byId.has(node.parentId)) {
      problems.push({ code: 'missing_parent', nodeId: node.id });
    }

    // Проверяем цикл и глубину, поднимаясь к корню.
    const seen = new Set<string>([node.id]);
    let depth = 1;
    let cursor = node.parentId;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        problems.push({ code: 'cycle', nodeId: node.id });
        break;
      }
      seen.add(cursor);
      depth += 1;
      const parent = byId.get(cursor);
      if (!parent) break;
      cursor = parent.parentId;
    }
    if (depth > FOLDER_TREE_LIMITS.depth) {
      problems.push({ code: 'depth_exceeded', nodeId: node.id });
    }

    if (facts.knownKindIds && !facts.knownKindIds.has(node.kindId)) {
      problems.push({ code: 'unknown_kind', nodeId: node.id });
    } else if (facts.activeKindIds && !facts.activeKindIds.has(node.kindId)) {
      problems.push({ code: 'archived_kind', nodeId: node.id });
    }

    if (node.mode === 'list_values') {
      if (!node.listFieldId) {
        problems.push({ code: 'missing_list_field', nodeId: node.id });
      } else if (facts.listFieldIds && !facts.listFieldIds.has(node.listFieldId)) {
        problems.push({ code: 'invalid_list_field', nodeId: node.id });
      }
      if (node.allowedOptionIds && node.defaultOptionIds) {
        const allowed = new Set(node.allowedOptionIds);
        if (node.defaultOptionIds.some((optionId) => !allowed.has(optionId))) {
          problems.push({ code: 'default_option_not_allowed', nodeId: node.id });
        }
      }
    }
  }

  return problems;
}

/** Одна папка из ввода элемента формы «Состав проекта» (#468 п.6–8). */
export const projectCompositionFolderItemSchema = z
  .object({
    /** Временный клиентский идентификатор для связи вложенных папок внутри одной операции. */
    tempId: z.string().trim().min(1).max(64),
    /** Существующая папка-родитель проекта (при повторном запуске состава). */
    parentNodeId: z.uuid().nullable().optional(),
    /** Временный ключ родителя из этого же массива (для новых вложенных папок). */
    parentTempId: z.string().trim().min(1).max(64).nullable().optional(),
    /** Узел дерева папок, по которому создаётся эта папка. */
    treeNodeId: folderTreeNodeIdSchema,
    /** Тип папки (`node_kinds.id`). */
    kindId: z.uuid(),
    /** Имя папки (если пусто — сервер соберёт из формулы или имени узла). */
    name: z.string().trim().max(160).optional(),
    /** Значения пользовательских атрибутов папки из строки или пресетов узла. */
    customFields: customFieldValuesInputSchema.optional(),
    /** Выбранное значение справочника (для режима `list_values` и дедупа при повторном запуске). */
    optionId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((v) => !(v.parentNodeId && v.parentTempId), {
    message: 'cannot specify both parentNodeId and parentTempId',
  });
export type ProjectCompositionFolderItem = z.infer<typeof projectCompositionFolderItemSchema>;

/** Переопределение исполнителя и срока стартовой работы на странице «Исполнители и сроки» (#38 п.16). */
export const projectCompositionWorkOverrideSchema = z
  .object({
    /** Временный ключ новой папки из `folders` (если работа создаётся в новой папке). */
    folderTempId: z.string().trim().min(1).max(64).nullable().optional(),
    /** Идентификатор существующей папки (если работа создаётся в уже существующей папке). */
    folderNodeId: z.uuid().nullable().optional(),
    /** Идентификатор карточки схемы проекта. */
    cardId: z.string().trim().min(1).max(64),
    /** Выбранный в форме исполнитель (перекрывает роль карточки). */
    assigneeId: z.uuid().nullable().optional(),
    /** Выбранный в форме крайний срок задачи (UTC ISO 8601). */
    deadline: z.iso.datetime().nullable().optional(),
  })
  .strict()
  .refine((v) => !(v.folderNodeId && v.folderTempId), {
    message: 'cannot specify both folderNodeId and folderTempId',
  });
export type ProjectCompositionWorkOverride = z.infer<typeof projectCompositionWorkOverrideSchema>;

/** Проверяет уникальность `tempId` и отсутствие циклов `parentTempId` во вводе состава папок. */
export function validateCompositionFolders(
  folders: readonly ProjectCompositionFolderItem[],
): string | null {
  const byTempId = new Map<string, ProjectCompositionFolderItem>();
  for (const folder of folders) {
    if (byTempId.has(folder.tempId)) return `duplicate tempId: ${folder.tempId}`;
    byTempId.set(folder.tempId, folder);
  }
  // 0 = не посещён, 1 = в стеке, 2 = проверен.
  const state = new Map<string, number>();
  for (const folder of folders) {
    let curr: string | null | undefined = folder.tempId;
    const trail: string[] = [];
    while (curr && byTempId.has(curr)) {
      const s = state.get(curr) ?? 0;
      if (s === 1) return `cycle in parentTempId: ${curr}`;
      if (s === 2) break;
      state.set(curr, 1);
      trail.push(curr);
      curr = byTempId.get(curr)?.parentTempId;
    }
    for (const id of trail) state.set(id, 2);
  }
  return null;
}

/** Ввод элемента «Состав проекта» в создании проекта или окне кнопки проекта. */
export const projectCompositionInputSchema = z
  .object({
    folders: z.array(projectCompositionFolderItemSchema).max(FOLDER_TREE_LIMITS.compositionFolders),
    workOverrides: z
      .array(projectCompositionWorkOverrideSchema)
      .max(FOLDER_TREE_LIMITS.workOverrides)
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const issue = validateCompositionFolders(data.folders);
    if (issue) {
      ctx.addIssue({ code: 'custom', path: ['folders'], message: issue });
    }
  });
export type ProjectCompositionInput = z.infer<typeof projectCompositionInputSchema>;
