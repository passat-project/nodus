import { useCallback, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import type {
  CustomFieldValues,
  NodeKind,
  ProjectCompositionInput,
  ProjectCompositionWorkOverride,
  ProjectFolderTree,
  ProjectNode,
} from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { dictionariesKeys, fetchDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import {
  buildCompositionPreview,
  hasMissingCompositionRowFields,
  initCompositionSelection,
  previewToCompositionInput,
  type CompositionExtraFolder,
  type CompositionSelection,
  type PreviewFolderItem,
} from './composition-model.js';
import { buildCompositionShortIdMap, findMissingCompositionFields } from './composition-submit.js';
import { useCompositionWorksPreview } from './composition-works-step.js';

/** Сводка валидности выбора структуры проекта для родительского окна (#468). */
export interface CompositionFieldMeta {
  /** Сколько новых (ещё не существующих) папок будет создано. */
  newCount: number;
  /** Есть ли незаполненные обязательные поля у строк режима `rows`. */
  hasMissingRowFields: boolean;
  /** Есть ли незаполненные обязательные исполнители или ошибка расчёта стартовых работ. */
  hasIncompleteStarterWorks: boolean;
}

/** Стабильная пустая ссылка для `existingNodes`, чтобы не дёргать `useMemo` на каждый рендер. */
const EMPTY_NODES: readonly ProjectNode[] = [];
/** Стабильная пустая ссылка для `preview` при отсутствии дерева папок. */
const EMPTY_PREVIEW: readonly PreviewFolderItem[] = [];
/** Стабильная пустая ссылка для `workOverrides` при отсутствии переопределений. */
const EMPTY_WORK_OVERRIDES: readonly ProjectCompositionWorkOverride[] = [];

/**
 * Единое состояние структуры проекта для многостраничного мастера создания и окон кнопок (#468):
 * загружает виды папок, атрибуты папок и справочники `list_values`, строит предпросмотр
 * итогового дерева, рассчитывает стартовые работы и формирует `ProjectCompositionInput`.
 */
export function useProjectCompositionState({
  folderTree,
  existingNodes = EMPTY_NODES,
  selection: controlledSelection,
  onSelectionChange,
  worksContext,
}: {
  folderTree: ProjectFolderTree | null | undefined;
  existingNodes?: readonly ProjectNode[];
  selection?: CompositionSelection | null;
  onSelectionChange?: (next: CompositionSelection) => void;
  worksContext?: {
    typeId: string;
    projectId?: string;
    customFields?: CustomFieldValues;
  };
}) {
  const kindsQuery = useNodeKinds();
  const nodeFieldsQuery = useCustomFieldDefinitions('node');
  const nodeFieldDefs = useMemo(() => nodeFieldsQuery.data ?? [], [nodeFieldsQuery.data]);
  const kindsById = useMemo(
    () => new Map<string, NodeKind>((kindsQuery.data ?? []).map((k) => [k.id, k] as const)),
    [kindsQuery.data],
  );

  // Подгружаем все справочники, используемые узлами `list_values` дерева.
  const dictCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const node of folderTree ?? []) {
      if (node.mode !== 'list_values' || !node.listFieldId) continue;
      const code = nodeFieldDefs.find((d) => d.id === node.listFieldId)?.dictionary?.code;
      if (code) codes.add(code);
    }
    return [...codes];
  }, [folderTree, nodeFieldDefs]);

  const dictQueries = useQueries({
    queries: dictCodes.map((code) => ({
      queryKey: dictionariesKeys.items(code, false),
      queryFn: () => fetchDictionaryItems(code, false),
      staleTime: 60_000,
    })),
  });
  const dictStamp = dictQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.length ?? 0}`).join('|');
  const optionLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of dictQueries) {
      for (const item of q.data ?? []) {
        if (item.isActive) map.set(item.id, item.name);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- обновляем только при смене справочников
  }, [dictStamp]);

  const treeKey = useMemo(() => JSON.stringify(folderTree ?? []), [folderTree]);
  const [localSelection, setLocalSelection] = useState<CompositionSelection>(() =>
    initCompositionSelection(folderTree),
  );
  const [prevKey, setPrevKey] = useState(treeKey);
  if (treeKey !== prevKey) {
    setPrevKey(treeKey);
    setLocalSelection(initCompositionSelection(folderTree));
  }
  const selection = controlledSelection ?? localSelection;

  const updateSelection = useCallback(
    (updater: CompositionSelection | ((prev: CompositionSelection) => CompositionSelection)) => {
      const next = typeof updater === 'function' ? updater(selection) : updater;
      if (onSelectionChange) onSelectionChange(next);
      else setLocalSelection(next);
    },
    [onSelectionChange, selection],
  );

  const workOverrides = selection.workOverrides ?? EMPTY_WORK_OVERRIDES;
  const preview = useMemo(() => {
    if (!folderTree || folderTree.length === 0) return EMPTY_PREVIEW;
    return buildCompositionPreview({ folderTree, selection, existingNodes, optionLabels });
  }, [folderTree, selection, existingNodes, optionLabels]);

  const worksPreview = useCompositionWorksPreview({
    worksContext,
    preview,
    overrides: workOverrides,
  });

  const missingFolderFields = useMemo(
    () => findMissingCompositionFields({ preview, kindsById, nodeFieldDefs }),
    [preview, kindsById, nodeFieldDefs],
  );
  // `hasMissingOwnRowFields` относится к строкам `rows` (для подсказки «Заполните обязательные поля добавленных строк»),
  // а `missingFolderFields` дополнительно блокирует отправку, если у любой создаваемой папки не заполнено обязательное поле.
  const hasMissingOwnRowFields = useMemo(
    () => hasMissingCompositionRowFields({ folderTree, selection, kindsById, nodeFieldDefs }),
    [folderTree, selection, kindsById, nodeFieldDefs],
  );
  // Fail-closed: пока стартовые работы считаются или упали с ошибкой, блокируется только секция `starter_works`.
  const hasIncompleteStarterWorks =
    Boolean(worksContext?.typeId) &&
    (worksPreview.loading || Boolean(worksPreview.error) || worksPreview.hasMissingAssignees);
  const newCount = useMemo(() => preview.filter((p) => !p.alreadyExists).length, [preview]);
  const hasOverrides = selection.removedTempIds.length > 0 || selection.extraFolders.length > 0;

  const input: ProjectCompositionInput = useMemo(() => {
    const baseInput = previewToCompositionInput(preview);
    if (worksPreview.validOverrides.length === 0) return baseInput;
    // Переводим стабильные длинные `preview.tempId` в короткие `f1`/`f2` на границе API.
    const { toShort } = buildCompositionShortIdMap(preview);
    const mappedOverrides: ProjectCompositionWorkOverride[] = [];
    for (const ov of worksPreview.validOverrides) {
      if (ov.folderTempId) {
        const shortId = toShort.get(ov.folderTempId);
        if (!shortId) continue;
        mappedOverrides.push({ ...ov, folderTempId: shortId });
      } else {
        mappedOverrides.push(ov);
      }
    }
    return mappedOverrides.length > 0
      ? { ...baseInput, workOverrides: mappedOverrides }
      : baseInput;
  }, [preview, worksPreview.validOverrides]);

  const meta: CompositionFieldMeta = useMemo(
    () => ({
      newCount,
      hasMissingRowFields: hasMissingOwnRowFields || missingFolderFields.length > 0,
      hasIncompleteStarterWorks,
    }),
    [newCount, hasMissingOwnRowFields, missingFolderFields.length, hasIncompleteStarterWorks],
  );

  const removePreviewFolder = useCallback(
    (tempId: string) =>
      updateSelection((prev) => ({
        ...prev,
        removedTempIds: [...prev.removedTempIds, tempId],
      })),
    [updateSelection],
  );

  const addExtraFolder = useCallback(
    (extra: CompositionExtraFolder) =>
      updateSelection((prev) => ({
        ...prev,
        extraFolders: [...prev.extraFolders, extra],
      })),
    [updateSelection],
  );

  const resetOverrides = useCallback(
    () =>
      updateSelection((prev) => ({
        ...prev,
        removedTempIds: [],
        extraFolders: [],
      })),
    [updateSelection],
  );

  const setWorkOverrides = useCallback(
    (next: ProjectCompositionWorkOverride[]) =>
      updateSelection((prev) => ({ ...prev, workOverrides: next })),
    [updateSelection],
  );

  return {
    kindsById,
    nodeFieldDefs,
    selection,
    updateSelection,
    preview,
    worksPreview,
    input,
    meta,
    newCount,
    missingFolderFields,
    hasMissingOwnRowFields,
    hasIncompleteStarterWorks,
    hasOverrides,
    removePreviewFolder,
    addExtraFolder,
    resetOverrides,
    setWorkOverrides,
  };
}
