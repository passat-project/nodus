import { useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import type { NodeKind, ProjectType } from '@nodus/contracts';
import {
  allowedNodeKinds,
  typeAllowedInProjectType,
  typeConfigOf,
  ui,
  withProjectTypeAllowed,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';

import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../shared/api/process-types-api.js';
import { useCanManageWorkflows } from '../../../shared/api/use-can-manage-workflows.js';
import { CatalogPicker } from '../../../shared/ui/catalog-picker.js';
import { EntityCardList } from '../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../shared/ui/entity-card/card-tab-toolbar.js';
import { NodeKindTile } from '../../../shared/ui/node-kind-icon.js';
import { PanelNote } from '../../../shared/ui/panel/panel-kit.js';
import { useTypeSettingsStore } from '../../../shared/ui/type-settings-store.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { useUpdateProjectType } from '../api/project-catalog-mutations.js';
import { kindIdsAfterToggle, visibleTypeKinds } from '../lib/project-type-summary.js';
import { kindRowSummary } from '../node-kinds/components/node-kind-summary.js';
import { FolderTreeBuilder } from './folder-tree/folder-tree-builder.js';

const VIEW_KEY = 'processes.type-kinds';

/**
 * Вкладка «Типы папок» типа проекта (#556, #857):
 * список подключённых типов папок в едином карточном стиле (`EntityCardList`),
 * с пикером подключения и подсказкой включения привязанных работ — без чекбоксов
 * и нижнего островка пакетных действий.
 */
export function ProjectTypeKindsTab({
  type,
  kinds,
  canSetup,
}: {
  type: ProjectType;
  kinds: NodeKind[];
  canSetup: boolean;
}) {
  const update = useUpdateProjectType();
  const tasks = useLiveProcessTypes('task');
  const letters = useLiveProcessTypes('letter');
  const updateTypeScope = useUpdateTypeCreation();
  const canManageWorkflows = useCanManageWorkflows();
  const toolbar = useListToolbar(VIEW_KEY);
  const openSettings = useTypeSettingsStore((s) => s.openSettings);

  const visible = visibleTypeKinds(type, kinds);
  const allowed = allowedNodeKinds(type.kindIds, visible);
  const allowedIds = allowed.map((kind) => kind.id);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** Вкладка: по умолчанию открывается конструктор дерева папок (#468); при пустом дереве
   *  можно переключиться на свободный список разрешённых типов папок. */
  const hasTree = (type.folderTree?.length ?? 0) > 0;
  const [viewMode, setViewMode] = useState<'tree' | 'list'>(() => (hasTree ? 'tree' : 'list'));
  const activeMode = hasTree ? 'tree' : viewMode;

  const boundWorks = [...(tasks.data ?? []), ...(letters.data ?? [])].filter((item) => {
    const scope = typeConfigOf(item).creation;
    return (
      scope.folderKindId !== null &&
      allowedIds.includes(scope.folderKindId) &&
      !typeAllowedInProjectType(scope, type.id)
    );
  });

  const q = toolbar.query.trim().toLowerCase();
  const rows = useMemo(
    () =>
      allowed.filter(
        (kind) =>
          !q ||
          kind.name.toLowerCase().includes(q) ||
          kindRowSummary(kind).toLowerCase().includes(q),
      ),
    [allowed, q],
  );
  const connectable = useMemo(
    () =>
      visible
        .filter((kind) => !allowedIds.includes(kind.id))
        .map((kind) => ({
          id: kind.id,
          name: kind.name,
          icon: <NodeKindTile icon={kind.icon} color={kind.color} className="size-6 rounded-md" />,
        })),
    [visible, allowedIds],
  );

  function allowBoundWorks(): void {
    for (const item of boundWorks) {
      updateTypeScope.mutate({
        typeId: item.id,
        creation: withProjectTypeAllowed(typeConfigOf(item).creation, type.id, true),
      });
    }
  }

  function toggle(kindId: string, bound: boolean) {
    update.mutate({
      id: type.id,
      kindIds: kindIdsAfterToggle(type.kindIds, visible, kindId, bound),
    });
  }

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      {!hasTree ? (
        <div className="flex shrink-0 items-center gap-1 border-b border-border/70 bg-muted/20 px-4 py-1.5">
          <Button
            type="button"
            variant={activeMode === 'tree' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setViewMode('tree')}
          >
            {ui.projectScheme.tree.treeTitle}
          </Button>
          <Button
            type="button"
            variant={activeMode === 'list' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => setViewMode('list')}
          >
            {ui.projects.schemasKinds}
          </Button>
        </div>
      ) : null}

      {activeMode === 'tree' ? (
        <FolderTreeBuilder type={type} kinds={visible} canSetup={canSetup} />
      ) : (
        <>
          <CardTabToolbar>
            <ListToolbar
              className="min-w-0 flex-1 px-0"
              toolbar={toolbar}
              defs={[] as FilterFieldDef<NodeKind>[]}
              left={
                canSetup ? (
                  <Button onClick={() => setPickerOpen(true)}>
                    <Plus data-icon="inline-start" />
                    {ui.automation.entry.connectFolderKind}
                  </Button>
                ) : null
              }
              right={
                <ListToolbarSummary>
                  {ui.automation.entry.connectedSummary.replace('{count}', String(allowed.length))}
                </ListToolbarSummary>
              }
            />
          </CardTabToolbar>

          <EntityCardList
            items={rows}
            itemKey={(kind) => kind.id}
            label={ui.projects.schemasKinds}
            emptyTitle={q ? ui.automation.entry.searchEmpty : ui.automation.entry.connectedEmpty}
            onOpen={(kind) => openSettings({ kind: 'node-kind', id: kind.id })}
            icon={(kind) => (
              <NodeKindTile icon={kind.icon} color={kind.color} className="size-7 rounded-md" />
            )}
            title={(kind) => kind.name}
            badges={(kind) =>
              kind.archivedAt !== null ? (
                <NodeChip tone="muted" className="shrink-0">
                  {ui.projects.schemasKindArchived}
                </NodeChip>
              ) : null
            }
            subtitle={(kind) => kindRowSummary(kind)}
            rowMenu={(kind) => [
              {
                id: 'settings',
                label: ui.automation.menuSettingsType,
                onSelect: () => openSettings({ kind: 'node-kind', id: kind.id }),
              },
              ...(canSetup
                ? [
                    {
                      id: 'disconnect',
                      label: ui.automation.entry.disconnect,
                      onSelect: () => toggle(kind.id, false),
                    },
                  ]
                : []),
            ]}
          />

          <CatalogPicker
            title={ui.automation.entry.connectFolderKind}
            groups={[{ id: 'kind', label: ui.automation.entry.groups.folder, items: connectable }]}
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onConnect={(ids) => {
              for (const id of ids) toggle(id, true);
            }}
          />
        </>
      )}

      {canSetup && canManageWorkflows && boundWorks.length > 0 ? (
        <div className="shrink-0 px-6 pb-3">
          <PanelNote>
            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
              {ui.projects.schemasSuggestWorksNote}
              <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={allowBoundWorks}>
                <Check className="size-3.5" strokeWidth={1.75} />
                {ui.projects.schemasSuggestWorks}
              </Button>
            </span>
          </PanelNote>
        </div>
      ) : null}
    </div>
  );
}
