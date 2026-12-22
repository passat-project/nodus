import { Building2, Check, Columns3, Pin, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  listsStrings,
  ui,
  type FilterGroup,
  type PinRef,
  type SavedView,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { sameFilterState, type FilterState } from './list-filters.js';
import { PartialApplyDefaultError } from './use-filter-workspace-mutations.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';

/**
 * Горизонтальная лента серверных и встроенных фильтров в мобильной шторке (#1319):
 * отображает готовые, общие (компании) и личные фильтры, значок закрепления колонок,
 * скрепку фильтра по умолчанию (залитая `Pin`) и инлайн-форму «Сохранить фильтр».
 */
export function MobileFilterWorkspacePresets({
  workspace,
  builtinPresets,
  draftFilters,
  draftTree,
  draftViewId,
  draftBuiltinId,
  onSelectBuiltin,
  onSelectView,
}: {
  workspace: FilterWorkspaceState;
  builtinPresets: readonly FilterPreset[];
  draftFilters: FilterState;
  draftTree?: FilterGroup | null;
  draftViewId: string | null;
  draftBuiltinId: string | null;
  onSelectBuiltin: (builtinId: string) => void;
  onSelectView: (view: SavedView) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [includeColumns, setIncludeColumns] = useState(false);
  const [forAll, setForAll] = useState(false);
  const [setAsDefault, setSetAsDefault] = useState(false);
  const [busy, setBusy] = useState(false);

  const p = filtersStrings.panel;
  const canCreateCompany =
    'canCreateCompanyFilter' in workspace && typeof workspace.canCreateCompanyFilter === 'boolean'
      ? workspace.canCreateCompanyFilter
      : workspace.canManageCompanyDefaults;
  const orderedViews = useMemo(
    () => [
      ...workspace.views.filter((v) => v.level === 'company' || v.level === 'project'),
      ...workspace.views.filter((v) => v.level === 'personal'),
    ],
    [workspace.views],
  );

  /** Проверяет, закреплён ли указанный фильтр по умолчанию. */
  const isPinned = (ref: PinRef): boolean => {
    const ep = workspace.effectivePin;
    if (!ep || ep.kind !== ref.kind) return false;
    return ref.kind === 'view'
      ? ep.kind === 'view' && ep.viewId === ref.viewId
      : ep.kind === 'builtin' && ep.builtinId === ref.builtinId;
  };

  /** Сохраняет текущий черновик фильтра на сервер (личный или общий для компании). */
  async function handleSave() {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const isCompanySave = canCreateCompany && forAll;
      const created = await workspace.saveFilter({
        name: trimmed,
        includeColumns,
        forAll: isCompanySave,
        ...(isCompanySave && setAsDefault ? { setAsDefault: true } : {}),
        ...(draftTree !== undefined ? { treeOverride: draftTree } : {}),
      });
      onSelectView(created);
      setName('');
      setIncludeColumns(false);
      setForAll(false);
      setSetAsDefault(false);
      setSaving(false);
      toast.success(
        isCompanySave && setAsDefault
          ? filtersStrings.applyForAll.successToast
          : listsStrings.panel.viewSaved,
      );
    } catch (err) {
      if (err instanceof PartialApplyDefaultError) {
        // Фильтр уже создан — выбираем его и закрываем форму, чтобы повторный клик не создал дубль (#1744).
        onSelectView(err.view);
        setName('');
        setIncludeColumns(false);
        setForAll(false);
        setSetAsDefault(false);
        setSaving(false);
        toast.error(filtersStrings.applyForAll.errorToast);
      } else {
        toast.error(listsStrings.panel.saveViewError);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2.5 border-b border-border/70 py-3">
      <div className="flex items-center justify-between px-4">
        <NodeLabel label={p.filtersHeading} />
        {!saving ? (
          <button
            type="button"
            onClick={() => setSaving(true)}
            className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-primary active:bg-primary/10"
          >
            <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span>{p.saveFilter}</span>
          </button>
        ) : null}
      </div>

      <div
        data-no-scrollbar
        className="flex flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-0.5"
      >
        {workspace.entity === 'task' ? (
          <PresetChip
            label={p.builtinRecent14d}
            active={draftBuiltinId === BUILTIN_TASK_RECENT_14D_ID}
            pinned={isPinned({ kind: 'builtin', builtinId: BUILTIN_TASK_RECENT_14D_ID })}
            onSelect={() => onSelectBuiltin(BUILTIN_TASK_RECENT_14D_ID)}
            onTogglePin={() =>
              workspace.togglePinRef({ kind: 'builtin', builtinId: BUILTIN_TASK_RECENT_14D_ID })
            }
          />
        ) : null}

        {builtinPresets.map((preset) => {
          const active =
            draftBuiltinId === preset.id ||
            (!draftViewId &&
              !workspace.hasComplexTree &&
              sameFilterState(draftFilters, preset.state));
          return (
            <PresetChip
              key={preset.id}
              label={preset.name}
              active={active}
              pinned={isPinned({ kind: 'builtin', builtinId: preset.id })}
              onSelect={() => onSelectBuiltin(preset.id)}
              onTogglePin={() => workspace.togglePinRef({ kind: 'builtin', builtinId: preset.id })}
            />
          );
        })}

        {orderedViews.map((view) => (
          <PresetChip
            key={view.id}
            label={view.name}
            active={draftViewId === view.id}
            pinned={isPinned({ kind: 'view', viewId: view.id })}
            isCompany={view.level === 'company' || view.level === 'project'}
            includeColumns={view.includeColumns}
            onSelect={() => onSelectView(view)}
            onTogglePin={() => workspace.togglePinRef({ kind: 'view', viewId: view.id })}
          />
        ))}
      </div>

      {saving ? (
        <div className="mx-4 flex flex-col gap-2.5 rounded-xl border border-border bg-muted/30 p-3">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={p.saveFilterPlaceholder}
            className="h-10 rounded-xl text-sm"
          />
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-foreground">
            <Checkbox
              checked={includeColumns}
              onCheckedChange={(v) => setIncludeColumns(v === true)}
            />
            <span>{p.includeColumnsLabel}</span>
          </label>
          {canCreateCompany ? (
            <>
              <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-foreground">
                <Checkbox
                  checked={forAll}
                  onCheckedChange={(v) => {
                    const next = v === true;
                    setForAll(next);
                    if (!next) setSetAsDefault(false);
                  }}
                />
                <span>{p.forAllEmployeesLabel}</span>
              </label>
              {forAll ? (
                <label className="ml-6 flex min-h-9 cursor-pointer items-center gap-2 text-sm text-foreground">
                  <Checkbox
                    checked={setAsDefault}
                    onCheckedChange={(v) => setSetAsDefault(v === true)}
                  />
                  <span>{p.setAsDefaultForAllLabel}</span>
                </label>
              ) : null}
            </>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="h-9 px-3 text-sm"
              onClick={() => setSaving(false)}
            >
              {ui.common.cancel}
            </Button>
            <Button
              type="button"
              className="h-9 gap-1.5 px-3.5 text-sm"
              disabled={!name.trim() || busy}
              onClick={() => void handleSave()}
            >
              <Check className="size-3.5" strokeWidth={1.75} />
              {filtersStrings.advanced.save}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Один чип фильтра в мобильной горизонтальной ленте с отдельной кнопкой закрепления. */
function PresetChip({
  label,
  active,
  pinned,
  isCompany = false,
  includeColumns = false,
  onSelect,
  onTogglePin,
}: {
  label: string;
  active: boolean;
  pinned: boolean;
  isCompany?: boolean;
  includeColumns?: boolean;
  onSelect: () => void;
  onTogglePin: () => void;
}) {
  return (
    <div
      className={cn(
        'inline-flex h-10 shrink-0 items-center rounded-full border transition-colors',
        active
          ? 'border-primary/40 bg-primary/12 text-primary'
          : 'border-border bg-muted/40 text-foreground',
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        onClick={onSelect}
        className="inline-flex h-full items-center gap-1.5 pl-3.5 pr-2 text-sm font-medium whitespace-nowrap"
      >
        {isCompany ? (
          <Building2 className="size-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
        ) : null}
        {active ? <Check className="size-3.5 shrink-0" strokeWidth={2} /> : null}
        <span>{label}</span>
        {includeColumns ? (
          <Columns3 className="size-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
        ) : null}
      </button>
      <button
        type="button"
        data-compact-btn=""
        onClick={onTogglePin}
        aria-label={`${pinned ? ui.filters.unpin : ui.filters.pin}: ${label}`}
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full pr-1 transition-colors',
          pinned ? 'text-primary' : 'text-muted-foreground active:text-foreground',
        )}
      >
        <Pin className={cn('size-3.5', pinned && 'fill-current')} strokeWidth={1.75} />
      </button>
    </div>
  );
}
