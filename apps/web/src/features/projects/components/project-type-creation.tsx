import { useMemo, useState } from 'react';
import type { ProcessType, ProjectType } from '@nodus/contracts';
import { typeConfigOf, ui, withProjectTypeAllowed } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../shared/api/process-types-api.js';
import { useCanManageWorkflows } from '../../../shared/api/use-can-manage-workflows.js';
import { CatalogPicker, CatalogPickerTile } from '../../../shared/ui/catalog-picker.js';
import { EntityCardList } from '../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../shared/ui/entity-card/card-tab-toolbar.js';
import { PanelNote } from '../../../shared/ui/panel/panel-kit.js';
import { useTypeSettingsStore } from '../../../shared/ui/type-settings-store.js';
import { BulkIsland } from '../../../shared/views/bulk-island.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { useRowSelection } from '../../../shared/views/use-row-selection.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';
import { typeToneOf } from '../../../shared/workflow/type-tone.js';

const VIEW_KEY = 'processes.type-creation';

/** Тип подключён к типу проекта: исключения хранит сам тип (#665). */
function connectedTo(item: ProcessType, projectTypeId: string): boolean {
  return !typeConfigOf(item).creation.excludedProjectTypeIds.includes(projectTypeId);
}

/**
 * Вкладка «Что здесь можно создавать» типа проекта (#665, ADR-0041 п.9):
 * список подключённых типов задач в едином карточном стиле (`EntityCardList`),
 * с пикером подключения (`CatalogPicker`), пакетным отключением (`BulkIsland`)
 * и меню строки без лишних табличных колонок и настройки видимости колонок.
 */
export function ProjectTypeCreationTab({
  type,
  canSetup,
}: {
  type: ProjectType;
  canSetup: boolean;
}) {
  const tasks = useLiveProcessTypes('task');
  const update = useUpdateTypeCreation();
  const toolbar = useListToolbar(VIEW_KEY);
  const openCard = useOpenCard();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);
  const canManage = useCanManageWorkflows();
  const canSave = canSetup && canManage;

  const rows = useMemo(() => tasks.data ?? [], [tasks.data]);
  const connected = useMemo(
    () => rows.filter((item) => connectedTo(item, type.id)),
    [rows, type.id],
  );
  const selection = useRowSelection(connected.map((item) => item.id));
  const selectedRows = connected.filter((item) => selection.selected.has(item.id));
  const [pickerOpen, setPickerOpen] = useState(false);

  const q = toolbar.query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      connected.filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          (item.description ?? '').toLowerCase().includes(q),
      ),
    [connected, q],
  );

  function setAllowed(item: ProcessType, allowed: boolean): void {
    const scope = typeConfigOf(item).creation;
    const boundHere =
      !allowed &&
      scope.folderKindId !== null &&
      (type.kindIds === null || type.kindIds.includes(scope.folderKindId));
    if (boundHere) toast.warning(ui.automation.creationScope.unbindWarning);
    update.mutate({ typeId: item.id, creation: withProjectTypeAllowed(scope, type.id, allowed) });
  }

  const connectable = useMemo(
    () =>
      rows
        .filter((item) => !connectedTo(item, type.id))
        .map((item) => ({
          id: item.id,
          name: item.name,
          icon: (
            <CatalogPickerTile className={typeToneOf(item.color)}>
              <ProcessTypeGlyph icon={item.icon} className="size-3" />
            </CatalogPickerTile>
          ),
        })),
    [rows, type.id],
  );

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProcessType>[]}
          left={
            canSave ? (
              <Button onClick={() => setPickerOpen(true)}>
                <Plus data-icon="inline-start" />
                {ui.automation.entry.connectTaskType}
              </Button>
            ) : undefined
          }
          right={
            <ListToolbarSummary>
              {ui.automation.entry.connectedSummary.replace('{count}', String(connected.length))}
            </ListToolbarSummary>
          }
        />
      </CardTabToolbar>
      {canSetup && !canSave ? (
        <div className="px-6 pb-2">
          <PanelNote>{ui.automation.creationScope.noWorkflowPermission}</PanelNote>
        </div>
      ) : null}

      <EntityCardList
        items={filtered}
        itemKey={(item) => item.id}
        label={ui.projects.schemasCreationPage}
        emptyTitle={q ? ui.automation.entry.searchEmpty : ui.automation.entry.connectedEmpty}
        selection={selection}
        onOpen={(item, rowEl) =>
          openCard({ kind: 'process-type', id: item.id }, rowEl.getBoundingClientRect())
        }
        icon={(item) => (
          <span
            aria-hidden
            className={cn(
              'flex size-7 items-center justify-center rounded-md border',
              typeToneOf(item.color),
            )}
          >
            <ProcessTypeGlyph icon={item.icon} className="size-3.5" />
          </span>
        )}
        title={(item) => item.name}
        subtitle={(item) => item.description}
        rowMenu={(item) => [
          {
            id: 'open',
            label: ui.common.open,
            onSelect: () => openCard({ kind: 'process-type', id: item.id }),
          },
          {
            id: 'settings',
            label: ui.automation.menuSettingsType,
            onSelect: () => openSettings({ kind: 'process-type', id: item.id }),
          },
          ...(canSave
            ? [
                {
                  id: 'disconnect',
                  label: ui.automation.entry.disconnect,
                  onSelect: () => setAllowed(item, false),
                },
              ]
            : []),
        ]}
      />

      <BulkIsland
        visible={canSave && selectedRows.length > 0}
        count={selectedRows.length}
        ariaLabel={ui.projects.schemasCreationPage}
        onClear={selection.clear}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            for (const item of selectedRows) setAllowed(item, false);
            selection.clear();
          }}
        >
          {ui.automation.entry.disconnectSelected}
        </Button>
      </BulkIsland>
      <CatalogPicker
        title={ui.automation.entry.connectTaskType}
        groups={[{ id: 'task', label: ui.automation.entry.groups.task, items: connectable }]}
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onConnect={(ids) => {
          for (const id of ids) {
            const item = rows.find((row) => row.id === id);
            if (item) setAllowed(item, true);
          }
        }}
      />
    </div>
  );
}
