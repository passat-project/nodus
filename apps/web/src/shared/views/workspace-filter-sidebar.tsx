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

import { sameFilterState } from './list-filters.js';
import { PartialApplyDefaultError } from './use-filter-workspace-mutations.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';
import { WorkspacePresetRow, WorkspaceSavedViewRow } from './workspace-filter-rows.js';

/**
 * Левая колонка поповера универсальных фильтров (#1319):
 * список встроенных, общих и личных фильтров со скрепкой по умолчанию
 * и инлайн-форма сохранения нового фильтра.
 */
export function WorkspaceFilterSidebar({
  workspace,
  builtinPresets,
  columnsMode = 'columns',
  onOpenAdvanced,
}: {
  workspace: FilterWorkspaceState;
  builtinPresets: readonly FilterPreset[];
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
  onOpenAdvanced: (editViewId?: string | null) => void;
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
  const companyViews = useMemo(
    () => workspace.views.filter((v) => v.level === 'company' || v.level === 'project'),
    [workspace.views],
  );
  const personalViews = useMemo(
    () => workspace.views.filter((v) => v.level === 'personal'),
    [workspace.views],
  );

  /** Проверяет, закреплён ли указанный фильтр/пресет по умолчанию. */
  const isPinned = (ref: PinRef): boolean => {
    const ep = workspace.effectivePin;
    if (!ep || ep.kind !== ref.kind) return false;
    return ref.kind === 'view'
      ? ep.kind === 'view' && ep.viewId === ref.viewId
      : ep.kind === 'builtin' && ep.builtinId === ref.builtinId;
  };

  /** Сохраняет текущий фильтр как новый вид (личный или общий) и сбрасывает инлайн-форму. */
  async function handleSave() {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const isCompanySave = canCreateCompany && forAll;
      await workspace.saveFilter({
        name: trimmed,
        includeColumns,
        forAll: isCompanySave,
        ...(isCompanySave && setAsDefault ? { setAsDefault: true } : {}),
      });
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
        // Фильтр уже создан как общий — закрываем форму, чтобы повторный клик не плодил дубли (#1744).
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

  /** Удаляет сохранённое представление и показывает уведомление об успехе или ошибке. */
  async function handleDelete(view: SavedView) {
    try {
      await workspace.deleteFilter(view.id);
      toast.success(listsStrings.panel.viewDeleted);
    } catch {
      toast.error(listsStrings.panel.saveViewError);
    }
  }

  return (
    <div className="flex w-48 shrink-0 flex-col border-r border-border bg-muted/40 py-2">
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
                columnsMode={columnsMode}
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
                columnsMode={columnsMode}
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
              <span className="leading-4">
                {columnsMode === 'card_fields' ? p.includeCardFieldsLabel : p.includeColumnsLabel}
              </span>
            </label>
            {canCreateCompany ? (
              <>
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground">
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
                  <label className="ml-4 flex cursor-pointer items-start gap-1.5 text-xs text-foreground">
                    <Checkbox
                      checked={setAsDefault}
                      onCheckedChange={(v) => setSetAsDefault(v === true)}
                      className="mt-0.5"
                    />
                    <span className="leading-4">{p.setAsDefaultForAllLabel}</span>
                  </label>
                ) : null}
              </>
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
  );
}
