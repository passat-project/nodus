import { useMemo, useState, type ReactNode } from 'react';
import { BUILTIN_TASK_RECENT_14D_ID, ui, type FilterOp, type SavedView } from '@nodus/contracts';

import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import {
  draftFromMobileSheet,
  resolveMobileDraftTree,
  type ApplyForAllDraft,
} from './apply-defaults-target.js';
import type { FilterPanelExt } from './filter-panel.js';
import { CLOSED_SLICE_FIELD_ID, filterStateToFilterTree } from './filter-tree-codec.js';
import {
  isActiveFilter,
  type FilterFieldDef,
  type FilterState,
  type FilterValue,
} from './list-filters.js';
import { MobileFilterFieldsBody, MobileFilterSubsheets } from './mobile-filter-panel-body.js';
import { MobileFilterPresetsStrip, MobileFilterSheetFooter } from './mobile-filter-parts.js';
import { computeMobileVisibleDefs, readSubjectDraft } from './mobile-filter-range-fields.js';
import { MobileFilterWorkspacePresets } from './mobile-filter-workspace-presets.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset, ListToolbarState } from './use-list-toolbar.js';

export interface MobileFilterSheetProps<T> {
  /** Открыта ли шторка фильтров. */
  open: boolean;
  /** Изменение видимости шторки. */
  onOpenChange: (open: boolean) => void;
  /** Состояние строки инструментов и фильтров. */
  toolbar: ListToolbarState;
  /** Реестр полей фильтра. */
  defs: FilterFieldDef<T>[];
  /** Встроенные пресеты. */
  builtinPresets: FilterPreset[];
  /** Опциональное расширение (сброс / удалённые атрибуты). */
  ext?: FilterPanelExt;
  /** Новое серверное рабочее пространство фильтров (#1319). */
  workspace?: FilterWorkspaceState;
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  advancedExtSections?: ReactNode;
  onExportCsv?: () => void;
  hasActiveExt?: boolean;
  onOpenApplyForAll?: (draft?: ApplyForAllDraft) => void;
}

/**
 * Полноширинная мобильная шторка фильтров (`< 768px`, #1283, #1319):
 * - строго одноколоночная раскладка, цели ≥ 44px, липкий футер «Сбросить» + «Готово»;
 * - в режиме `workspace`: лента серверных/общих/готовых фильтров со скрепкой и сохранением,
 *   только выбранные видимые поля + «+ Добавить поле», простые операторы,
 *   вложенный `MobileSubjectPickerSheet` (без двойного overlay) и «Расширенный фильтр (И/ИЛИ)».
 */
export function MobileFilterSheet<T>({
  open,
  onOpenChange,
  toolbar: applied,
  defs,
  builtinPresets,
  ext,
  workspace,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  onOpenApplyForAll,
}: MobileFilterSheetProps<T>) {
  const [drillDefId, setDrillDefId] = useState<string | null>(null);
  const [drillOp, setDrillOp] = useState<FilterOp>('eq');
  const [subjectDefId, setSubjectDefId] = useState<string | null>(null);
  const [subjectDraftOp, setSubjectDraftOp] = useState<'in' | 'not_in'>('in');
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [optionQuery, setOptionQuery] = useState('');
  const [filters, setFilters] = useState<FilterState>(() => ({ ...applied.filters }));
  const [draftViewId, setDraftViewId] = useState<string | null>(workspace?.activeViewId ?? null);
  const [draftBuiltinId, setDraftBuiltinId] = useState<string | null>(
    workspace?.activeBuiltinId ?? null,
  );
  const [resetExt, setResetExt] = useState(false);
  /** Признак изменения черновика пользователем внутри открытой шторки. */
  const [draftDirty, setDraftDirty] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);

  const resetSubscreens = () => {
    setDrillDefId(null);
    setSubjectDefId(null);
    setAddFieldOpen(false);
    setAdvancedOpen(false);
    setOptionQuery('');
  };

  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setFilters({ ...applied.filters });
      setDraftViewId(workspace?.activeViewId ?? null);
      setDraftBuiltinId(workspace?.activeBuiltinId ?? null);
      setResetExt(false);
      setDraftDirty(false);
      resetSubscreens();
    }
  }

  /** Локальный черновик тулбара внутри шторки (применяется по кнопке «Готово»). */
  const toolbar = {
    filters,
    presets: applied.presets,
    setFilters: (next: FilterState) => {
      setResetExt(false);
      setDraftDirty(true);
      setDraftViewId(null);
      setDraftBuiltinId(null);
      setFilters(next);
    },
    setFilter: (id: string, value: FilterValue) => {
      setResetExt(false);
      setDraftDirty(true);
      setDraftViewId(null);
      setDraftBuiltinId(null);
      setFilters((current) => {
        const next = { ...current };
        if (isActiveFilter(value)) next[id] = value;
        else delete next[id];
        return next;
      });
    },
  };

  const effectiveExcludeFieldIds =
    excludeFieldIds ??
    (workspace as { excludeFromServerTree?: ReadonlySet<string> } | undefined)
      ?.excludeFromServerTree;
  const rawDraftTree = useMemo(
    () =>
      workspace
        ? filterStateToFilterTree(filters, defs, {
            excludeFieldIds: effectiveExcludeFieldIds,
            fieldKeyMap,
            includeToggles: workspace.entity === 'meeting',
          })
        : null,
    [defs, effectiveExcludeFieldIds, fieldKeyMap, filters, workspace],
  );
  const draftTree = resolveMobileDraftTree({ draftDirty, workspace, rawDraftTree });

  /** Скрывает поле из шторки без сброса применённого состояния до «Готово».
   *  Пустое поле не трогает черновик: иначе `toolbar.setFilter` помечает его
   *  изменённым и сбрасывает draftViewId/draftBuiltinId — и «Готово» гасит
   *  активный сложный фильтр (#1746). */
  const handleHideField = (id: string) => {
    if (isActiveFilter(filters[id])) {
      toolbar.setFilter(id, undefined);
    }
    workspace?.setVisibleFields(workspace.visibleFieldIds.filter((f) => f !== id));
  };

  // В режиме workspace показываем только выбранные видимые поля + активные заполненные поля.
  const visibleDefs = useMemo(
    () => computeMobileVisibleDefs(defs, workspace?.visibleFieldIds, filters),
    [defs, filters, workspace?.visibleFieldIds],
  );

  const allPresets = [...builtinPresets, ...toolbar.presets];
  const drillDef = drillDefId ? (defs.find((d) => d.id === drillDefId) ?? null) : null;
  const subjectDef = subjectDefId ? (defs.find((d) => d.id === subjectDefId) ?? null) : null;
  const hasAnyActive =
    defs.some((d) => isActiveFilter(filters[d.id])) ||
    Boolean(workspace?.hasComplexTree) ||
    (ext?.removedFieldIds?.length ?? 0) > 0;

  /** Закрывает основную шторку и сбрасывает вложенные подэкраны. */
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) resetSubscreens();
    onOpenChange(nextOpen);
  };

  /** Выходит из вложенного списка значений опции. */
  const exitDrill = () => {
    setDrillDefId(null);
    setOptionQuery('');
  };

  /** Переключает черновик на встроенный пресет рабочего пространства. */
  const handleSelectWorkspaceBuiltin = (builtinId: string) => {
    setDraftViewId(null);
    setDraftBuiltinId(builtinId);
    setResetExt(false);
    setDraftDirty(true);
    setFilters(
      builtinId === BUILTIN_TASK_RECENT_14D_ID
        ? { [CLOSED_SLICE_FIELD_ID]: '14' }
        : { ...(builtinPresets.find((p) => p.id === builtinId)?.state ?? {}) },
    );
  };

  /** Применяет сохранённое представление и закрывает шторку. */
  const handleSelectWorkspaceView = (view: SavedView) => {
    workspace?.applySavedView(view);
    handleOpenChange(false);
  };

  const subjectDraft = readSubjectDraft(
    subjectDef ? filters[subjectDef.id] : undefined,
    subjectDraftOp,
  );
  const handleReset = () => {
    setFilters({});
    setDraftViewId(null);
    setDraftBuiltinId(null);
    setResetExt(true);
    setDraftDirty(true);
  };
  const handleDone = () => {
    if (resetExt) {
      ext?.onReset?.();
      if (workspace) workspace.resetAll();
      else applied.setFilters(filters);
    } else if (workspace && draftDirty && draftBuiltinId) workspace.applyBuiltin(draftBuiltinId);
    else if (draftDirty || !workspace) applied.setFilters(filters);
    handleOpenChange(false);
  };
  const handleApplyForAll = onOpenApplyForAll
    ? () =>
        onOpenApplyForAll(
          draftDirty
            ? draftFromMobileSheet({
                views: workspace?.views,
                draftViewId,
                draftBuiltinId,
                draftTree,
              })
            : undefined,
        )
    : undefined;

  const footer = (
    <MobileFilterSheetFooter
      hasAnyActive={hasAnyActive}
      onReset={handleReset}
      onDone={handleDone}
    />
  );

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={ui.mobile.sheet.filtersTitle}
      footer={footer}
    >
      <MobileFilterSubsheets
        drillDef={drillDef}
        filters={filters}
        optionQuery={optionQuery}
        setOptionQuery={setOptionQuery}
        exitDrill={exitDrill}
        onSelectDrill={(id, nextVal) =>
          toolbar.setFilter(
            id,
            typeof nextVal === 'string' && drillOp === 'ne'
              ? { __cond: true, op: 'ne', value: nextVal }
              : nextVal,
          )
        }
        workspace={workspace}
        onHideField={handleHideField}
        subjectDef={subjectDef}
        subjectTokens={subjectDraft.tokens}
        subjectLabels={subjectDraft.labels}
        subjectOp={subjectDraft.op}
        onClearSubject={(id) => toolbar.setFilter(id, undefined)}
        onUpdateSubject={(id, op, nextTokens, nextLabels) =>
          toolbar.setFilter(id, { __cond: true, op, value: nextTokens, labels: nextLabels })
        }
        onCloseSubject={() => setSubjectDefId(null)}
        addFieldOpen={addFieldOpen}
        onCloseAddField={() => setAddFieldOpen(false)}
        defs={defs}
        advancedOpen={advancedOpen}
        onCloseAdvanced={() => setAdvancedOpen(false)}
        initialTree={draftTree}
        excludeFieldIds={effectiveExcludeFieldIds}
        fieldKeyMap={fieldKeyMap}
        reverseKeyMap={reverseKeyMap}
        advancedExtSections={advancedExtSections}
        ext={ext}
        onExportCsv={onExportCsv}
        onAppliedAdvanced={() => handleOpenChange(false)}
      />

      <div className="flex flex-col">
        {workspace ? (
          <MobileFilterWorkspacePresets
            workspace={workspace}
            builtinPresets={builtinPresets}
            draftFilters={filters}
            draftTree={draftTree}
            draftViewId={draftViewId}
            draftBuiltinId={draftBuiltinId}
            onSelectBuiltin={handleSelectWorkspaceBuiltin}
            onSelectView={handleSelectWorkspaceView}
          />
        ) : (
          <MobileFilterPresetsStrip
            presets={allPresets}
            filters={toolbar.filters}
            onSelect={toolbar.setFilters}
          />
        )}

        <MobileFilterFieldsBody
          workspace={workspace}
          hasActiveExt={hasActiveExt}
          visibleDefs={visibleDefs}
          filters={toolbar.filters}
          setFilter={toolbar.setFilter}
          onHideField={handleHideField}
          onOpenSelect={(id, op) => {
            setOptionQuery('');
            setDrillOp(op === 'ne' ? 'ne' : 'eq');
            setDrillDefId(id);
          }}
          onOpenSubjectPicker={(id, op) => {
            setSubjectDraftOp(op === 'not_in' ? 'not_in' : 'in');
            setSubjectDefId(id);
          }}
          onOpenAddField={() => setAddFieldOpen(true)}
          onOpenAdvanced={() => setAdvancedOpen(true)}
          onOpenApplyForAll={handleApplyForAll}
          onCloseParent={() => handleOpenChange(false)}
          removedFieldIds={ext?.removedFieldIds ?? []}
        />
      </div>
    </AdaptiveSheet>
  );
}
