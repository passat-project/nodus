import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import {
  ui,
  type CreateSavedViewBody,
  type CustomFieldDefinition,
  type ListField,
  type Registry,
  type RegistryRow,
  type RegistryRowScopeKind,
  type SavedView,
  type ViewSort,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useCustomFieldFilterDefs } from '../../custom-fields/filter-defs.js';
import { DataTable } from '../../views/data-table.js';
import { FilterPanelExtSections } from '../../views/filter-panel-ext.js';
import { ListToolbar } from '../../views/list-toolbar.js';
import { listFieldOfColumn, type ListExtParams } from '../../views/list-ext/list-ext-query.js';
import { registryRowValue } from '../../views/list-ext/list-field-values.js';
import { groupFieldOptions, numericFieldOptions } from '../../views/list-ext/list-field-options.js';
import { splitAttributeFilter } from '../../views/list-ext/list-ext-predicates.js';
import { predicatesToFilterState } from '../../views/list-ext/predicates-to-filter-state.js';
import {
  useCreateSavedView,
  useDeleteSavedView,
  useRegistrySavedViews,
} from '../../views/list-ext/saved-views-api.js';
import { useListExportAction } from '../../views/list-ext/use-list-export-action.js';
import { useListExt } from '../../views/list-ext/use-list-ext.js';
import { useGroupKeyLabeler } from '../../views/list-ext/use-list-lookups.js';
import { useListToolbar } from '../../views/use-list-toolbar.js';
import { useViewFields } from '../../views/use-view-fields.js';
import { ViewSettings } from '../../views/view-settings.js';
import { useRegistryRows } from '../api/registries-api.js';
import { RegistryDeleteDialog } from './registry-delete-dialog.js';
import { RegistryRowDialog } from './registry-row-dialog.js';
import { useRegistryTableFields } from './registry-table-fields.js';

export interface RegistryTableViewProps {
  registry: Registry;
  definitions: readonly CustomFieldDefinition[];
  /** Принудительная рамка контекста (при показе реестра во вкладке карточки #637). */
  scope?: { kind: RegistryRowScopeKind; id: string };
  /** Контекст для новых строк, создаваемых вручную из этой таблицы. */
  defaultContext?: {
    projectId?: string | null;
    nodeId?: string | null;
    taskId?: string | null;
    letterId?: string | null;
  };
  /** Скрыть кнопку добавления даже при наличии права (например, в read-only контексте). */
  readOnly?: boolean;
  /** Показывать заголовок реестра в единой шапке `h-14` (в основном разделе «Реестры»). */
  showTitle?: boolean;
  /** Дополнительные действия в правом краю единой шапки (например, иконка настроек реестра). */
  headerRight?: ReactNode;
}

/**
 * Переиспользуемая таблица реестра (#636, #637):
 * - серверная keyset-пагинация (10k+ строк), фильтрация, сортировка, группировка, итоги;
 * - общие `ListToolbar`, `FilterPanelExtSections`, сохранённые виды, `ViewSettings` и CSV-экспорт;
 * - добавление, правка и удаление строк согласно правам реестра.
 */
export function RegistryTableView({
  registry,
  definitions,
  scope,
  defaultContext,
  readOnly = false,
  showTitle = false,
  headerRight,
}: RegistryTableViewProps) {
  const viewKey = scope
    ? `registry:${registry.id}:${scope.kind}:${scope.id}`
    : `registry:${registry.id}`;

  const [rowDialogOpen, setRowDialogOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<RegistryRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RegistryRow | null>(null);

  const toolbar = useListToolbar(viewKey);
  const ext = useListExt();
  const exportCsv = useListExportAction();
  const { data: savedViews = [] } = useRegistrySavedViews(registry.id);
  const createView = useCreateSavedView();
  const deleteView = useDeleteSavedView();

  const filterDefs = useCustomFieldFilterDefs<RegistryRow>('registry', (row) => row.customFields, {
    registryId: registry.id,
  });

  const predicateConversion = useMemo(
    () => splitAttributeFilter(toolbar.filters, definitions),
    [toolbar.filters, definitions],
  );

  const extParams = useMemo<ListExtParams>(
    () => ({
      filter: predicateConversion.predicates,
      sort: ext.sort,
      group: ext.group,
      totals: ext.totals,
    }),
    [predicateConversion.predicates, ext.sort, ext.group, ext.totals],
  );

  const rowsQuery = useRegistryRows(registry.id, {
    search: toolbar.query,
    scopeKind: scope?.kind,
    scopeId: scope?.id,
    ext: extParams,
  });

  const rows = useMemo(() => rowsQuery.data?.pages.flatMap((p) => p.items) ?? [], [rowsQuery.data]);

  const fields = useRegistryTableFields({
    definitions,
    hideContextProject: scope?.kind === 'project',
  });

  const canEdit = !readOnly && registry.viewer.canEdit && !registry.archivedAt;
  const canDelete = !readOnly && registry.viewer.canDelete && !registry.archivedAt;

  /** Пункты штатного контекстного меню строки (`RowMenu` — «шашка» слева). */
  const rowMenu = useMemo(
    () =>
      canEdit || canDelete
        ? (row: RegistryRow) => [
            ...(canEdit
              ? [
                  {
                    id: 'edit',
                    icon: <Pencil className="size-3.5" strokeWidth={1.75} />,
                    label: ui.registries.editRow,
                    onSelect: () => {
                      setEditingRow(row);
                      setRowDialogOpen(true);
                    },
                  },
                ]
              : []),
            ...(canDelete
              ? [
                  {
                    id: 'delete',
                    icon: <Trash2 className="size-3.5" strokeWidth={1.75} />,
                    label: ui.registries.deleteRow,
                    danger: true,
                    separatorBefore: canEdit,
                    onSelect: () => setDeleteTarget(row),
                  },
                ]
              : []),
          ]
        : undefined,
    [canEdit, canDelete],
  );

  const viewFields = useViewFields(viewKey, fields);
  const labeler = useGroupKeyLabeler('registry_row', definitions);
  const groupOptions = useMemo(() => groupFieldOptions('registry_row', definitions), [definitions]);
  const numericOptions = useMemo(
    () => numericFieldOptions('registry_row', definitions),
    [definitions],
  );

  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
    : null;

  const canCreate = !readOnly && registry.viewer.canCreate && !registry.archivedAt;

  const visibleColumns = () =>
    viewFields.fields
      .filter((f) => f.visible)
      .map((f) => listFieldOfColumn(f.id, 'registry_row'))
      .filter((f): f is string => f !== null)
      .map((field) => ({ field: field as ListField }));

  const handleApplyView = (view: SavedView) => {
    ext.applyViewExt(view);
    toolbar.setFilters(predicatesToFilterState([...view.filter]));
  };

  const handleSaveView = (name: string) => {
    const body: CreateSavedViewBody = {
      name,
      entity: 'registry_row',
      level: 'personal',
      scope: { kind: 'registry', registryId: registry.id },
      filter: extParams.filter,
      sort: extParams.sort,
      ...(extParams.group ? { group: extParams.group } : {}),
      totals: extParams.totals,
      columns: visibleColumns(),
    };
    createView.mutate(body);
  };

  const handleExportCsv = () => {
    const columns = visibleColumns();
    if (columns.length === 0) return;
    void exportCsv({
      entity: 'registry_row',
      scope: { kind: 'registry', registryId: registry.id },
      filter: extParams.filter,
      sort: extParams.sort,
      columns,
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      {/* Единая шапка ровно h-14 (56px) с border-b: совпадает до пикселя с шапкой списка слева. */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4">
        {showTitle ? (
          <div
            className="flex min-w-0 shrink-0 items-center gap-2"
            title={registry.description ?? registry.name}
          >
            <h1 className="max-w-60 truncate text-base font-semibold text-foreground">
              {registry.name}
            </h1>
            <span className="shrink-0 font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
              {rows.length}
            </span>
          </div>
        ) : null}

        <ListToolbar
          className="h-14 min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={filterDefs}
          searchPlaceholder={ui.registries.searchRows}
          left={
            canCreate ? (
              <Button
                type="button"
                size="default"
                className="h-8 shrink-0 gap-1.5"
                aria-label={ui.registries.addRow}
                title={ui.registries.addRow}
                onClick={() => {
                  setEditingRow(null);
                  setRowDialogOpen(true);
                }}
              >
                <Plus className="size-3.5" strokeWidth={2} />
                <span className="leading-none pt-px">{ui.common.create}</span>
              </Button>
            ) : undefined
          }
          right={
            <div className="flex shrink-0 items-center gap-1">
              <ViewSettings viewKey={viewKey} defs={fields} />
            </div>
          }
          ext={{
            sections: (
              <FilterPanelExtSections
                state={ext}
                groupFields={groupOptions}
                numericFields={numericOptions}
              />
            ),
            savedViews: {
              views: savedViews,
              onApply: handleApplyView,
              onDelete: (view) => deleteView.mutate(view.id),
            },
            onSaveView: handleSaveView,
            onExportCsv: handleExportCsv,
            onReset: () => ext.reset(),
          }}
        />
        {headerRight}
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        <DataTable<RegistryRow>
          viewKey={viewKey}
          selectable={false}
          defs={fields}
          rows={rows}
          rowKey={(row) => row.id}
          label={registry.name}
          rowMenu={rowMenu}
          isLoading={rowsQuery.isLoading}
          hasNextPage={rowsQuery.hasNextPage}
          isFetchingNextPage={rowsQuery.isFetchingNextPage}
          onLoadMore={() => void rowsQuery.fetchNextPage()}
          onOpenRow={(row) => {
            if (canEdit) {
              setEditingRow(row);
              setRowDialogOpen(true);
            }
          }}
          emptyTitle={ui.registries.emptyRows}
          ext={{
            serverSort,
            onServerSortCycle: (fieldId) =>
              ext.cycleColumnSort(fieldId, (id) => listFieldOfColumn(id, 'registry_row')),
            isServerSortable: (field: { id: string }) =>
              listFieldOfColumn(field.id, 'registry_row') !== null,
            groups: extParams.group
              ? {
                  buckets: rowsQuery.data?.pages[0]?.groups ?? [],
                  keyOf: (row) => registryRowValue(row, extParams.group!.field),
                  labelOf: (key) => labeler(extParams.group!.field, key),
                }
              : undefined,
            totals:
              extParams.totals.length > 0
                ? { values: rowsQuery.data?.pages[0]?.totals ?? [], defs: extParams.totals }
                : undefined,
          }}
        />
      </div>

      <RegistryRowDialog
        open={rowDialogOpen}
        registry={registry}
        definitions={definitions}
        row={editingRow}
        defaultContext={defaultContext}
        onClose={() => {
          setRowDialogOpen(false);
          setEditingRow(null);
        }}
      />

      <RegistryDeleteDialog
        open={deleteTarget !== null}
        registryId={registry.id}
        rowId={deleteTarget?.id ?? null}
        rowTitle={deleteTarget?.displayTitle ?? ''}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
