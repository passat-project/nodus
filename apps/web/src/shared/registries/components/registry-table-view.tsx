import { Plus } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  ui,
  type CustomFieldDefinition,
  type CustomFieldValues,
  type ListField,
  type Registry,
  type RegistryRow,
  type RegistryRowScopeKind,
  type ViewSort,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useCustomFieldFilterDefs } from '../../custom-fields/filter-defs.js';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { CardTabToolbar } from '../../ui/entity-card/card-tab-toolbar.js';
import { DataTable } from '../../views/data-table.js';
import { FilterPanelExtSections } from '../../views/filter-panel-ext.js';
import { ListToolbar } from '../../views/list-toolbar.js';
import { listFieldOfColumn, type ListExtParams } from '../../views/list-ext/list-ext-query.js';
import { registryRowValue } from '../../views/list-ext/list-field-values.js';
import { groupFieldOptions, numericFieldOptions } from '../../views/list-ext/list-field-options.js';
import { useListExportAction } from '../../views/list-ext/use-list-export-action.js';
import { useListExt } from '../../views/list-ext/use-list-ext.js';
import { useGroupKeyLabeler } from '../../views/list-ext/use-list-lookups.js';
import { useFilterWorkspace } from '../../views/use-filter-workspace.js';
import { useViewFields } from '../../views/use-view-fields.js';
import { ViewSettings } from '../../views/view-settings.js';
import { createViewStoreColumnsBridge } from '../../views/view-store-columns-bridge.js';
import { useRegistryRows } from '../api/registries-api.js';
import { RegistryTableDialogs } from './registry-table-dialogs.js';
import { buildRegistryRowMenu, useRegistryTableFields } from './registry-table-fields.js';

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

/** Стабильный извлекатель значений кастомных полей строки реестра для мемоизации фильтров. */
const registryRowCustomFieldValuesOf = (row: RegistryRow): CustomFieldValues => row.customFields;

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
  const tableViewKey = scope
    ? `registry:${registry.id}:${scope.kind}:${scope.id}`
    : `registry:${registry.id}`;

  const [rowDialogOpen, setRowDialogOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<RegistryRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RegistryRow | null>(null);

  const ext = useListExt();
  const exportCsv = useListExportAction();
  const filterDefs = useCustomFieldFilterDefs<RegistryRow>(
    'registry',
    registryRowCustomFieldValuesOf,
    { registryId: registry.id },
  );

  const fields = useRegistryTableFields({
    definitions,
    hideContextProject: scope?.kind === 'project',
  });
  const viewFields = useViewFields(tableViewKey, fields);

  const visibleColumns = useCallback(
    () =>
      viewFields.fields
        .filter((f) => f.visible)
        .map((f) => listFieldOfColumn(f.id, 'registry_row'))
        .filter((f): f is string => f !== null)
        .map((field) => ({ field: field as ListField })),
    [viewFields.fields],
  );

  const columnsBridge = useMemo(
    () => createViewStoreColumnsBridge(tableViewKey, 'registry_row', fields),
    [fields, tableViewKey],
  );
  const extBridge = useMemo(
    () => ({
      applyViewExt: ext.applyViewExt,
      resetExt: ext.reset,
      getExtSnapshot: () => ({
        sort: ext.sort,
        group: ext.group,
        totals: ext.totals,
        columns: visibleColumns(),
      }),
    }),
    [ext.applyViewExt, ext.group, ext.reset, ext.sort, ext.totals, visibleColumns],
  );

  const toolbar = useFilterWorkspace({
    viewKey: 'registries.rows',
    entity: 'registry_row',
    defs: filterDefs,
    registryId: registry.id,
    columnsBridge,
    extBridge,
  });

  const extParams = useMemo<ListExtParams>(
    () => ({
      filter: [],
      sort: ext.sort,
      group: ext.group,
      totals: ext.totals,
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
    }),
    [ext.sort, ext.group, ext.totals, toolbar.serverFilter.filterTree, toolbar.serverFilter.viewId],
  );

  // Задерживаем поисковый запрос на 250 мс, чтобы ввод текста не слал запрос на каждый символ (PERF-15).
  const search = useDebouncedValue(toolbar.query.trim(), 250);

  const rowsQuery = useRegistryRows(registry.id, {
    search,
    scopeKind: scope?.kind,
    scopeId: scope?.id,
    ext: extParams,
  });

  const rows = useMemo(() => rowsQuery.data?.pages.flatMap((p) => p.items) ?? [], [rowsQuery.data]);

  const canEdit = !readOnly && registry.viewer.canEdit && !registry.archivedAt;
  const canDelete =
    !readOnly && !registry.appendOnly && registry.viewer.canDelete && !registry.archivedAt;

  /** Пункты штатного контекстного меню строки (`RowMenu` — «шашка» слева). */
  const rowMenu = useMemo(
    () =>
      buildRegistryRowMenu({
        canEdit,
        canDelete,
        onEdit: (row) => {
          setEditingRow(row);
          setRowDialogOpen(true);
        },
        onDelete: (row) => setDeleteTarget(row),
      }),
    [canEdit, canDelete],
  );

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

  const handleExportCsv = () => {
    const columns = visibleColumns();
    if (columns.length === 0) return;
    void exportCsv({
      entity: 'registry_row',
      scope: { kind: 'registry', registryId: registry.id },
      filter: [],
      ...(toolbar.serverFilter.filterTree ? { filterTree: toolbar.serverFilter.filterTree } : {}),
      ...(toolbar.serverFilter.viewId ? { viewId: toolbar.serverFilter.viewId } : {}),
      sort: extParams.sort,
      columns,
    });
  };

  const toolbarEl = (
    <ListToolbar
      className={scope && !showTitle ? 'min-w-0 flex-1 px-0' : 'h-14 min-w-0 flex-1 px-0'}
      toolbar={toolbar}
      workspace={toolbar}
      defs={filterDefs}
      searchPlaceholder={ui.registries.searchRows}
      hasActiveExt={Boolean(ext.group) || ext.totals.length > 0}
      advancedExtSections={
        <FilterPanelExtSections
          state={ext}
          groupFields={groupOptions}
          numericFields={numericOptions}
        />
      }
      // Внутри вкладки карточки с рамкой экспорт всего реестра в CSV скрыт,
      // чтобы в выгрузку не попадали строки других проектов и задач (#637).
      onExportCsv={scope ? undefined : handleExportCsv}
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
          <ViewSettings viewKey={tableViewKey} defs={fields} />
        </div>
      }
    />
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      {scope && !showTitle ? (
        /* Режим вкладки карточки (#637): единый тулбар `CardTabToolbar` (h-14 px-6 без border-b), как в ProjectViewTab. */
        <CardTabToolbar>
          {toolbarEl}
          {headerRight}
        </CardTabToolbar>
      ) : (
        /* Основной раздел «Реестры»: единая шапка ровно h-14 (56px) с border-b, совпадает со сплитом слева. */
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
          {toolbarEl}
          {headerRight}
        </header>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <DataTable<RegistryRow>
          viewKey={tableViewKey}
          selectable={false}
          defs={fields}
          rows={rows}
          rowKey={(row) => row.id}
          label={registry.name}
          rowMenu={rowMenu}
          isLoading={rowsQuery.isLoading}
          isError={rowsQuery.isError}
          onRetry={() => void rowsQuery.refetch()}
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
                  keyOf: (row) => registryRowValue(row, extParams.group!.field, definitions),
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

      <RegistryTableDialogs
        registry={registry}
        definitions={definitions}
        defaultContext={defaultContext}
        rowDialogOpen={rowDialogOpen}
        editingRow={editingRow}
        deleteTarget={deleteTarget}
        onCloseRow={() => {
          setRowDialogOpen(false);
          setEditingRow(null);
        }}
        onCloseDelete={() => setDeleteTarget(null)}
      />
    </div>
  );
}
