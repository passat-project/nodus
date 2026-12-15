import { Check, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  listsStrings,
  ui,
  type PinRef,
  type SavedView,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { toast } from 'sonner';

import { AddFilterFieldPopover } from './add-filter-field-popover.js';
import { FilterFieldControl } from './filter-field-control.js';
import { isActiveFilter, sameFilterState, type FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';
import { WorkspacePresetRow, WorkspaceSavedViewRow } from './workspace-filter-rows.js';

/**
 * Компактная панель универсальных фильтров (#1319, модель Битрикс24):
 * - Слева: единый список «Фильтры» (встроенные, общие компании, личные) без дублирования «Видов»,
 *   со значком колонок, скрепкой по умолчанию, редактированием и инлайн-сохранением.
 * - Справа: только выбранные видимые поля (4–5 по умолчанию) с простыми операторами
 *   и кнопкой «+ Добавить поле»; Группировка и Итоги вынесены в окно «Расширенный фильтр».
 */
export function WorkspaceFilterPanel<T>({
  workspace,
  defs,
  builtinPresets = [],
  hasActiveExt = false,
  onOpenAdvanced,
  onOpenApplyForAll,
}: {
  workspace: FilterWorkspaceState;
  defs: readonly FilterFieldDef<T>[];
  builtinPresets?: readonly FilterPreset[];
  hasActiveExt?: boolean;
  onOpenAdvanced: (editViewId?: string | null) => void;
  onOpenApplyForAll: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [includeColumns, setIncludeColumns] = useState(false);
  const [forAll, setForAll] = useState(false);
  const [busy, setBusy] = useState(false);

  const p = filtersStrings.panel;
  const companyViews = useMemo(
    () => workspace.views.filter((v) => v.level === 'company'),
    [workspace.views],
  );
  const personalViews = useMemo(
    () => workspace.views.filter((v) => v.level === 'personal'),
    [workspace.views],
  );

  // Поля к показу: сохранённые видимые + активные непустые поля (чтобы пользователь видел активные условия).
  const shownDefs = useMemo(() => {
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
      if (isActiveFilter(workspace.filters[def.id])) {
        seen.add(def.id);
        list.push(def);
      }
    }
    return list;
  }, [defs, workspace.filters, workspace.visibleFieldIds]);

  const isPinned = (ref: PinRef): boolean => {
    const ep = workspace.effectivePin;
    if (!ep || ep.kind !== ref.kind) return false;
    return ref.kind === 'view'
      ? ep.kind === 'view' && ep.viewId === ref.viewId
      : ep.kind === 'builtin' && ep.builtinId === ref.builtinId;
  };

  async function handleSave() {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await workspace.saveFilter({
        name: trimmed,
        includeColumns,
        forAll: workspace.canManageCompanyDefaults && forAll,
      });
      setName('');
      setIncludeColumns(false);
      setForAll(false);
      setSaving(false);
      toast.success(listsStrings.panel.viewSaved);
    } catch {
      toast.error(listsStrings.panel.saveViewError);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(view: SavedView) {
    try {
      await workspace.deleteFilter(view.id);
      toast.success(listsStrings.panel.viewDeleted);
    } catch {
      toast.error(listsStrings.panel.saveViewError);
    }
  }

  return (
    <div className="flex max-h-[var(--radix-popover-content-available-height)] min-h-0">
      <div className="flex w-52 shrink-0 flex-col border-r border-border bg-muted/40 py-2">
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5">
          <NodeLabel label={p.filtersHeading} className="px-1.5 pb-1" />

          {workspace.entity === 'task' ? (
            <WorkspacePresetRow
              label={p.builtinRecent14d}
              active={workspace.activeBuiltinId === BUILTIN_TASK_RECENT_14D_ID}
              pinned={isPinned({ kind: 'builtin', builtinId: BUILTIN_TASK_RECENT_14D_ID })}
              onSelect={() => workspace.applyBuiltin(BUILTIN_TASK_RECENT_14D_ID)}
              onTogglePin={() =>
                workspace.togglePinRef({ kind: 'builtin', builtinId: BUILTIN_TASK_RECENT_14D_ID })
              }
            />
          ) : null}

          {builtinPresets.map((preset) => (
            <WorkspacePresetRow
              key={preset.id}
              label={preset.name}
              active={
                workspace.activeBuiltinId === preset.id ||
                (!workspace.activeViewId &&
                  !workspace.hasComplexTree &&
                  sameFilterState(workspace.filters, preset.state))
              }
              pinned={isPinned({ kind: 'builtin', builtinId: preset.id })}
              onSelect={() => workspace.applyBuiltin(preset.id)}
              onTogglePin={() => workspace.togglePinRef({ kind: 'builtin', builtinId: preset.id })}
            />
          ))}

          {companyViews.length > 0 ? (
            <div className="mt-2">
              <NodeLabel label={p.companyGroup} className="px-1.5 pb-1" />
              {companyViews.map((v) => (
                <WorkspaceSavedViewRow
                  key={v.id}
                  view={v}
                  active={workspace.activeViewId === v.id}
                  pinned={isPinned({ kind: 'view', viewId: v.id })}
                  canDelete={workspace.canManageCompanyDefaults}
                  canEdit={workspace.advancedEnabled}
                  onSelect={() => workspace.applySavedView(v)}
                  onTogglePin={() => workspace.togglePinRef({ kind: 'view', viewId: v.id })}
                  onEdit={() => onOpenAdvanced(v.id)}
                  onDelete={() => void handleDelete(v)}
                />
              ))}
            </div>
          ) : null}

          {personalViews.length > 0 ? (
            <div className="mt-2">
              <NodeLabel label={p.personalGroup} className="px-1.5 pb-1" />
              {personalViews.map((v) => (
                <WorkspaceSavedViewRow
                  key={v.id}
                  view={v}
                  active={workspace.activeViewId === v.id}
                  pinned={isPinned({ kind: 'view', viewId: v.id })}
                  canDelete
                  canEdit={workspace.advancedEnabled}
                  onSelect={() => workspace.applySavedView(v)}
                  onTogglePin={() => workspace.togglePinRef({ kind: 'view', viewId: v.id })}
                  onEdit={() => onOpenAdvanced(v.id)}
                  onDelete={() => void handleDelete(v)}
                />
              ))}
            </div>
          ) : null}
        </div>

        <div className="mt-1.5 border-t border-border/60 px-2 pt-2">
          {saving ? (
            <div className="flex flex-col gap-2">
              <Input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSave();
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setSaving(false);
                  }
                }}
                placeholder={p.saveFilterPlaceholder}
                className="h-8 text-xs"
              />
              <label className="flex cursor-pointer items-start gap-1.5 text-xs text-foreground">
                <Checkbox
                  checked={includeColumns}
                  onCheckedChange={(v) => setIncludeColumns(v === true)}
                  className="mt-0.5"
                />
                <span className="leading-4">{p.includeColumnsLabel}</span>
              </label>
              {workspace.canManageCompanyDefaults ? (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground">
                  <Checkbox checked={forAll} onCheckedChange={(v) => setForAll(v === true)} />
                  <span>{p.forAllEmployeesLabel}</span>
                </label>
              ) : null}
              <div className="flex items-center justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => setSaving(false)}
                >
                  {ui.common.cancel}
                </Button>
                <Button
                  type="button"
                  className="h-7 gap-1 px-2.5 text-xs"
                  disabled={!name.trim() || busy}
                  onClick={() => void handleSave()}
                >
                  <Check className="size-3" strokeWidth={1.75} />
                  {filtersStrings.advanced.save}
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSaving(true)}
              className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-body-xs leading-5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>{p.saveFilter}</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-3">
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {workspace.hasComplexTree || hasActiveExt ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-xs text-foreground">
              <span>{p.complexActiveBanner}</span>
              {workspace.advancedEnabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-primary"
                  onClick={() => onOpenAdvanced(workspace.activeViewId)}
                >
                  {p.openAdvanced}
                </Button>
              ) : null}
            </div>
          ) : null}

          {workspace.serverFilter.exceedsUrlLimit ? (
            <div className="rounded-md bg-warning/15 px-2.5 py-1.5 text-xs text-foreground">
              {p.urlLimitHint}
            </div>
          ) : null}

          {shownDefs.map((def) => (
            <FilterFieldControl
              key={def.id}
              def={def}
              value={workspace.filters[def.id]}
              onChange={(v) => workspace.setFilter(def.id, v)}
              enhanced
              onHide={def.type === 'toggle' ? undefined : () => workspace.hideVisibleField(def.id)}
            />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <div className="flex items-center gap-1">
            <AddFilterFieldPopover
              defs={defs}
              visibleIds={workspace.visibleFieldIds}
              onToggleField={(id, show) =>
                show ? workspace.addVisibleField(id) : workspace.hideVisibleField(id)
              }
            />
            <Button
              type="button"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={workspace.resetAll}
            >
              {p.resetAll}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {workspace.canManageCompanyDefaults ? (
              <button
                type="button"
                onClick={onOpenApplyForAll}
                className="rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {p.applyForAllBtn}
              </button>
            ) : null}
            {workspace.advancedEnabled ? (
              <button
                type="button"
                onClick={() => onOpenAdvanced(workspace.activeViewId)}
                className="rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {p.advancedFilterLink}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
