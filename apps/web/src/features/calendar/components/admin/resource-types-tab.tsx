import { Box, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type Resource } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { ApiError } from '../../../../shared/api-client.js';
import {
  useResources,
  useResourceTypes,
  useRestoreResourceType,
} from '../../../../shared/calendar/calendar-api.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { ResourcePassportDialog } from '../dialogs/resource-passport-dialog.js';
import { ResourceTypeCreateDialog } from './resource-type-create-dialog.js';
import { ResourceTypeResourcesView } from './resource-type-resources-view.js';
import { ResourceTypeSettingsDialog } from './resource-type-settings-dialog.js';
import { ResourceTypesSidebar } from './resource-types-sidebar.js';

/**
 * Вкладка «Автоматизация → Ресурсы» (`/automation?tab=resources`, #470):
 * 1-в-1 повторяет архитектуру «Автоматизация → Реестры» (`registries-tab.tsx`):
 * слева список типов ресурсов (`bg-card`, шапка `h-14`), справа таблица ресурсов
 * выбранного типа с кнопкой создания и шестерёнкой настроек типа в отдельном окне.
 */
export function ResourceTypesTab() {
  const t = ui.calendar.admin;
  const [showArchivedTypes, setShowArchivedTypes] = useState(false);
  const [showArchivedResources, setShowArchivedResources] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [passportOpen, setPassportOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<Resource | null>(null);

  const { data: allTypes = [], isLoading: typesLoading } = useResourceTypes({
    includeArchived: true,
  });
  const { data: allDefinitions = [] } = useCustomFieldDefinitions();
  const restoreType = useRestoreResourceType();

  const visibleTypes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTypes.filter((type) => {
      if (!showArchivedTypes && type.archivedAt !== null) return false;
      if (q && !type.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allTypes, search, showArchivedTypes]);

  // Фолбэк берём из нефильтрованного `allTypes`, чтобы поиск слева не перескакивал открытый тип справа.
  const activeType = useMemo(
    () =>
      allTypes.find((type) => type.id === selectedId) ??
      allTypes.find((type) => type.archivedAt === null) ??
      allTypes[0] ??
      null,
    [allTypes, selectedId],
  );

  const { data: typeResources = [], isLoading: resourcesLoading } = useResources(
    {
      ...(activeType ? { typeId: activeType.id } : {}),
      includeArchived: showArchivedResources,
    },
    { enabled: Boolean(activeType) },
  );

  /** Восстанавливает архивный тип ресурса прямо из баннера. */
  const handleRestoreActiveType = async () => {
    if (!activeType) return;
    try {
      await restoreType.mutateAsync(activeType.id);
      toast.success(t.restoredSuccess);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : ui.common.saveError);
    }
  };

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-card" data-resource-types-tab>
      <ResourceTypesSidebar
        search={search}
        showArchived={showArchivedTypes}
        isLoading={typesLoading}
        types={visibleTypes}
        activeTypeId={activeType?.id ?? null}
        onSearchChange={setSearch}
        onShowArchivedChange={setShowArchivedTypes}
        onSelect={setSelectedId}
        onCreate={() => setCreateOpen(true)}
      />

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        {activeType ? (
          <>
            <ResourceTypeResourcesView
              resourceType={activeType}
              resources={typeResources}
              isLoading={resourcesLoading}
              showArchivedResources={showArchivedResources}
              isRestoringType={restoreType.isPending}
              onShowArchivedResourcesChange={setShowArchivedResources}
              onAddResource={() => {
                setEditingResource(null);
                setPassportOpen(true);
              }}
              onEditResource={(res) => {
                setEditingResource(res);
                setPassportOpen(true);
              }}
              onOpenSettings={() => setSettingsOpen(true)}
              onRestoreType={() => void handleRestoreActiveType()}
            />

            <ResourceTypeSettingsDialog
              open={settingsOpen}
              resourceType={activeType}
              allTypes={allTypes}
              definitions={allDefinitions}
              onClose={() => setSettingsOpen(false)}
            />
          </>
        ) : (
          <>
            {/* Продолжение сплошной горизонтальной линии h-14 даже в пустом состоянии. */}
            <div className="h-14 shrink-0 border-b border-border" />
            <div className="flex min-h-0 flex-1 items-center justify-center p-8">
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                <Box className="size-8 text-muted-foreground/60" strokeWidth={1.5} />
                <p className="text-sm font-medium text-foreground">{t.emptyTypes}</p>
                <p className="text-xs text-muted-foreground">{t.emptyTypesHint}</p>
                <Button
                  type="button"
                  size="default"
                  className="mt-1 gap-1.5"
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus className="size-4" strokeWidth={2} />
                  <span>{t.createType}</span>
                </Button>
              </div>
            </div>
          </>
        )}
      </section>

      <ResourceTypeCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(created) => setSelectedId(created.id)}
      />

      <ResourcePassportDialog
        open={passportOpen}
        resource={editingResource}
        types={allTypes}
        defaultTypeId={activeType?.id ?? null}
        onClose={() => setPassportOpen(false)}
      />
    </div>
  );
}
