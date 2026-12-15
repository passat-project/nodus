import { useMemo, useState, type ReactNode } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  ui,
  type ActorToken,
  type SavedView,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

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
import { MobileFilterField } from './mobile-filter-field.js';
import { MobileFilterFieldEnhanced } from './mobile-filter-field-enhanced.js';
import {
  MobileFilterDrillDown,
  MobileFilterPresetsStrip,
  MobileFilterRemovedFields,
} from './mobile-filter-parts.js';
import { MobileAddFieldSheet, MobileAdvancedFilterSheet } from './mobile-filter-subsheets.js';
import { MobileFilterWorkspacePresets } from './mobile-filter-workspace-presets.js';
import { MobileSubjectPickerSheet } from './mobile-subject-picker-sheet.js';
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

  const exitDrill = () => {
    setDrillDefId(null);
    setOptionQuery('');
  };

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
      <AdaptiveSheet
        open={drillDef !== null}
        onOpenChange={(next) => (next ? undefined : exitDrill())}
        title={drillDef?.label ?? ''}
        overlay={false}
      >
        {drillDef ? (
          <MobileFilterDrillDown
            def={drillDef}
            value={filters[drillDef.id]}
            query={optionQuery}
            onQueryChange={setOptionQuery}
            onSelect={(nextVal) => {
              toolbar.setFilter(drillDef.id, nextVal);
              exitDrill();
            }}
          />
        ) : null}
      </AdaptiveSheet>

      {workspace ? (
        <>
          <MobileSubjectPickerSheet
            open={subjectDef !== null}
            title={subjectDef?.label ?? ''}
            tokens={subjectTokens}
            labels={subjectCond?.labels}
            onChange={(nextTokens, nextLabels) => {
              if (!subjectDef) return;
              if (nextTokens.length === 0) toolbar.setFilter(subjectDef.id, undefined);
              else
                toolbar.setFilter(subjectDef.id, {
                  __cond: true,
                  op: subjectOp,
                  value: nextTokens,
                  labels: nextLabels,
                });
            }}
            onClose={() => setSubjectDefId(null)}
          />
          <MobileAddFieldSheet
            open={addFieldOpen}
            onClose={() => setAddFieldOpen(false)}
            defs={defs}
            visibleIds={workspace.visibleFieldIds}
            onToggleField={(id, show) =>
              show ? workspace.addVisibleField(id) : workspace.hideVisibleField(id)
            }
          />
          {workspace.advancedEnabled ? (
            <MobileAdvancedFilterSheet
              open={advancedOpen}
              onClose={() => setAdvancedOpen(false)}
              workspace={workspace}
              defs={defs}
              fieldKeyMap={fieldKeyMap}
              reverseKeyMap={reverseKeyMap}
              extSections={advancedExtSections ?? ext?.sections}
              onExportCsv={onExportCsv ?? ext?.onExportCsv}
              onApplied={() => handleOpenChange(false)}
            />
          ) : null}
        </>
      ) : null}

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

        <div className="flex flex-col gap-1 px-4 py-2">
          {workspace && (workspace.hasComplexTree || hasActiveExt) ? (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-muted/60 px-3 py-2 text-xs text-foreground">
              <span>{filtersStrings.panel.complexActiveBanner}</span>
              {workspace.advancedEnabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-primary"
                  onClick={() => setAdvancedOpen(true)}
                >
                  {filtersStrings.panel.openAdvanced}
                </Button>
              ) : null}
            </div>
          ) : null}

          {visibleDefs.map((def, index) => {
            if (workspace) {
              return (
                <MobileFilterFieldEnhanced
                  key={def.id}
                  def={def}
                  value={toolbar.filters[def.id]}
                  onChange={(v) => toolbar.setFilter(def.id, v)}
                  onHide={
                    def.type === 'toggle' ? undefined : () => workspace.hideVisibleField(def.id)
                  }
                  onOpenSelect={() => {
                    setOptionQuery('');
                    setDrillDefId(def.id);
                  }}
                  onOpenSubjectPicker={() => setSubjectDefId(def.id)}
                />
              );
            }
            const newGroup = def.group !== undefined && def.group !== visibleDefs[index - 1]?.group;
            return (
              <div key={def.id} className="flex flex-col gap-3">
                {newGroup ? (
                  <div className={cn(index > 0 && 'pt-3')}>
                    <NodeLabel label={def.group!} />
                  </div>
                ) : null}
                <MobileFilterField
                  def={def}
                  value={toolbar.filters[def.id]}
                  onChange={(v) => toolbar.setFilter(def.id, v)}
                  onOpenSelect={() => {
                    setOptionQuery('');
                    setDrillDefId(def.id);
                  }}
                />
              </div>
            );
          })}

          {workspace ? (
            <div className="mt-2 flex flex-col gap-2 border-t border-border/60 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 gap-1.5 rounded-xl px-3.5 text-sm"
                  onClick={() => setAddFieldOpen(true)}
                >
                  <Plus className="size-4" strokeWidth={1.75} />
                  {filtersStrings.panel.addField}
                </Button>
                {workspace.advancedEnabled ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-10 gap-1.5 rounded-xl px-3 text-sm text-muted-foreground"
                    onClick={() => setAdvancedOpen(true)}
                  >
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                    {filtersStrings.panel.advancedFilterLink}
                  </Button>
                ) : null}
              </div>
              {workspace.canManageCompanyDefaults && onOpenApplyForAll ? (
                <button
                  type="button"
                  onClick={() => {
                    handleOpenChange(false);
                    onOpenApplyForAll();
                  }}
                  className="min-h-10 self-start rounded-lg px-2 text-left text-xs text-muted-foreground active:bg-accent active:text-foreground"
                >
                  {filtersStrings.panel.applyForAllBtn}
                </button>
              ) : null}
            </div>
          ) : null}

          <MobileFilterRemovedFields
            fieldIds={ext?.removedFieldIds ?? []}
            onClear={(fieldId) => toolbar.setFilter(fieldId, undefined)}
          />
        </div>
      </div>
    </AdaptiveSheet>
  );
}
