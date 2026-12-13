import { Plus, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import {
  useArchiveResourceType,
  useResourceTypes,
  useRestoreResourceType,
} from '../../../../shared/calendar/calendar-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { DataTable } from '../../../../shared/views/data-table.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import { buildResourceTypeColumns, buildResourceTypeRowMenu } from './resource-type-columns.js';
import { ResourceTypeCreateDialog } from './resource-type-create-dialog.js';
import { ResourceTypeSettingsDialog } from './resource-type-settings-dialog.js';

const VIEW_KEY = 'resource-types.list';

/**
 * Вкладка «Автоматизация → Ресурсы» (`/automation?tab=resources`, #470):
 * 1-в-1 повторяет шаблон «Автоматизация → Атрибуты» (`fields-tab.tsx`) — одна
 * полноширинная таблица типов ресурсов с шапкой `h-14`, кнопкой «Создать»,
 * поиском и фильтром архивных. Клик по строке открывает окно настроек типа;
 * сами ресурсы наполняются ответственными в разделе «Календарь → Ресурсы».
 */
export function ResourceTypesTab() {
  const t = ui.calendar.admin;
  const toolbar = useListToolbar(VIEW_KEY);
  const [showArchived, setShowArchived] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);

  const typesQuery = useResourceTypes({ includeArchived: true });
  const allTypes = useMemo(() => typesQuery.data ?? [], [typesQuery.data]);
  const { data: allDefinitions = [] } = useCustomFieldDefinitions();
  const archiveType = useArchiveResourceType();
  const restoreType = useRestoreResourceType();

  const q = toolbar.query.trim().toLowerCase();
  const rows = useMemo(
    () =>
      allTypes.filter((type) => {
        if (!showArchived && type.archivedAt !== null) return false;
        if (q && !type.name.toLowerCase().includes(q)) return false;
        return true;
      }),
    [allTypes, showArchived, q],
  );

  const editingType = useMemo(
    () => allTypes.find((type) => type.id === editingTypeId) ?? null,
    [allTypes, editingTypeId],
  );

  const columns = useMemo(() => buildResourceTypeColumns(), []);

  /** Переносит тип ресурса в архив из контекстного меню строки. */
  const handleArchive = async (type: ResourceType) => {
    try {
      await archiveType.mutateAsync(type.id);
      toast.success(t.archivedSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  /** Восстанавливает архивный тип ресурса из контекстного меню строки. */
  const handleRestore = async (type: ResourceType) => {
    try {
      await restoreType.mutateAsync(type.id);
      toast.success(t.restoredSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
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
          defs={[]}
          searchPlaceholder={t.searchPlaceholder}
          left={createButton}
          right={
            <div className="flex shrink-0 items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title={t.filterButton}
                    aria-label={t.filterButton}
                    className={cn(
                      'relative size-8 shrink-0',
                      showArchived ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                    {showArchived ? (
                      <span
                        aria-hidden
                        className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
                      />
                    ) : null}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto min-w-52">
                  <DropdownMenuCheckboxItem
                    checked={showArchived}
                    onCheckedChange={(checked) => setShowArchived(Boolean(checked))}
                  >
                    {t.showArchived}
                  </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <ViewSettings viewKey={VIEW_KEY} defs={columns} />
            </div>
          }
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
