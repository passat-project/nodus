import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import type {
  NodeKind,
  ProjectCompositionInput,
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
  initCompositionSelection,
  previewToCompositionInput,
  type CompositionSelection,
  type PreviewFolderItem,
} from './composition-model.js';
import { CompositionPreviewStep } from './composition-preview-step.js';
import { CompositionSelectStep } from './composition-select-step.js';

const c = ui.projectScheme.forms.composition;

/**
 * Элемент формы «Состав проекта» (#468 п.6, #38 п.16):
 * объединяет шаг выбора по дереву типа, предпросмотр разросшегося дерева
 * с точечной правкой веток и бейджами «уже есть», а также опциональную
 * третью вкладку «Исполнители и сроки» (подключается в #38).
 */
export function ProjectCompositionField({
  folderTree,
  existingNodes = [],
  disabled = false,
  onChange,
  renderWorksStep,
}: {
  folderTree: ProjectFolderTree | null | undefined;
  /** Существующие папки проекта (для пометки «уже есть» при повторном запуске). */
  existingNodes?: readonly ProjectNode[];
  disabled?: boolean;
  onChange: (input: ProjectCompositionInput, preview: readonly PreviewFolderItem[]) => void;
  /** Опциональная вкладка «Исполнители и сроки» (Ф4/#38). */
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
  const [selection, setSelection] = useState<CompositionSelection>(() =>
    initCompositionSelection(folderTree),
  );
  const [prevKey, setPrevKey] = useState(treeKey);
  if (treeKey !== prevKey) {
    setPrevKey(treeKey);
    setSelection(initCompositionSelection(folderTree));
  }

  const [tab, setTab] = useState<'select' | 'preview' | 'works'>('select');

  const preview = useMemo(() => {
    if (!folderTree || folderTree.length === 0) return [];
    return buildCompositionPreview({ folderTree, selection, existingNodes, optionLabels });
  }, [folderTree, selection, existingNodes, optionLabels]);

  const lastEmittedRef = useRef<string | null>(null);
  useEffect(() => {
    const input = previewToCompositionInput(preview);
    const serialized = JSON.stringify(input);
    if (lastEmittedRef.current === serialized) return;
    lastEmittedRef.current = serialized;
    onChange(input, preview);
  }, [preview, onChange]);

  if (!folderTree || folderTree.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">
        {c.noTreeHint}
      </div>
    );
  }

  const newCount = preview.filter((p) => !p.alreadyExists).length;
  const tabOptions: { value: 'select' | 'preview' | 'works'; label: string }[] = [
    { value: 'select', label: c.tabSelect },
    { value: 'preview', label: `${c.tabPreview} (${newCount})` },
    ...(renderWorksStep ? [{ value: 'works' as const, label: c.tabWorks }] : []),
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
      </div>

      {tab === 'select' ? (
        <CompositionSelectStep
          folderTree={folderTree}
          kindsById={kindsById}
          nodeFieldDefs={nodeFieldDefs}
          selection={selection}
          disabled={disabled}
          onChange={setSelection}
        />
      ) : tab === 'preview' ? (
        <CompositionPreviewStep
          folderTree={folderTree}
          kindsById={kindsById}
          preview={preview}
          disabled={disabled}
          onRemove={(tempId) =>
            setSelection((prev) => ({
              ...prev,
              removedTempIds: [...prev.removedTempIds, tempId],
            }))
          }
          onAddExtra={(extra) =>
            setSelection((prev) => ({
              ...prev,
              extraFolders: [...prev.extraFolders, extra],
            }))
          }
        />
      ) : (
        (renderWorksStep?.(preview) ?? null)
      )}
    </div>
  );
}
