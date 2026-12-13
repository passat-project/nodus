import { Pencil, Plus, RotateCcw, Search, Settings, SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type Resource, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { DataTable, type DataTableField } from '../../../../shared/views/data-table.js';
import type { RowMenuItem } from '../../../../shared/views/row-menu.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

/** Тон и подпись статуса ресурса для колонки таблицы. */
function resourceStatusMeta(status: Resource['status']): { label: string; cls: string } {
  const r = ui.calendar.resources;
  if (status === 'maintenance') {
    return { label: r.statusMaintenance, cls: 'bg-warning/15 text-warning' };
  }
  if (status === 'archived') {
    return { label: r.statusArchived, cls: 'bg-muted text-muted-foreground' };
  }
  return { label: r.statusAvailable, cls: 'bg-success/15 text-success' };
}

/**
 * Правая рабочая зона вкладки «Автоматизация → Ресурсы» (#470):
 * 1-в-1 повторяет шаблон «Автоматизация → Реестры» (`registry-table-view.tsx`):
 * единая шапка `h-14 border-b border-border` (название типа + счётчик, `+ Добавить ресурс`
 * слева, поиск с фильтром архивных и кнопка-шестерёнка настроек типа справа) и штатная
 * таблица `DataTable<Resource>` с `rowMenu` и открытием паспорта по клику на строку.
 */
export function ResourceTypeResourcesView({
  resourceType,
  resources,
  isLoading,
  showArchivedResources,
  isRestoringType,
  onShowArchivedResourcesChange,
  onAddResource,
  onEditResource,
  onOpenSettings,
  onRestoreType,
}: {
  resourceType: ResourceType;
  resources: readonly Resource[];
  isLoading: boolean;
  showArchivedResources: boolean;
  isRestoringType: boolean;
  onShowArchivedResourcesChange: (next: boolean) => void;
  onAddResource: () => void;
  onEditResource: (resource: Resource) => void;
  onOpenSettings: () => void;
  onRestoreType: () => void;
}) {
  const t = ui.calendar.admin;
  const r = ui.calendar.resources;
  const [search, setSearch] = useState('');
  const isArchivedType = resourceType.archivedAt !== null;
  const viewKey = `resource-type:${resourceType.id}`;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [...resources];
    return resources.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false) ||
        (item.owner?.displayName.toLowerCase().includes(q) ?? false),
    );
  }, [resources, search]);

  const Icon = resourceIconOf(resourceType.icon);

  const fields = useMemo<DataTableField<Resource>[]>(
    () => [
      {
        id: 'name',
        label: t.columns.name,
        locked: true,
        defaultVisible: true,
        defaultWidth: 240,
        sortValue: (row) => row.name,
        render: (row) => {
          const tone = resourceToneOf(row.color ?? resourceType.color);
          return (
            <div className="flex min-w-0 items-center gap-2">
              <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
              <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span className="truncate text-sm font-medium text-foreground">{row.name}</span>
            </div>
          );
        },
      },
      {
        id: 'subtitle',
        label: t.columns.subtitle,
        defaultVisible: true,
        defaultWidth: 260,
        sortValue: (row) => row.subtitle ?? '',
        render: (row) =>
          row.subtitle ? (
            <span className="truncate text-sm text-secondary-foreground">{row.subtitle}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'status',
        label: t.columns.status,
        defaultVisible: true,
        defaultWidth: 160,
        sortValue: (row) => row.status,
        render: (row) => {
          const meta = resourceStatusMeta(row.status);
          return (
            <span
              className={cn('inline-flex rounded-md px-2 py-0.5 text-xs font-medium', meta.cls)}
            >
              {meta.label}
            </span>
          );
        },
      },
      {
        id: 'owner',
        label: t.columns.owner,
        defaultVisible: true,
        defaultWidth: 190,
        sortValue: (row) => row.owner?.displayName ?? '',
        render: (row) =>
          row.owner ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <PersonAvatar
                name={row.owner.displayName}
                avatarUrl={row.owner.avatarUrl}
                className="size-5 shrink-0"
              />
              <span className="truncate text-sm">{withoutPatronymic(row.owner.displayName)}</span>
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'quantity',
        label: t.columns.quantity,
        defaultVisible: true,
        defaultWidth: 110,
        sortValue: (row) => row.quantity,
        render: (row) => (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {r.quantityUnits(row.quantity)}
          </span>
        ),
      },
    ],
    [Icon, r, resourceType.color, t.columns],
  );

  const rowMenu = useMemo(
    () =>
      (row: Resource): RowMenuItem[] => [
        {
          id: 'edit',
          icon: <Pencil className="size-4" strokeWidth={1.75} />,
          label: r.editResource,
          onSelect: () => onEditResource(row),
        },
      ],
    [onEditResource, r.editResource],
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
        <div className="flex min-w-0 shrink-0 items-center gap-2">
          <h1 className="max-w-60 truncate text-base font-semibold text-foreground">
            {resourceType.name}
          </h1>
          <span className="shrink-0 font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
            {filtered.length}
          </span>
        </div>

        {!isArchivedType ? (
          <Button
            type="button"
            size="default"
            className="h-8 shrink-0 gap-1.5"
            onClick={onAddResource}
          >
            <Plus className="size-4" strokeWidth={2} />
            <span>{r.addResource}</span>
          </Button>
        ) : null}

        <div className="relative min-w-0 max-w-sm flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchResourcesPlaceholder}
            aria-label={t.searchResourcesPlaceholder}
            className={cn('h-8 pl-8 text-sm', search ? 'pr-14' : 'pr-8')}
          />
          <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={ui.filters.reset}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" strokeWidth={1.75} />
              </button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title={t.filterButton}
                  aria-label={t.filterButton}
                  className={cn(
                    'relative flex size-6 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground',
                    showArchivedResources ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                  {showArchivedResources ? (
                    <span
                      aria-hidden
                      className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
                    />
                  ) : null}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-52">
                <DropdownMenuCheckboxItem
                  checked={showArchivedResources}
                  onCheckedChange={(checked) => onShowArchivedResourcesChange(Boolean(checked))}
                >
                  {r.showArchived}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ViewSettings viewKey={viewKey} defs={fields} />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={t.settings}
            title={t.settingsTooltip}
            onClick={onOpenSettings}
          >
            <Settings className="size-4" strokeWidth={1.75} />
          </Button>
        </div>
      </header>

      {isArchivedType ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <span>{t.archivedBanner}</span>
          <Button
            type="button"
            variant="ghost"
            size="default"
            disabled={isRestoringType}
            onClick={onRestoreType}
          >
            <RotateCcw className="size-4" />
            <span>{t.restoreType}</span>
          </Button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        <DataTable<Resource>
          viewKey={viewKey}
          selectable={false}
          defs={fields}
          rows={filtered}
          rowKey={(row) => row.id}
          label={resourceType.name}
          rowMenu={rowMenu}
          isLoading={isLoading}
          onOpenRow={(row) => onEditResource(row)}
          emptyTitle={t.emptyTypeResources}
          emptyDescription={t.emptyTypeResourcesHint}
        />
      </div>
    </div>
  );
}
