import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { NodeKind, ProcessType } from '@nodus/contracts';
import { filterWithLayoutFallback, typeConfigOf, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';
import { Plus } from 'lucide-react';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import {
  useLiveProcessTypes,
  useUpdateTypeCreation,
} from '../../../../shared/api/process-types-api.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import { PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import { useTypeSettingsStore } from '../../../../shared/ui/type-settings-store.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { ProcessTypeGlyph } from '../../../../shared/workflow/process-type-icon.js';
import { typeToneOf } from '../../../../shared/workflow/type-tone.js';

const VIEW_KEY = 'processes.kind-works';

/**
 * Вкладка «Типы задач в папке» экрана типа папки (#857, единый стиль
 * списочных сущностей «Процессов»): кнопка создания слева, поиск и
 * карточный список (`EntityCardList`) с тумблером привязки и меню строки.
 */
export function NodeKindWorksSection({
  kind,
  canManage,
  renderProcessTypeCreate,
}: {
  kind: NodeKind;
  canManage: boolean;
  /** Окно создания типа задачи (слот фичи automation, I6): создан — сразу
   *  привязан к этой папке (`creation.folderKindId`). */
  renderProcessTypeCreate?: (slot: {
    onClose: () => void;
    onCreated: (id: string) => void;
    baseId?: string;
  }) => ReactNode;
}) {
  const tasks = useLiveProcessTypes('task');
  const update = useUpdateTypeCreation();
  const toolbar = useListToolbar(VIEW_KEY);
  const openCard = useOpenCard();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);
  const all = useMemo(() => tasks.data ?? [], [tasks.data]);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = pendingId ? all.find((type) => type.id === pendingId) : undefined;

  useEffect(() => {
    if (!pending) return;
    const scope = typeConfigOf(pending).creation;
    update.mutate({ typeId: pending.id, creation: { ...scope, folderKindId: kind.id } });
    setPendingId(null);
  }, [pending, kind.id, update]);

  const q = toolbar.query.trim();
  // Поиск типов задач вида папки с fallback по раскладке клавиатуры.
  const rows = useMemo(
    () =>
      filterWithLayoutFallback(
        all,
        toolbar.query,
        (type, needle) =>
          type.name.toLowerCase().includes(needle) ||
          (type.description ?? '').toLowerCase().includes(needle),
      ),
    [all, toolbar.query],
  );

  if (all.length === 0) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <Empty>
          <EmptyTitle>{ui.nodeKinds.screen.worksEmpty}</EmptyTitle>
        </Empty>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProcessType>[]}
          left={
            canManage ? (
              <Button onClick={() => setCreateOpen(true)}>
                <Plus data-icon="inline-start" />
                {ui.automation.entry.createTaskType}
              </Button>
            ) : undefined
          }
        />
      </CardTabToolbar>
      {!canManage ? (
        <div className="px-6 pb-2">
          <PanelNote>{ui.automation.creationScope.noWorkflowPermission}</PanelNote>
        </div>
      ) : null}

      <EntityCardList
        items={rows}
        itemKey={(type) => type.id}
        label={ui.nodeKinds.screen.works}
        emptyTitle={q ? ui.automation.entry.searchEmpty : ui.nodeKinds.screen.worksEmpty}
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
        trailing={(type) => {
          const scope = typeConfigOf(type).creation;
          return (
            <Switch
              checked={scope.folderKindId === kind.id}
              disabled={!canManage || update.isPending}
              aria-label={`${type.name}: ${ui.nodeKinds.screen.worksBound}`}
              onCheckedChange={(checked) =>
                update.mutate({
                  typeId: type.id,
                  creation: { ...scope, folderKindId: checked ? kind.id : null },
                })
              }
            />
          );
        }}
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
        ]}
      />

      {createOpen && renderProcessTypeCreate
        ? renderProcessTypeCreate({
            onClose: () => setCreateOpen(false),
            onCreated: (id) => setPendingId(id),
          })
        : null}
    </div>
  );
}
