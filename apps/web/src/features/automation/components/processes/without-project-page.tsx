import { useMemo, useState } from 'react';
import type { ProcessType } from '@nodus/contracts';
import { typeConfigOf, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { Plus } from 'lucide-react';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../../shared/api/process-types-api.js';
import { CatalogPicker, CatalogPickerTile } from '../../../../shared/ui/catalog-picker.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import { TypeCardFrame } from '../../../../shared/ui/type-card-frame.js';
import { useTypeSettingsStore } from '../../../../shared/ui/type-settings-store.js';
import { BulkIsland } from '../../../../shared/views/bulk-island.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { useRowSelection } from '../../../../shared/views/use-row-selection.js';
import { ProcessTypeGlyph } from '../../../../shared/workflow/process-type-icon.js';
import { typeToneOf } from '../../../../shared/workflow/type-tone.js';

const VIEW_KEY = 'processes.no-project';

/**
 * «Без проекта» в разделе «Процессы» (#857, единый карточный стиль
 * списочных сущностей): список подключённых типов задач (`EntityCardList`),
 * с пикером подключения, пакетным отключением (`BulkIsland`) и меню строки.
 */
export function WithoutProjectPage({ canManage }: { canManage: boolean }) {
  const tasks = useLiveProcessTypes('task');
  const update = useUpdateTypeCreation();
  const toolbar = useListToolbar(VIEW_KEY);
  const openCard = useOpenCard();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);

  const rows = useMemo(() => tasks.data ?? [], [tasks.data]);
  const connected = useMemo(
    () => rows.filter((type) => typeConfigOf(type).creation.withoutProject),
    [rows],
  );
  const selection = useRowSelection(connected.map((type) => type.id));
  const selectedRows = connected.filter((type) => selection.selected.has(type.id));
  const [pickerOpen, setPickerOpen] = useState(false);

  const connectable = useMemo(
    () =>
      rows
        .filter((type) => !typeConfigOf(type).creation.withoutProject)
        .map((type) => ({
          id: type.id,
          name: type.name,
          icon: (
            <CatalogPickerTile className={typeToneOf(type.color)}>
              <ProcessTypeGlyph icon={type.icon} className="size-3" />
            </CatalogPickerTile>
          ),
        })),
    [rows],
  );

  function setAllowed(type: ProcessType, allowed: boolean) {
    const scope = typeConfigOf(type).creation;
    update.mutate({ typeId: type.id, creation: { ...scope, withoutProject: allowed } });
  }

  const q = toolbar.query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      connected.filter(
        (type) =>
          !q ||
          type.name.toLowerCase().includes(q) ||
          (type.description ?? '').toLowerCase().includes(q),
      ),
    [connected, q],
  );

  return (
    <TypeCardFrame
      bar={
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProcessType>[]}
          left={
            canManage ? (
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
      }
    >
      <div className="relative flex h-full min-h-0 flex-col">
        {!canManage ? (
          <div className="px-6 pt-3">
            <PanelNote>{ui.automation.creationScope.noWorkflowPermission}</PanelNote>
          </div>
        ) : null}

        <EntityCardList
          className="pt-3"
          items={filtered}
          itemKey={(type) => type.id}
          label={ui.automation.creationScope.tasksGroup}
          emptyTitle={q ? ui.automation.entry.searchEmpty : ui.automation.entry.connectedEmpty}
          selection={selection}
          onOpen={(type, rowEl) =>
            openCard({ kind: 'process-type', id: type.id }, rowEl.getBoundingClientRect())
          }
          icon={(type) => (
            <span
              aria-hidden
              className={cn(
                'flex size-7 items-center justify-center rounded-md border',
                typeToneOf(type.color),
              )}
            >
              <ProcessTypeGlyph icon={type.icon} className="size-3.5" />
            </span>
          )}
          title={(type) => type.name}
          subtitle={(type) => type.description}
          rowMenu={(type) => [
            {
              id: 'open',
              label: ui.common.open,
              onSelect: () => openCard({ kind: 'process-type', id: type.id }),
            },
            {
              id: 'settings',
              label: ui.automation.menuSettingsType,
              onSelect: () => openSettings({ kind: 'process-type', id: type.id }),
            },
            ...(canManage
              ? [
                  {
                    id: 'disconnect',
                    label: ui.automation.entry.disconnect,
                    onSelect: () => setAllowed(type, false),
                  },
                ]
              : []),
          ]}
        />

        <BulkIsland
          visible={canManage && selectedRows.length > 0}
          count={selectedRows.length}
          ariaLabel={ui.automation.creationScope.tasksGroup}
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
    </TypeCardFrame>
  );
}
