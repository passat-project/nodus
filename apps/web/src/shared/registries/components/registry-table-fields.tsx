import { Ban, Pencil, Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { customFieldKey, ui, type CustomFieldDefinition, type RegistryRow } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../lib/card-bridge.js';
import { CustomFieldValueView, refsById } from '../../custom-fields/value-view.js';
import { PersonAvatar } from '../../ui/person-avatar.js';
import type { DataTableField } from '../../views/data-table.js';
import type { RowMenuItem } from '../../views/row-menu.js';

/**
 * Формирует пункты штатного контекстного меню строки (`RowMenu` — «шашка» слева)
 * согласно правам правки, аннулирования и удаления реестра (#636, #557).
 * Для уже аннулированной строки правка и повторное аннулирование скрываются.
 */
export function buildRegistryRowMenu(opts: {
  canEdit: boolean;
  canDelete: boolean;
  canAnnul?: boolean;
  onEdit: (row: RegistryRow) => void;
  onDelete: (row: RegistryRow) => void;
  onAnnul?: (row: RegistryRow) => void;
}): ((row: RegistryRow) => RowMenuItem[]) | undefined {
  const hasAnnul = Boolean(opts.canAnnul && opts.onAnnul);
  if (!opts.canEdit && !opts.canDelete && !hasAnnul) return undefined;
  return (row) => {
    const isAnnulled = Boolean(row.annulledAt);
    const showEdit = opts.canEdit && !isAnnulled;
    const showAnnul = hasAnnul && !isAnnulled;
    const items: RowMenuItem[] = [];
    if (showEdit) {
      items.push({
        id: 'edit',
        icon: <Pencil className="size-3.5" strokeWidth={1.75} />,
        label: ui.registries.editRow,
        onSelect: () => opts.onEdit(row),
      });
    }
    if (showAnnul) {
      items.push({
        id: 'annul',
        icon: <Ban className="size-3.5" strokeWidth={1.75} />,
        label: ui.registries.annulRow,
        danger: true,
        separatorBefore: showEdit,
        onSelect: () => opts.onAnnul!(row),
      });
    }
    if (opts.canDelete && !isAnnulled) {
      items.push({
        id: 'delete',
        icon: <Trash2 className="size-3.5" strokeWidth={1.75} />,
        label: ui.registries.deleteRow,
        danger: true,
        separatorBefore: showEdit || showAnnul,
        onSelect: () => opts.onDelete(row),
      });
    }
    return items;
  };
}

/** Текст подсказки к бейджу аннулированной строки (причина, автор и дата). */
function annulBadgeTitle(row: RegistryRow): string {
  const parts: string[] = [];
  if (row.annulReason) parts.push(row.annulReason);
  if (row.annulledBy?.displayName) parts.push(row.annulledBy.displayName);
  if (row.annulledAt) parts.push(row.annulledAt.slice(0, 10));
  return parts.join(' · ') || ui.registries.annulledBadge;
}

interface UseRegistryTableFieldsArgs {
  definitions: readonly CustomFieldDefinition[];
  hideContextProject?: boolean;
}

/**
 * Колонки таблицы строк реестра (#636) для `DataTable`:
 * - привязанные портальные атрибуты реестра (видимы по умолчанию — это и есть колонки реестра!);
 * - системные колонки контекста (проект, задача), автор и дата создания.
 * Действия строки (изменить / удалить) передаются через штатный `rowMenu` таблицы `DataTable`.
 */
export function useRegistryTableFields({
  definitions,
  hideContextProject = false,
}: UseRegistryTableFieldsArgs): DataTableField<RegistryRow>[] {
  return useMemo(() => {
    const attrFields: DataTableField<RegistryRow>[] = definitions.map((def, idx) => {
      const id = customFieldKey(def.id);
      const isCounter = def.type === 'counter';
      const isNumeric = def.type === 'number' || def.type === 'money' || def.type === 'duration';
      return {
        id,
        label: def.name,
        defaultVisible: true,
        defaultWidth: isNumeric ? 120 : isCounter ? 140 : 170,
        group: 'attributes',
        attribute: def,
        locked: false,
        render: (row) => {
          const val = row.customFields[def.id];
          const formulaInfo = row.customFieldFormulas?.[def.id];
          const isAnnulled = Boolean(row.annulledAt);
          return (
            <div className="flex min-w-0 items-center gap-1.5">
              <div
                className={cn(
                  'flex min-w-0 items-center gap-1',
                  isAnnulled && 'text-muted-foreground line-through opacity-60',
                )}
              >
                <CustomFieldValueView
                  definition={def}
                  value={val}
                  refs={refsById(row.customFieldRefs)}
                  compact
                />
              </div>
              {idx === 0 && isAnnulled ? (
                <span
                  className="shrink-0 rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger"
                  title={annulBadgeTitle(row)}
                >
                  {ui.registries.annulledBadge}
                </span>
              ) : null}
              {formulaInfo?.error ? (
                <span
                  className="shrink-0 rounded bg-danger/15 px-1 font-mono text-[10px] text-danger"
                  title={formulaInfo.error.message}
                >
                  fx!
                </span>
              ) : null}
            </div>
          );
        },
      };
    });

    const systemFields: DataTableField<RegistryRow>[] = [
      ...(!hideContextProject
        ? [
            {
              id: 'project',
              label: ui.registries.systemColumns.project,
              defaultVisible: false,
              defaultWidth: 160,
              render: (row: RegistryRow) =>
                row.context.project ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openCardViaBridge({ kind: 'project', id: row.context.project!.id });
                    }}
                    className="truncate text-left text-sm underline-offset-2 hover:underline"
                  >
                    {row.context.project.name}
                  </button>
                ) : (
                  <span className="text-muted-foreground">—</span>
                ),
            },
          ]
        : []),
      {
        id: 'task',
        label: ui.registries.systemColumns.task,
        defaultVisible: false,
        defaultWidth: 170,
        render: (row) =>
          row.context.task ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openCardViaBridge({ kind: 'task', id: row.context.task!.id });
              }}
              className="truncate text-left text-sm underline-offset-2 hover:underline"
            >
              №{row.context.task.number} {row.context.task.title}
            </button>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'author',
        label: ui.registries.systemColumns.author,
        defaultVisible: true,
        defaultWidth: 150,
        render: (row) => (
          <div className="flex min-w-0 items-center gap-1.5">
            <PersonAvatar
              name={row.createdBy.displayName}
              avatarUrl={row.createdBy.avatarUrl}
              className="size-5"
            />
            <span className="truncate text-sm">{row.createdBy.displayName || '—'}</span>
          </div>
        ),
      },
      {
        id: 'createdAt',
        label: ui.registries.systemColumns.createdAt,
        defaultVisible: true,
        defaultWidth: 130,
        render: (row) => (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {row.createdAt.slice(0, 10)}
          </span>
        ),
      },
    ];

    return [...attrFields, ...systemFields];
  }, [definitions, hideContextProject]);
}
