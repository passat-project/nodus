import { Search, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import {
  filterSmartSearch,
  filtersStrings,
  listsStrings,
  ui,
  type FilterGroup,
  type FilterRule,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { operatorsForFieldType } from './advanced-filter-rule-row.js';
import { AdvancedFilterRulesBuilder } from './advanced-filter-rules-builder.js';
import { sanitizeFilterTree } from './advanced-filter-sanitize.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

/**
 * Вложенный лист «+ Добавить поле» для мобильной шторки фильтров (`overlay={false}`, #1319):
 * поиск по названию и чекбоксы видимости, разделённые на «Основные поля» и «Атрибуты».
 */
export function MobileAddFieldSheet<T>({
  open,
  onClose,
  defs,
  visibleIds,
  onToggleField,
}: {
  open: boolean;
  onClose: () => void;
  defs: readonly FilterFieldDef<T>[];
  visibleIds: readonly string[];
  onToggleField: (fieldId: string, show: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const p = filtersStrings.panel;
  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const q = search.trim();

  const eligible = useMemo(() => {
    const visibleDefs = defs.filter((d) => !d.hidden);
    return q ? filterSmartSearch(visibleDefs, q, (d) => d.label) : visibleDefs;
  }, [defs, q]);
  const systemDefs = useMemo(() => eligible.filter((d) => !d.id.startsWith('cf.')), [eligible]);
  const customDefs = useMemo(() => eligible.filter((d) => d.id.startsWith('cf.')), [eligible]);

  const handleClose = () => {
    setSearch('');
    onClose();
  };

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      title={p.addField}
      overlay={false}
      footer={
        <Button type="button" className="h-11 w-full" onClick={handleClose}>
          {ui.mobile.sheet.filtersDone}
        </Button>
      }
    >
      <div className="flex flex-col">
        <div className="sticky top-0 z-10 border-b border-border/60 bg-popover px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={p.addFieldSearch}
              aria-label={p.addFieldSearch}
              className="h-10 rounded-xl pr-10 pl-9 text-base"
            />
            {search ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => setSearch('')}
                aria-label={ui.filters.reset}
                className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4">
          {systemDefs.length > 0 ? (
            <div className="flex flex-col gap-1">
              <NodeLabel label={p.systemFieldsGroup} />
              {systemDefs.map((d) => {
                const checked = visibleSet.has(d.id);
                return (
                  <label
                    key={d.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-sm active:bg-accent"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) => onToggleField(d.id, v === true)}
                    />
                    <span className="min-w-0 flex-1 text-foreground">{d.label}</span>
                  </label>
                );
              })}
            </div>
          ) : null}

          {customDefs.length > 0 ? (
            <div className="flex flex-col gap-1">
              <NodeLabel label={p.customFieldsGroup} />
              {customDefs.map((d) => {
                const checked = visibleSet.has(d.id);
                return (
                  <label
                    key={d.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-sm active:bg-accent"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) => onToggleField(d.id, v === true)}
                    />
                    <span className="min-w-0 flex-1 text-foreground">{d.label}</span>
                  </label>
                );
              })}
            </div>
          ) : null}

          {eligible.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
          ) : null}
        </div>
      </div>
    </AdaptiveSheet>
  );
}

/**
 * Вложенный лист «Расширенный фильтр (И/ИЛИ)» поверх мобильной шторки (`overlay={false}`, #1319):
 * конструктор правил И/ИЛИ, секции Группировки/Итогов и выгрузка CSV без двойного затемнения.
 */
export function MobileAdvancedFilterSheet<T>({
  open,
  onClose,
  workspace,
  defs,
  initialTree,
  excludeFieldIds,
  fieldKeyMap,
  reverseKeyMap,
  extSections,
  onExportCsv,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  workspace: FilterWorkspaceState;
  defs: readonly FilterFieldDef<T>[];
  initialTree?: FilterGroup | null;
  excludeFieldIds?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  extSections?: ReactNode;
  onExportCsv?: () => void;
  onApplied: () => void;
}) {
  const s = filtersStrings.advanced;
  const p = filtersStrings.panel;
  const effectiveExcludeFieldIds =
    excludeFieldIds ??
    (workspace as { excludeFromServerTree?: ReadonlySet<string> }).excludeFromServerTree;
  const startTree = initialTree ??
    workspace.serverFilter.fullTree ?? { kind: 'group', logic: 'and', items: [] };
  const showTaskScope =
    workspace.entity === 'task' && !workspace.projectId && Boolean(workspace.onApplyTaskScope);
  const [tree, setTree] = useState<FilterGroup>(() => startTree);
  const [includeForeignTasks, setIncludeForeignTasks] = useState(
    workspace.defaultTaskScope === 'all',
  );
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setTree(startTree);
      setIncludeForeignTasks(workspace.defaultTaskScope === 'all');
    }
  }

  const firstDef = defs.find(
    (d) =>
      !d.hidden &&
      d.type !== 'toggle' &&
      d.id !== CLOSED_SLICE_FIELD_ID &&
      !effectiveExcludeFieldIds?.has(d.id),
  );
  /** Создаёт пустое правило для первого доступного поля сущности. */
  const makeBlankRule = (): FilterRule => {
    const uiId = firstDef?.id ?? 'title';
    const field = fieldKeyMap?.[uiId] ?? uiId;
    const op = firstDef ? (operatorsForFieldType(firstDef.type)[0] ?? 'eq') : 'contains';
    return { kind: 'rule', field, op };
  };

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={s.title}
      overlay={false}
      footer={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11 px-4"
            onClick={() => {
              setTree({ kind: 'group', logic: 'and', items: [] });
              setIncludeForeignTasks(false);
            }}
          >
            {filtersStrings.panel.resetAll}
          </Button>
          <Button
            type="button"
            className="h-11 flex-1"
            onClick={() => {
              const cleaned = sanitizeFilterTree(tree);
              const nextTree = cleaned.items.length > 0 ? cleaned : null;
              workspace.applyAdvancedTree(nextTree);
              if (showTaskScope) {
                workspace.onApplyTaskScope?.(includeForeignTasks ? 'all' : 'mine', {
                  activeViewId: null,
                  taskScope: undefined,
                  tree: nextTree,
                });
              }
              onApplied();
            }}
          >
            {s.apply}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        <AdvancedFilterRulesBuilder
          tree={tree}
          defs={defs}
          excludeFieldIds={effectiveExcludeFieldIds}
          fieldKeyMap={fieldKeyMap}
          reverseKeyMap={reverseKeyMap}
          makeBlankRule={makeBlankRule}
          onChange={setTree}
        />

        {showTaskScope || extSections || onExportCsv ? (
          <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
            <NodeLabel label={s.displaySection} />
            {extSections}
            {showTaskScope ? (
              <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-sm text-foreground">
                <Checkbox
                  checked={includeForeignTasks}
                  onCheckedChange={(v) => setIncludeForeignTasks(v === true)}
                />
                <span>{p.includeForeignTasksLabel}</span>
              </label>
            ) : null}
            {onExportCsv ? (
              <Button type="button" variant="outline" className="h-11 w-full" onClick={onExportCsv}>
                {listsStrings.panel.exportCsv}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </AdaptiveSheet>
  );
}
