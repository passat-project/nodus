import { lazy, Suspense, type ReactNode } from 'react';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { filtersStrings, type ActorToken, type FilterGroup, type FilterOp } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import type { FilterPanelExt } from './filter-panel.js';
import type { FilterFieldDef, FilterState, FilterValue } from './list-filters.js';
import { MobileFilterField } from './mobile-filter-field.js';
import { MobileFilterFieldEnhanced } from './mobile-filter-field-enhanced.js';
import { MobileFilterDrillDown, MobileFilterRemovedFields } from './mobile-filter-parts.js';
import type {
  MobileAddFieldSheet as MobileAddFieldSheetType,
  MobileAdvancedFilterSheet as MobileAdvancedFilterSheetType,
} from './mobile-filter-subsheets.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

/** Ленивая загрузка мобильных подшторок фильтров для разгрузки стартового чанка (#1319). */
const LazyMobileAddFieldSheet = lazy(() =>
  import('./mobile-filter-subsheets.js').then((m) => ({ default: m.MobileAddFieldSheet })),
) as unknown as typeof MobileAddFieldSheetType;

const LazyMobileAdvancedFilterSheet = lazy(() =>
  import('./mobile-filter-subsheets.js').then((m) => ({ default: m.MobileAdvancedFilterSheet })),
) as unknown as typeof MobileAdvancedFilterSheetType;

const LazyMobileSubjectPickerSheet = lazy(() =>
  import('./mobile-subject-picker-sheet.js').then((m) => ({
    default: m.MobileSubjectPickerSheet,
  })),
);

/** Вложенные мобильные шторки выбора опций, субъектов, добавления поля и расширенного фильтра. */
export function MobileFilterSubsheets<T>({
  drillDef,
  filters,
  optionQuery,
  setOptionQuery,
  exitDrill,
  onSelectDrill,
  workspace,
  onHideField,
  subjectDef,
  subjectTokens,
  subjectLabels,
  subjectOp,
  onClearSubject,
  onUpdateSubject,
  onCloseSubject,
  addFieldOpen,
  onCloseAddField,
  defs,
  advancedOpen,
  onCloseAdvanced,
  initialTree,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  advancedExtSections,
  ext,
  onExportCsv,
  onAppliedAdvanced,
}: {
  drillDef: FilterFieldDef<T> | null;
  filters: FilterState;
  optionQuery: string;
  setOptionQuery: (q: string) => void;
  exitDrill: () => void;
  onSelectDrill: (fieldId: string, nextVal: FilterValue) => void;
  workspace?: FilterWorkspaceState;
  onHideField: (fieldId: string) => void;
  subjectDef: FilterFieldDef<T> | null;
  subjectTokens: readonly ActorToken[];
  subjectLabels?: Readonly<Record<string, string>>;
  subjectOp: 'in' | 'not_in';
  onClearSubject: (fieldId: string) => void;
  onUpdateSubject: (
    fieldId: string,
    op: 'in' | 'not_in',
    tokens: ActorToken[],
    labels: Record<string, string>,
  ) => void;
  onCloseSubject: () => void;
  addFieldOpen: boolean;
  onCloseAddField: () => void;
  defs: FilterFieldDef<T>[];
  advancedOpen: boolean;
  onCloseAdvanced: () => void;
  initialTree?: FilterGroup | null;
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  advancedExtSections?: ReactNode;
  ext?: FilterPanelExt;
  onExportCsv?: () => void;
  onAppliedAdvanced: () => void;
}) {
  return (
    <>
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
              onSelectDrill(drillDef.id, nextVal);
              exitDrill();
            }}
          />
        ) : null}
      </AdaptiveSheet>

      {workspace ? (
        <Suspense fallback={null}>
          {subjectDef ? (
            <LazyMobileSubjectPickerSheet
              open
              title={subjectDef.label}
              tokens={subjectTokens}
              labels={subjectLabels}
              onChange={(nextTokens, nextLabels) => {
                if (nextTokens.length === 0) onClearSubject(subjectDef.id);
                else onUpdateSubject(subjectDef.id, subjectOp, nextTokens, nextLabels);
              }}
              onClose={onCloseSubject}
            />
          ) : null}
          {addFieldOpen ? (
            <LazyMobileAddFieldSheet
              open
              onClose={onCloseAddField}
              defs={defs}
              visibleIds={workspace.visibleFieldIds}
              onToggleField={(id, show) => (show ? workspace.addVisibleField(id) : onHideField(id))}
            />
          ) : null}
          {workspace.advancedEnabled && advancedOpen ? (
            <LazyMobileAdvancedFilterSheet
              open
              onClose={onCloseAdvanced}
              workspace={workspace}
              defs={defs}
              initialTree={initialTree}
              excludeFieldIds={excludeFieldIds}
              fieldKeyMap={fieldKeyMap}
              reverseKeyMap={reverseKeyMap}
              extSections={advancedExtSections ?? ext?.sections}
              onExportCsv={onExportCsv ?? ext?.onExportCsv}
              onApplied={onAppliedAdvanced}
            />
          ) : null}
        </Suspense>
      ) : null}
    </>
  );
}

/** Основная область полей и действий рабочего пространства в мобильной шторке фильтров. */
export function MobileFilterFieldsBody<T>({
  workspace,
  hasActiveExt,
  visibleDefs,
  filters,
  setFilter,
  onHideField,
  onOpenSelect,
  onOpenSubjectPicker,
  onOpenAddField,
  onOpenAdvanced,
  onOpenApplyForAll,
  onCloseParent,
  removedFieldIds,
}: {
  workspace?: FilterWorkspaceState;
  hasActiveExt?: boolean;
  visibleDefs: FilterFieldDef<T>[];
  filters: FilterState;
  setFilter: (id: string, value: FilterValue) => void;
  onHideField?: (fieldId: string) => void;
  onOpenSelect: (fieldId: string, op?: FilterOp) => void;
  onOpenSubjectPicker: (fieldId: string, op?: FilterOp) => void;
  onOpenAddField: () => void;
  onOpenAdvanced: () => void;
  onOpenApplyForAll?: () => void;
  onCloseParent: () => void;
  removedFieldIds: readonly string[];
}) {
  return (
    <div className="flex flex-col gap-1 px-4 py-2">
      {workspace && (workspace.hasComplexTree || hasActiveExt) ? (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-muted/60 px-3 py-2 text-xs text-foreground">
          <span>{filtersStrings.panel.complexActiveBanner}</span>
          {workspace.advancedEnabled ? (
            <Button
              type="button"
              variant="ghost"
              className="h-8 px-2.5 text-xs text-primary"
              onClick={onOpenAdvanced}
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
              value={filters[def.id]}
              actorLabels={workspace.actorLabels}
              onChange={(v) => setFilter(def.id, v)}
              onHide={
                def.type === 'toggle'
                  ? undefined
                  : () => (onHideField ? onHideField(def.id) : workspace.hideVisibleField(def.id))
              }
              onOpenSelect={(op) => onOpenSelect(def.id, op)}
              onOpenSubjectPicker={(op) => onOpenSubjectPicker(def.id, op)}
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
              value={filters[def.id]}
              onChange={(v) => setFilter(def.id, v)}
              onOpenSelect={() => onOpenSelect(def.id)}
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
              onClick={onOpenAddField}
            >
              <Plus className="size-4" strokeWidth={1.75} />
              {filtersStrings.panel.addField}
            </Button>
            {workspace.advancedEnabled ? (
              <Button
                type="button"
                variant="ghost"
                className="h-10 gap-1.5 rounded-xl px-3 text-sm text-muted-foreground"
                onClick={onOpenAdvanced}
              >
                <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                {filtersStrings.panel.advancedFilterLink}
              </Button>
            ) : null}
          </div>
          {(workspace.canCreateCompanyFilter ?? workspace.canManageCompanyDefaults) &&
          onOpenApplyForAll ? (
            <button
              type="button"
              onClick={() => {
                onCloseParent();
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
        fieldIds={removedFieldIds}
        onClear={(fieldId) => setFilter(fieldId, undefined)}
      />
    </div>
  );
}
