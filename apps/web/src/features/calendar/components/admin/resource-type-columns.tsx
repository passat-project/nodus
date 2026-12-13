import { Archive, ArchiveRestore, Settings } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import type { DataTableField } from '../../../../shared/views/data-table.js';
import type { RowMenuItem } from '../../../../shared/views/row-menu.js';
import { resourceIconOf } from '../../lib/resource-visual.js';

/** Собирает краткий список активных правил типа ресурса для колонки таблицы. */
function activeRuleBadges(type: ResourceType): string[] {
  const t = ui.calendar.admin;
  const badges: string[] = [];
  if (type.allowOpenEnded) badges.push(t.ruleOpenEnded);
  if (type.allowQuantityPool) badges.push(t.rulePool);
  if (type.requiresApproval) badges.push(t.ruleApproval);
  if (type.bookableInMeeting) badges.push(t.ruleMeeting);
  return badges;
}

/** Колонки таблицы типов ресурсов (`Автоматизация → Ресурсы`, 1:1 с `FieldsTab`, #470). */
export function buildResourceTypeColumns(): DataTableField<ResourceType>[] {
  const t = ui.calendar.admin;
  const scales = ui.calendar.resources.scales;
  return [
    {
      id: 'name',
      label: t.columns.name,
      locked: true,
      defaultVisible: true,
      defaultWidth: 240,
      sortValue: (row) => row.name,
      render: (row) => {
        const Icon = resourceIconOf(row.icon);
        return (
          <div className={cn('flex min-w-0 items-center gap-2', row.archivedAt && 'opacity-60')}>
            <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="truncate text-sm font-medium text-foreground">{row.name}</span>
          </div>
        );
      },
    },
    {
      id: 'rules',
      label: t.columns.rules,
      defaultVisible: true,
      defaultWidth: 280,
      render: (row) => {
        const badges = activeRuleBadges(row);
        if (badges.length === 0) {
          return <span className="text-xs text-muted-foreground">{t.ruleDefault}</span>;
        }
        return (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {badges.map((label) => (
              <NodeChip key={label} tone="muted">
                {label}
              </NodeChip>
            ))}
          </div>
        );
      },
    },
    {
      id: 'defaultScale',
      label: t.columns.defaultScale,
      defaultVisible: true,
      defaultWidth: 120,
      sortValue: (row) => row.defaultScale,
      render: (row) => (
        <span className="text-sm text-secondary-foreground">{scales[row.defaultScale]}</span>
      ),
    },
    {
      id: 'resourcesCount',
      label: t.columns.resourcesCount,
      defaultVisible: true,
      defaultWidth: 110,
      sortValue: (row) => row.resourcesCount,
      render: (row) => (
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {row.resourcesCount}
        </span>
      ),
    },
    {
      id: 'access',
      label: t.columns.access,
      defaultVisible: true,
      defaultWidth: 160,
      render: (row) => {
        const restricted =
          row.access.book.mode === 'restricted' || row.access.manageResources.mode === 'restricted';
        return (
          <span className="text-sm text-secondary-foreground">
            {restricted ? t.accessSummaryRestricted : t.accessSummaryAll}
          </span>
        );
      },
    },
    {
      id: 'status',
      label: t.columns.status,
      defaultVisible: true,
      defaultWidth: 130,
      sortValue: (row) => (row.archivedAt ? 1 : 0),
      render: (row) =>
        row.archivedAt ? (
          <span className="inline-flex rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {t.statusArchived}
          </span>
        ) : (
          <span className="inline-flex rounded-md bg-success/15 px-2 py-0.5 text-xs font-medium text-success">
            {t.statusActive}
          </span>
        ),
    },
  ];
}

/** Пункты контекстного меню строки (`rowMenu`) для таблицы типов ресурсов. */
export function buildResourceTypeRowMenu(opts: {
  onSettings: (type: ResourceType) => void;
  onArchive: (type: ResourceType) => void;
  onRestore: (type: ResourceType) => void;
}): (row: ResourceType) => RowMenuItem[] {
  const t = ui.calendar.admin;
  return (row) => {
    const items: RowMenuItem[] = [
      {
        id: 'settings',
        icon: <Settings className="size-4" strokeWidth={1.75} />,
        label: t.settings,
        onSelect: () => opts.onSettings(row),
      },
    ];
    if (row.code !== 'meeting_rooms') {
      if (row.archivedAt) {
        items.push({
          id: 'restore',
          icon: <ArchiveRestore className="size-4" strokeWidth={1.75} />,
          label: t.restoreType,
          separatorBefore: true,
          onSelect: () => opts.onRestore(row),
        });
      } else {
        items.push({
          id: 'archive',
          icon: <Archive className="size-4" strokeWidth={1.75} />,
          label: t.archiveType,
          danger: true,
          separatorBefore: true,
          onSelect: () => opts.onArchive(row),
        });
      }
    }
    return items;
  };
}
