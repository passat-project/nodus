import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { NodeKind, ProjectType } from '@nodus/contracts';
import { filterWithLayoutFallback, kindAllowedByType, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { Plus } from 'lucide-react';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { EntityCardList } from '../../../../shared/ui/entity-card-list.js';
import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import { identityTone } from '../../../../shared/ui/identity-tone.js';
import { useTypeSettingsStore } from '../../../../shared/ui/type-settings-store.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import { ListToolbar, ListToolbarSummary } from '../../../../shared/views/list-toolbar.js';
import { useListToolbar } from '../../../../shared/views/use-list-toolbar.js';
import { ProcessTypeGlyph } from '../../../../shared/workflow/process-type-icon.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { kindIdsAfterToggle, kindsSummary } from '../../lib/project-type-summary.js';

const VIEW_KEY = 'processes.kind-usage';

/**
 * Вкладка «Где используется» экрана типа папки (#857, единый стиль списочных
 * сущностей «Процессов»): кнопка создания типа проекта слева, поиск, сводка
 * количества справа и карточный список (`EntityCardList`) без настройки колонок.
 */
export function NodeKindUsageSection({
  kind,
  canSetup = true,
  renderProjectTypeCreate,
}: {
  kind: NodeKind;
  /** Право настройки типов проектов (`project.setup.manage`): без него кнопка создания скрыта. */
  canSetup?: boolean;
  renderProjectTypeCreate?: (slot: {
    onClose: () => void;
    onCreated: (id: string) => void;
    baseId?: string;
  }) => ReactNode;
}) {
  const typesQuery = useProjectTypes();
  const kindsQuery = useNodeKinds();
  const updateType = useUpdateProjectType();
  const openCard = useOpenCard();
  const openSettings = useTypeSettingsStore((s) => s.openSettings);
  const toolbar = useListToolbar(VIEW_KEY);
  const kinds = useMemo(() => kindsQuery.data ?? [], [kindsQuery.data]);
  const types = (typesQuery.data ?? []).filter((type) => type.archivedAt === null);
  const allowed = types.filter((type) => kindAllowedByType(type.kindIds, kind.id));
  const aliveKinds = useMemo(() => kinds.filter((item) => item.archivedAt === null), [kinds]);
  const [createOpen, setCreateOpen] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = pendingId ? types.find((type) => type.id === pendingId) : undefined;

  useEffect(() => {
    if (!pending) return;
    updateType.mutate({
      id: pending.id,
      kindIds: kindIdsAfterToggle(pending.kindIds, aliveKinds, kind.id, true),
    });
    setPendingId(null);
  }, [pending, aliveKinds, kind.id, updateType]);

  const q = toolbar.query.trim();
  // Поиск типов проектов в «Где используется» с fallback по раскладке клавиатуры.
  const rows = filterWithLayoutFallback(
    allowed,
    toolbar.query,
    (type, needle) =>
      type.name.toLowerCase().includes(needle) ||
      kindsSummary(type, kinds).toLowerCase().includes(needle),
  );
  const emptyTitle = q
    ? ui.automation.entry.searchEmpty
    : types.length === 0
      ? ui.automation.creationScope.projectTypesEmpty
      : ui.nodeKinds.screen.usageEmpty;

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={[] as FilterFieldDef<ProjectType>[]}
          left={
            canSetup ? (
              <Button onClick={() => setCreateOpen(true)}>
                <Plus data-icon="inline-start" />
                {ui.automation.entry.createProjectType}
              </Button>
            ) : undefined
          }
          right={
            <ListToolbarSummary>
              {ui.nodeKinds.screen.usageSummary.replace('{count}', String(allowed.length))}
            </ListToolbarSummary>
          }
        />
      </CardTabToolbar>

      <EntityCardList
        items={rows}
        itemKey={(type) => type.id}
        label={ui.nodeKinds.screen.usage}
        emptyTitle={emptyTitle}
        onOpen={(type, rowEl) =>
          openCard({ kind: 'project-type', id: type.id }, rowEl.getBoundingClientRect())
        }
        icon={(type) => (
          <span
            aria-hidden
            className={cn(
              'flex size-7 items-center justify-center rounded-md border',
              identityTone[type.color].tile,
            )}
          >
            <ProcessTypeGlyph icon={type.icon} className="size-3.5" />
          </span>
        )}
        title={(type) => type.name}
        subtitle={(type) => kindsSummary(type, kinds)}
        rowMenu={(type) => [
          {
            id: 'open',
            label: ui.common.open,
            onSelect: () => openCard({ kind: 'project-type', id: type.id }),
          },
          {
            id: 'settings',
            label: ui.automation.menuSettingsType,
            onSelect: () => openSettings({ kind: 'project-type', id: type.id }),
          },
        ]}
      />

      {createOpen && renderProjectTypeCreate
        ? renderProjectTypeCreate({
            onClose: () => setCreateOpen(false),
            onCreated: (id) => setPendingId(id),
          })
        : null}
    </div>
  );
}
