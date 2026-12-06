import { useCallback, useMemo, useState } from 'react';
import type { ProcessType, ProjectType } from '@nodus/contracts';
import { allowedNodeKinds, typeConfigOf, ui, withProjectTypeAllowed } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { Plus } from 'lucide-react';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useUpdateTypeCreation } from '../../../../shared/api/process-types-api.js';
import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { CatalogPicker, CatalogPickerTile } from '../../../../shared/ui/catalog-picker.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import { identityTone } from '../../../../shared/ui/identity-tone.js';
import { useTypeSettingsStore } from '../../../../shared/ui/type-settings-store.js';
import { BulkIsland } from '../../../../shared/views/bulk-island.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { useRowSelection } from '../../../../shared/views/use-row-selection.js';
import { ProcessTypeGlyph } from '../../../../shared/workflow/process-type-icon.js';

const VIEW_KEY = 'processes.type-scope';

/**
 * Вкладка «Где создаётся» типа задачи/письма (#665, ADR-0041 п.9):
 * список подключённых типов проектов в едином карточном стиле (`EntityCardList`),
 * с пикером подключения, пакетным отключением (`BulkIsland`) и сводкой папок
 * под названием — без лишней таблицы и шестерёнки настройки колонок.
 */
export function ProcessTypeCreationTab({ type, canSave }: { type: ProcessType; canSave: boolean }) {
  const projectTypes = useProjectTypes();
  const kindsQuery = useNodeKinds();
  const update = useUpdateTypeCreation();
  const toolbar = useListToolbar(VIEW_KEY);
  const openCard = useOpenCard();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);

  const scope = typeConfigOf(type).creation;
  const kinds = useMemo(
    () => (kindsQuery.data ?? []).filter((kind) => kind.archivedAt === null),
    [kindsQuery.data],
  );
  const kindsText = useCallback(
    (projectType: ProjectType): string =>
      projectType.kindIds === null
        ? ui.projects.schemasKindsSummaryAll.replace('{count}', String(kinds.length))
        : ui.projects.schemasKindsSummary
            .replace('{allowed}', String(allowedNodeKinds(projectType.kindIds, kinds).length))
            .replace('{total}', String(kinds.length)),
    [kinds],
  );
  const connectedTo = useCallback(
    (projectType: ProjectType) => !scope.excludedProjectTypeIds.includes(projectType.id),
    [scope.excludedProjectTypeIds],
  );
  const rows = useMemo(
    () => (projectTypes.data ?? []).filter((item) => item.archivedAt === null && connectedTo(item)),
    [projectTypes.data, connectedTo],
  );
  const selection = useRowSelection(rows.map((item) => item.id));
  const selectedRows = rows.filter((item) => selection.selected.has(item.id));
  const [pickerOpen, setPickerOpen] = useState(false);
  const q = toolbar.query.trim().toLowerCase();
  const filtered = useMemo(
    () => rows.filter((item) => !q || item.name.toLowerCase().includes(q)),
    [rows, q],
  );
  const connectable = useMemo(
    () =>
      (projectTypes.data ?? [])
        .filter((item) => item.archivedAt === null && !connectedTo(item))
        .map((item) => ({
          id: item.id,
          name: item.name,
          icon: (
            <CatalogPickerTile className={identityTone[item.color].tile}>
              <ProcessTypeGlyph icon={item.icon} className="size-3" />
            </CatalogPickerTile>
          ),
        })),
    [projectTypes.data, connectedTo],
  );

  function setAllowed(projectTypeId: string, allowed: boolean) {
    update.mutate({
      typeId: type.id,
      creation: withProjectTypeAllowed(scope, projectTypeId, allowed),
    });
  }

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProjectType>[]}
          left={
            canSave ? (
              <Button onClick={() => setPickerOpen(true)}>
                <Plus data-icon="inline-start" />
                {ui.automation.entry.connectProjectType}
              </Button>
            ) : undefined
          }
          right={
            <ListToolbarSummary>
              {ui.automation.entry.connectedSummary.replace('{count}', String(rows.length))}
            </ListToolbarSummary>
          }
        />
      </CardTabToolbar>

      <EntityCardList
        items={filtered}
        itemKey={(projectType) => projectType.id}
        label={ui.automation.creationScope.sectionTitle}
        emptyTitle={q ? ui.automation.entry.searchEmpty : ui.automation.entry.connectedEmpty}
        selection={selection}
        onOpen={(projectType, rowEl) =>
          openCard({ kind: 'project-type', id: projectType.id }, rowEl.getBoundingClientRect())
        }
        icon={(projectType) => (
          <span
            aria-hidden
            className={cn(
              'flex size-7 items-center justify-center rounded-md border',
              identityTone[projectType.color].tile,
            )}
          >
            <ProcessTypeGlyph icon={projectType.icon} className="size-3.5" />
          </span>
        )}
        title={(projectType) => projectType.name}
        subtitle={(projectType) => kindsText(projectType)}
        rowMenu={(projectType) => [
          {
            id: 'open',
            label: ui.common.open,
            onSelect: () => openCard({ kind: 'project-type', id: projectType.id }),
          },
          {
            id: 'settings',
            label: ui.automation.menuSettingsType,
            onSelect: () => openSettings({ kind: 'project-type', id: projectType.id }),
          },
          ...(canSave
            ? [
                {
                  id: 'disconnect',
                  label: ui.automation.entry.disconnect,
                  onSelect: () => setAllowed(projectType.id, false),
                },
              ]
            : []),
        ]}
      />

      <BulkIsland
        visible={canSave && selectedRows.length > 0}
        count={selectedRows.length}
        ariaLabel={ui.automation.creationScope.sectionTitle}
        onClear={selection.clear}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            for (const item of selectedRows) setAllowed(item.id, false);
            selection.clear();
          }}
        >
          {ui.automation.entry.disconnectSelected}
        </Button>
      </BulkIsland>
      <CatalogPicker
        title={ui.automation.entry.connectProjectType}
        groups={[{ id: 'project', label: ui.automation.entry.groups.project, items: connectable }]}
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onConnect={(ids) => {
          for (const id of ids) setAllowed(id, true);
        }}
      />
    </div>
  );
}
