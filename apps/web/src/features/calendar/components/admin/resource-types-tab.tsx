import { Plus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { filterWithLayoutFallback, ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import {
  useArchiveResourceType,
  useResourceTypes,
  useRestoreResourceType,
} from '../../../../shared/calendar/calendar-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { DataTable } from '../../../../shared/views/data-table.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import { useFilterWorkspace } from '../../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import { buildResourceTypeColumns, buildResourceTypeRowMenu } from './resource-type-columns.js';
import { ResourceTypeCreateDialog } from './resource-type-create-dialog.js';
import { ResourceTypeSettingsDialog } from './resource-type-settings-dialog.js';

const VIEW_KEY = 'resource-types.list';

/**
 * Вкладка «Автоматизация → Ресурсы» (`/automation?tab=resources`, #470):
 * 1-в-1 повторяет шаблон «Автоматизация → Атрибуты» (`fields-tab.tsx`) — одна
 * полноширинная таблица типов ресурсов с шапкой `h-14`, кнопкой «Создать» и
 * штатной расширяемой строкой поиска/фильтров `ListToolbar` (фильтр архивных
 * встроен внутрь панели поиска). Клик по строке открывает окно настроек типа.
 */
export function ResourceTypesTab() {
  const t = ui.calendar.admin;
  const builtinPresets = useMemo<FilterPreset[]>(
    () => [
      { id: 'active', name: t.statusActive, state: {} },
      { id: 'with-archived', name: t.showArchived, state: { status: 'all' } },
      { id: 'archived-only', name: t.statusArchived, state: { status: 'archived' } },
    ],
    [t.showArchived, t.statusActive, t.statusArchived],
  );
  const filterDefs = useMemo<FilterFieldDef<ResourceType>[]>(
    () => [
      {
        id: 'status',
        label: t.columns.status,
        type: 'select',
        defaultVisible: true,
        simpleOnly: true,
        placeholder: t.statusActive,
        options: [
          { value: 'all', label: t.showArchived },
          { value: 'archived', label: t.statusArchived },
        ],
        match: () => true,
      },
    ],
    [t.columns.status, t.showArchived, t.statusActive, t.statusArchived],
  );
  const toolbar = useFilterWorkspace({
    viewKey: 'calendar.resource-types',
    entity: 'resource_type',
    defs: filterDefs,
    builtinPresets,
    defaultVisibleFields: ['status'],
    advancedEnabled: false,
  });
  const [createOpen, setCreateOpen] = useState(false);
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);

  const typesQuery = useResourceTypes({ includeArchived: true });
  const allTypes = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const { data: allDefinitions = [] } = useCustomFieldDefinitions();
  const archiveType = useArchiveResourceType();
  const restoreType = useRestoreResourceType();
  const submittingRef = useRef(false);

  const statusFilter =
    typeof toolbar.filters.status === 'string' ? toolbar.filters.status : 'active';
  // Фильтрация типов ресурсов по статусу и поисковому запросу с поддержкой автосмены раскладки.
  const rows = useMemo(() => {
    const byStatus = allTypes.filter((type) => {
      if (statusFilter === 'archived' && type.archivedAt === null) return false;
      if (statusFilter === 'active' && type.archivedAt !== null) return false;
      return true;
    });
    return filterWithLayoutFallback(byStatus, toolbar.query, (type, needle) =>
      type.name.toLowerCase().includes(needle),
    );
  }, [allTypes, statusFilter, toolbar.query]);

  const editingType = useMemo(
    () => allTypes.find((type) => type.id === editingTypeId) ?? null,
    [allTypes, editingTypeId],
  );

  const columns = useMemo(() => buildResourceTypeColumns(), []);

  /** Переносит тип ресурса в архив из контекстного меню строки с синхронным замком. */
  const handleArchive = async (type: ResourceType) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      await archiveType.mutateAsync(type.id);
      toast.success(t.archivedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  /** Восстанавливает архивный тип ресурса из контекстного меню строки с синхронным замком. */
  const handleRestore = async (type: ResourceType) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      await restoreType.mutateAsync(type.id);
      toast.success(t.restoredSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    } finally {
      submittingRef.current = false;
    }
  };

  const rowMenu = useMemo(
    () =>
      buildResourceTypeRowMenu({
        onSettings: (type) => setEditingTypeId(type.id),
        onArchive: (type) => void handleArchive(type),
        onRestore: (type) => void handleRestore(type),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- стабильные мутации внутри колбэков
    [],
  );

  const createButton = (
    <Button type="button" size="default" onClick={() => setCreateOpen(true)}>
      <Plus className="size-4" strokeWidth={2} />
      <span>{ui.common.create}</span>
    </Button>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-card" data-resource-types-tab>
      <div className="flex h-14 shrink-0 items-center gap-3 px-6">
        <h1 className="flex shrink-0 items-baseline gap-2 text-xl font-semibold text-balance text-foreground">
          {t.title}
          <span className="inline-block min-w-8 font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
            {rows.length}
          </span>
        </h1>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          workspace={toolbar}
          defs={filterDefs}
          builtinPresets={builtinPresets}
          searchPlaceholder={t.searchPlaceholder}
          left={createButton}
          right={<ViewSettings viewKey={VIEW_KEY} defs={columns} />}
        />
      </div>

      <div className="min-h-0 flex-1">
        <DataTable<ResourceType>
          viewKey={VIEW_KEY}
          selectable={false}
          defs={columns}
          rows={rows}
          rowKey={(row) => row.id}
          label={t.title}
          rowMenu={rowMenu}
          isLoading={typesQuery.isLoading}
          isError={typesQuery.isError}
          onRetry={() => void typesQuery.refetch()}
          onOpenRow={(row) => setEditingTypeId(row.id)}
          emptyTitle={t.emptyTypes}
          emptyDescription={t.emptyTypesHint}
        />
      </div>

      <ResourceTypeCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => setEditingTypeId(created.id)}
      />

      {editingType ? (
        <ResourceTypeSettingsDialog
          open
          resourceType={editingType}
          allTypes={allTypes}
          definitions={allDefinitions}
          onClose={() => setEditingTypeId(null)}
        />
      ) : null}
    </div>
  );
}
