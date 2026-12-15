import { useMemo, useState, type ReactNode } from 'react';
import { BUILTIN_TASK_RECENT_14D_ID, ui, type ActorToken, type SavedView } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import type { FilterPanelExt } from './filter-panel.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import {
  isActiveFilter,
  isFilterConditionValue,
  type FilterFieldDef,
  type FilterState,
  type FilterValue,
} from './list-filters.js';
import { MobileFilterFieldsBody, MobileFilterSubsheets } from './mobile-filter-panel-body.js';
import { MobileFilterPresetsStrip } from './mobile-filter-parts.js';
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
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  advancedExtSections?: ReactNode;
  onExportCsv?: () => void;
  hasActiveExt?: boolean;
  onOpenApplyForAll?: () => void;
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
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  onExportCsv,
  hasActiveExt,
  onOpenApplyForAll,
}: MobileFilterSheetProps<T>) {
  const [drillDefId, setDrillDefId] = useState<string | null>(null);
  const [subjectDefId, setSubjectDefId] = useState<string | null>(null);
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [optionQuery, setOptionQuery] = useState('');
  const [filters, setFilters] = useState<FilterState>(() => ({ ...applied.filters }));
  const [draftViewId, setDraftViewId] = useState<string | null>(workspace?.activeViewId ?? null);
  const [draftBuiltinId, setDraftBuiltinId] = useState<string | null>(
    workspace?.activeBuiltinId ?? null,
  );
  const [resetExt, setResetExt] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);

  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setFilters({ ...applied.filters });
      setDraftViewId(workspace?.activeViewId ?? null);
      setDraftBuiltinId(workspace?.activeBuiltinId ?? null);
      setResetExt(false);
      setDrillDefId(null);
      setSubjectDefId(null);
      setAddFieldOpen(false);
      setAdvancedOpen(false);
      setOptionQuery('');
    }
  }

  /** Локальный черновик тулбара внутри шторки (применяется по кнопке «Готово»). */
  const toolbar = {
    filters,
    presets: applied.presets,
    setFilters: (next: FilterState) => {
      setResetExt(false);
      setDraftViewId(null);
      setDraftBuiltinId(null);
      setFilters(next);
    },
    setFilter: (id: string, value: FilterValue) => {
      setResetExt(false);
      setDraftViewId(null);
      if (id === CLOSED_SLICE_FIELD_ID && !isActiveFilter(value)) setDraftBuiltinId(null);
      setFilters((current) => {
        const next = { ...current };
        if (isActiveFilter(value)) next[id] = value;
        else delete next[id];
        return next;
      });
    },
  };

  // В режиме workspace показываем только выбранные видимые поля + активные заполненные поля.
  const visibleDefs = useMemo(() => {
    if (!workspace) return defs.filter((d) => !d.hidden);
    const byId = new Map(defs.map((d) => [d.id, d]));
    const seen = new Set<string>();
    const list: FilterFieldDef<T>[] = [];
    for (const id of workspace.visibleFieldIds) {
      const def = byId.get(id);
      if (def && !def.hidden && !seen.has(id)) {
        seen.add(id);
        list.push(def);
      }
    }
    for (const def of defs) {
      if (def.hidden || seen.has(def.id)) continue;
      if (isActiveFilter(filters[def.id])) {
        seen.add(def.id);
        list.push(def);
      }
    }
    return list;
  }, [defs, filters, workspace]);

  const allPresets = [...builtinPresets, ...toolbar.presets];
  const drillDef = drillDefId ? (defs.find((d) => d.id === drillDefId) ?? null) : null;
  const subjectDef = subjectDefId ? (defs.find((d) => d.id === subjectDefId) ?? null) : null;
  const hasAnyActive =
    defs.some((d) => isActiveFilter(filters[d.id])) ||
    Boolean(workspace?.hasComplexTree) ||
    (ext?.removedFieldIds?.length ?? 0) > 0;

  /** Закрывает основную шторку и сбрасывает вложенные подэкраны. */
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setDrillDefId(null);
      setSubjectDefId(null);
      setAddFieldOpen(false);
      setAdvancedOpen(false);
      setOptionQuery('');
    }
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
    if (builtinId === BUILTIN_TASK_RECENT_14D_ID) {
      setFilters({ [CLOSED_SLICE_FIELD_ID]: '14' });
      return;
    }
    const found = builtinPresets.find((p) => p.id === builtinId);
    setFilters(found ? { ...found.state } : {});
  };

  /** Применяет сохранённое представление и закрывает шторку. */
  const handleSelectWorkspaceView = (view: SavedView) => {
    workspace?.applySavedView(view);
    handleOpenChange(false);
  };

  const subjectVal = subjectDef ? filters[subjectDef.id] : undefined;
  const subjectCond = isFilterConditionValue(subjectVal) ? subjectVal : null;
  const subjectOp = subjectCond?.op === 'not_in' ? 'not_in' : 'in';
  const subjectTokens: readonly ActorToken[] = Array.isArray(subjectCond?.value)
    ? (subjectCond.value as readonly ActorToken[])
    : typeof subjectVal === 'string' && subjectVal.length > 0
      ? [subjectVal === 'me' ? { kind: 'me' } : { kind: 'user', id: subjectVal }]
      : [];

  const footer = (
    <div className="flex items-center gap-2.5">
      <Button
        type="button"
        variant="outline"
        disabled={!hasAnyActive}
        className="h-11 px-4"
        onClick={() => {
          setFilters({});
          setDraftViewId(null);
          setDraftBuiltinId(null);
          setResetExt(true);
        }}
      >
        {ui.filters.reset}
      </Button>
      <Button
        type="button"
        className="h-11 flex-1"
        onClick={() => {
          if (resetExt) {
            ext?.onReset?.();
            if (workspace) workspace.resetAll();
            else applied.setFilters(filters);
          } else if (workspace && draftBuiltinId) {
            workspace.applyBuiltin(draftBuiltinId);
          } else {
            applied.setFilters(filters);
          }
          handleOpenChange(false);
        }}
      >
        {ui.mobile.sheet.filtersDone}
      </Button>
    </div>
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
        onSelectDrill={(id, nextVal) => toolbar.setFilter(id, nextVal)}
        workspace={workspace}
        subjectDef={subjectDef}
        subjectTokens={subjectTokens}
        subjectLabels={subjectCond?.labels}
        subjectOp={subjectOp}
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
          onOpenSelect={(id) => {
            setOptionQuery('');
            setDrillDefId(id);
          }}
          onOpenSubjectPicker={(id) => setSubjectDefId(id)}
          onOpenAddField={() => setAddFieldOpen(true)}
          onOpenAdvanced={() => setAdvancedOpen(true)}
          onOpenApplyForAll={onOpenApplyForAll}
          onCloseParent={() => handleOpenChange(false)}
          removedFieldIds={ext?.removedFieldIds ?? []}
        />
      </div>
    </AdaptiveSheet>
  );
}
