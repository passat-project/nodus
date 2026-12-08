import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import type {
  CustomFieldValues,
  NodeKind,
  ProjectCompositionInput,
  ProjectCompositionWorkOverride,
  ProjectFolderTree,
  ProjectNode,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { dictionariesKeys, fetchDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { SegmentedControl } from '../../../../shared/ui/segmented-control.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import {
  buildCompositionPreview,
  hasMissingCompositionRowFields,
  initCompositionSelection,
  previewToCompositionInput,
  type CompositionSelection,
  type PreviewFolderItem,
} from './composition-model.js';

/** Сводка валидности выбора элемента «Состав проекта» для родительского окна (#468). */
export interface CompositionFieldMeta {
  /** Сколько новых (ещё не существующих) папок будет создано. */
  newCount: number;
  /** Есть ли незаполненные обязательные поля у добавленных строк режима `rows`. */
  hasMissingRowFields: boolean;
}
import { CompositionPreviewStep } from './composition-preview-step.js';
import { CompositionSelectStep } from './composition-select-step.js';
import { CompositionWorksStep, useCompositionWorksPreview } from './composition-works-step.js';

const c = ui.projectScheme.forms.composition;

/** Стабильная пустая ссылка для `existingNodes`, чтобы не дёргать `useMemo` и debounce предпросмотра на каждый рендер. */
const EMPTY_NODES: readonly ProjectNode[] = [];

/**
 * Элемент формы «Состав проекта» (#468 п.6, #38 п.16):
 * объединяет шаг выбора по дереву типа, предпросмотр разросшегося дерева
 * с точечной правкой веток и бейджами «уже есть», а также опциональную
 * третью вкладку «Исполнители и сроки» (подключается в #38).
 */
export function ProjectCompositionField({
  folderTree,
  existingNodes = EMPTY_NODES,
  disabled = false,
  selection: controlledSelection,
  onSelectionChange,
  onChange,
  worksContext,
  renderWorksStep,
}: {
  folderTree: ProjectFolderTree | null | undefined;
  /** Существующие папки проекта (для пометки «уже есть» при повторном запуске). */
  existingNodes?: readonly ProjectNode[];
  disabled?: boolean;
  /** Управляемое состояние выбора (сохраняет ввод при переключении страниц формы, #468 п.4). */
  selection?: CompositionSelection | null;
  onSelectionChange?: (next: CompositionSelection) => void;
  onChange: (
    input: ProjectCompositionInput,
    preview: readonly PreviewFolderItem[],
    meta: CompositionFieldMeta,
  ) => void;
  /** Контекст превью стартовых работ (включает встроенную вкладку «Исполнители и сроки», #38 п.16). */
  worksContext?: {
    typeId: string;
    projectId?: string;
    customFields?: CustomFieldValues;
  };
  /** Пользовательский слот вкладки «Исполнители и сроки» (опционально). */
  renderWorksStep?: (preview: readonly PreviewFolderItem[]) => ReactNode;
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
  // Стабилизируем метки справочников по содержимому, а не по ссылке массива useQueries (иначе цикл ререндера).
  const dictStamp = dictQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.length ?? 0}`).join('|');
  const optionLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of dictQueries) {
      for (const item of q.data ?? []) {
        if (item.isActive) map.set(item.id, item.name);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- обновляем только при реальной смене данных справочников
  }, [dictStamp]);

  const treeKey = useMemo(() => JSON.stringify(folderTree ?? []), [folderTree]);
  const [localSelection, setLocalSelection] = useState<CompositionSelection>(() =>
    initCompositionSelection(folderTree),
  );
  const [prevKey, setPrevKey] = useState(treeKey);
  if (treeKey !== prevKey) {
    setPrevKey(treeKey);
    const fresh = initCompositionSelection(folderTree);
    setLocalSelection(fresh);
    if (controlledSelection === undefined) {
      // локальный режим уже обновлён
    }
  }
  const selection = controlledSelection ?? localSelection;
  const updateSelection = (
    updater: CompositionSelection | ((prev: CompositionSelection) => CompositionSelection),
  ) => {
    const next = typeof updater === 'function' ? updater(selection) : updater;
    if (onSelectionChange) onSelectionChange(next);
    else setLocalSelection(next);
  };

  const [tab, setTab] = useState<'select' | 'preview' | 'works'>('select');
  const workOverrides = useMemo(() => selection.workOverrides ?? [], [selection.workOverrides]);

  const preview = useMemo(() => {
    if (!folderTree || folderTree.length === 0) return [];
    return buildCompositionPreview({ folderTree, selection, existingNodes, optionLabels });
  }, [folderTree, selection, existingNodes, optionLabels]);

  const worksPreview = useCompositionWorksPreview({
    worksContext,
    preview,
    overrides: workOverrides,
  });

  const hasMissingOwnRowFields = useMemo(
    () => hasMissingCompositionRowFields({ folderTree, selection, kindsById, nodeFieldDefs }),
    [folderTree, selection, kindsById, nodeFieldDefs],
  );
  // Fail-closed: пока стартовые работы считаются или упали с ошибкой, отправка формы заблокирована.
  const worksIncomplete =
    Boolean(worksContext?.typeId) &&
    (worksPreview.loading || worksPreview.error || worksPreview.hasMissingAssignees);
  const hasMissingRowFields = hasMissingOwnRowFields || worksIncomplete;
  const newCount = useMemo(() => preview.filter((p) => !p.alreadyExists).length, [preview]);

  const lastEmittedRef = useRef<string | null>(null);
  useEffect(() => {
    const baseInput = previewToCompositionInput(preview);
    const input: ProjectCompositionInput =
      worksPreview.validOverrides.length > 0
        ? { ...baseInput, workOverrides: worksPreview.validOverrides }
        : baseInput;
    const meta: CompositionFieldMeta = { newCount, hasMissingRowFields };
    const serialized = JSON.stringify({ input, meta });
    if (lastEmittedRef.current === serialized) return;
    lastEmittedRef.current = serialized;
    onChange(input, preview, meta);
  }, [preview, worksPreview.validOverrides, newCount, hasMissingRowFields, onChange]);

  // Если дерева папок нет, но есть стартовые работы уровня проекта — показываем вкладку исполнителей напрямую.
  if (!folderTree || folderTree.length === 0) {
    if (worksContext?.typeId && (worksPreview.items.length > 0 || worksPreview.error)) {
      return (
        <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3.5">
          {worksPreview.hasMissingAssignees ? (
            <span className="text-xs text-danger">{c.missingWorkAssigneesHint}</span>
          ) : null}
          <CompositionWorksStep
            items={worksPreview.items}
            loading={worksPreview.loading}
            error={worksPreview.error}
            disabled={disabled}
            overrides={worksPreview.validOverrides}
            onOverridesChange={(next: ProjectCompositionWorkOverride[]) =>
              updateSelection((prev) => ({ ...prev, workOverrides: next }))
            }
          />
        </div>
      );
    }
    return (
      <div className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">
        {c.noTreeHint}
      </div>
    );
  }

  const hasWorksTab = Boolean(worksContext?.typeId || renderWorksStep);
  const tabOptions: { value: 'select' | 'preview' | 'works'; label: string }[] = [
    { value: 'select', label: c.tabSelect },
    { value: 'preview', label: `${c.tabPreview} (${newCount})` },
    ...(hasWorksTab ? [{ value: 'works' as const, label: c.tabWorks }] : []),
  ];

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<'select' | 'preview' | 'works'>
          value={tab}
          options={tabOptions}
          layout="grid"
          onChange={setTab}
        />
        {hasMissingOwnRowFields ? (
          <span className="text-xs text-danger">{c.missingRowFieldsHint}</span>
        ) : worksPreview.hasMissingAssignees ? (
          <span className="text-xs text-danger">{c.missingWorkAssigneesHint}</span>
        ) : null}
      </div>

      {tab === 'select' ? (
        <CompositionSelectStep
          folderTree={folderTree}
          kindsById={kindsById}
          nodeFieldDefs={nodeFieldDefs}
          selection={selection}
          disabled={disabled}
          onChange={updateSelection}
        />
      ) : tab === 'preview' ? (
        <CompositionPreviewStep
          folderTree={folderTree}
          kindsById={kindsById}
          nodeFieldDefs={nodeFieldDefs}
          preview={preview}
          disabled={disabled}
          onRemove={(tempId) =>
            updateSelection((prev) => ({
              ...prev,
              removedTempIds: [...prev.removedTempIds, tempId],
            }))
          }
          onAddExtra={(extra) =>
            updateSelection((prev) => ({
              ...prev,
              extraFolders: [...prev.extraFolders, extra],
            }))
          }
        />
      ) : renderWorksStep ? (
        renderWorksStep(preview)
      ) : worksContext?.typeId ? (
        <CompositionWorksStep
          items={worksPreview.items}
          loading={worksPreview.loading}
          error={worksPreview.error}
          disabled={disabled}
          overrides={worksPreview.validOverrides}
          onOverridesChange={(next: ProjectCompositionWorkOverride[]) =>
            updateSelection((prev) => ({ ...prev, workOverrides: next }))
          }
        />
      ) : null}
    </div>
  );
}
