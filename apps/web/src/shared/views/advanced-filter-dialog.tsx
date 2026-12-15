import { useState, type ReactNode } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  BUILTIN_TASK_RECENT_14D_TREE,
  effectiveFilterTree,
  filtersStrings,
  listsStrings,
  type FilterGroup,
  type FilterRule,
  type SavedView,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { toast } from 'sonner';

import { operatorsForFieldType } from './advanced-filter-rule-row.js';
import { AdvancedFilterRulesBuilder } from './advanced-filter-rules-builder.js';
import { AdvancedFilterSidebar } from './advanced-filter-sidebar.js';
import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

/**
 * Большое окно «Расширенный фильтр» (#1319, §4c):
 * 2 колонки внутри `DialogContent`: слева список сохранённых и готовых фильтров,
 * справа конструктор сложных условий `И / ИЛИ` (до 2 уровней, ≤ 20 правил),
 * Группировка, Итоги, галочка колонок и админские настройки «Для всех».
 */
export function AdvancedFilterDialog<T>({
  open,
  onOpenChange,
  workspace,
  defs,
  initialEditViewId,
  extSections,
  onExportCsv,
  onOpenApplyForAll,
  fieldKeyMap,
  reverseKeyMap,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: FilterWorkspaceState;
  defs: readonly FilterFieldDef<T>[];
  /** Если открыт по карандашу конкретного фильтра из поповера — редактировать именно его. */
  initialEditViewId?: string | null;
  /** Секции «Группировка» и «Итоги» (перенесены целиком из поповера). */
  extSections?: ReactNode;
  onExportCsv?: () => void;
  onOpenApplyForAll?: () => void;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
}) {
  const s = filtersStrings.advanced;
  const p = filtersStrings.panel;

  const [editingViewId, setEditingViewId] = useState<string | null>(workspace.activeViewId);
  const [editingBuiltin, setEditingBuiltin] = useState<string | null>(workspace.activeBuiltinId);
  const [name, setName] = useState(() => {
    const v = workspace.views.find((x) => x.id === workspace.activeViewId);
    return v?.name ?? '';
  });
  const [includeColumns, setIncludeColumns] = useState(() => {
    const v = workspace.views.find((x) => x.id === workspace.activeViewId);
    return v?.includeColumns ?? false;
  });
  const [forAll, setForAll] = useState(() => {
    const v = workspace.views.find((x) => x.id === workspace.activeViewId);
    return v?.level === 'company';
  });
  const [tree, setTree] = useState<FilterGroup>(() => {
    if (workspace.serverFilter.fullTree) return workspace.serverFilter.fullTree;
    return { kind: 'group', logic: 'and', items: [] };
  });

  // Синхронизация черновика при каждом открытии диалога (канон React: во время рендера).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      const targetId = initialEditViewId ?? workspace.activeViewId;
      const v = workspace.views.find((x) => x.id === targetId);
      setEditingViewId(v?.id ?? null);
      setEditingBuiltin(v ? null : workspace.activeBuiltinId);
      setName(v?.name ?? '');
      setIncludeColumns(v?.includeColumns ?? false);
      setForAll(v?.level === 'company');
      setTree(
        v
          ? effectiveFilterTree(v)
          : (workspace.serverFilter.fullTree ?? { kind: 'group', logic: 'and', items: [] }),
      );
    }
  }

  const firstDef = defs.find((d) => !d.hidden && d.type !== 'toggle');
  const makeBlankRule = (): FilterRule => {
    const uiId = firstDef?.id ?? 'title';
    const field = fieldKeyMap?.[uiId] ?? uiId;
    const op = firstDef ? (operatorsForFieldType(firstDef.type)[0] ?? 'eq') : 'contains';
    return { kind: 'rule', field, op };
  };

  const selectSavedView = (v: SavedView) => {
    setEditingViewId(v.id);
    setEditingBuiltin(null);
    setName(v.name);
    setIncludeColumns(v.includeColumns);
    setForAll(v.level === 'company');
    setTree(effectiveFilterTree(v));
  };

  const selectBuiltinRecent14d = () => {
    setEditingViewId(null);
    setEditingBuiltin(BUILTIN_TASK_RECENT_14D_ID);
    setName(p.builtinRecent14d);
    setIncludeColumns(false);
    setForAll(false);
    setTree(BUILTIN_TASK_RECENT_14D_TREE);
  };

  const startNew = () => {
    setEditingViewId(null);
    setEditingBuiltin(null);
    setName('');
    setIncludeColumns(false);
    setForAll(false);
    setTree({ kind: 'group', logic: 'and', items: [makeBlankRule()] });
  };

  const handleSave = async (asNew: boolean) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      if (!asNew && editingViewId) {
        const updated = await workspace.updateFilter(editingViewId, {
          name: trimmed,
          filterTree: tree,
          includeColumns,
          ...(workspace.canManageCompanyDefaults ? { level: forAll ? 'company' : 'personal' } : {}),
        });
        workspace.applySavedView(updated);
      } else {
        const created = await workspace.saveFilter({
          name: trimmed,
          includeColumns,
          forAll: workspace.canManageCompanyDefaults && forAll,
          treeOverride: tree,
        });
        setEditingViewId(created.id);
        setEditingBuiltin(null);
        workspace.applySavedView(created);
      }
      toast.success(listsStrings.panel.viewSaved);
    } catch {
      toast.error(listsStrings.panel.saveViewError);
    }
  };

  const handleApply = () => {
    workspace.applyAdvancedTree(tree.items.length > 0 ? tree : null);
    onOpenChange(false);
  };

  const editingView = workspace.views.find((v) => v.id === editingViewId);
  const canUpdateExisting =
    Boolean(editingView) &&
    editingBuiltin === null &&
    (editingView!.level !== 'company' || workspace.canManageCompanyDefaults);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[82vh] max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[58rem]"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="flex h-14 shrink-0 flex-row items-center justify-between border-b border-border px-5 py-0">
          <DialogTitle>{s.title}</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AdvancedFilterSidebar
            workspace={workspace}
            editingViewId={editingViewId}
            editingBuiltin={editingBuiltin}
            onSelectBuiltinRecent14d={selectBuiltinRecent14d}
            onSelectView={selectSavedView}
            onStartNew={startNew}
          />

          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
            <div className="flex flex-col gap-1.5">
              <NodeLabel label={s.filterName} />
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={s.filterNamePlaceholder}
                className="h-8 max-w-md text-sm"
              />
              {editingBuiltin ? (
                <p className="text-xs text-muted-foreground">{s.readonlyBuiltinHint}</p>
              ) : null}
            </div>

            <AdvancedFilterRulesBuilder
              tree={tree}
              defs={defs}
              fieldKeyMap={fieldKeyMap}
              reverseKeyMap={reverseKeyMap}
              makeBlankRule={makeBlankRule}
              onChange={setTree}
            />

            <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
              <NodeLabel label={s.displaySection} />
              {extSections}
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={includeColumns}
                  onCheckedChange={(v) => setIncludeColumns(v === true)}
                />
                <span>{p.includeColumnsLabel}</span>
              </label>
              {workspace.canManageCompanyDefaults ? (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Checkbox checked={forAll} onCheckedChange={(v) => setForAll(v === true)} />
                  <span>{p.forAllEmployeesLabel}</span>
                </label>
              ) : null}
            </div>
          </div>
        </div>

        <DialogFooter className="flex shrink-0 flex-row items-center justify-between border-t border-border px-5 py-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setTree({ kind: 'group', logic: 'and', items: [] });
                workspace.resetAll();
              }}
            >
              {p.resetAll}
            </Button>
            {onExportCsv ? (
              <Button type="button" variant="ghost" onClick={onExportCsv}>
                {listsStrings.panel.exportCsv}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {workspace.canManageCompanyDefaults && onOpenApplyForAll ? (
              <Button
                type="button"
                variant="ghost"
                className="text-muted-foreground hover:text-foreground"
                onClick={onOpenApplyForAll}
              >
                {p.applyForAllBtn}
              </Button>
            ) : null}
            {canUpdateExisting ? (
              <Button
                type="button"
                variant="ghost"
                disabled={!name.trim()}
                onClick={() => void handleSave(false)}
              >
                {s.save}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              disabled={!name.trim()}
              onClick={() => void handleSave(true)}
            >
              {canUpdateExisting ? s.saveAsNew : s.save}
            </Button>
            <Button type="button" onClick={handleApply}>
              {s.apply}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
