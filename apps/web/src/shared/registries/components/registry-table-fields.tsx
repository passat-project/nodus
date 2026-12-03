import { Ban, Pencil } from 'lucide-react';
import { useMemo } from 'react';
import {
  customFieldKey,
  ui,
  type CustomFieldDefinition,
  type Registry,
  type RegistryRow,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { openCardViaBridge } from '../../lib/card-bridge.js';
import { CustomFieldValueView, refsById } from '../../custom-fields/value-view.js';
import { PersonAvatar } from '../../ui/person-avatar.js';
import type { DataTableField } from '../../views/data-table.js';

interface UseRegistryTableFieldsArgs {
  registry: Registry;
  definitions: readonly CustomFieldDefinition[];
  hideContextProject?: boolean;
  onEditRow?: (row: RegistryRow) => void;
  onVoidRow?: (row: RegistryRow) => void;
}

/**
 * Колонки таблицы строк реестра (#636) для `DataTable`:
 * - привязанные портальные атрибуты реестра (видимы по умолчанию — это и есть колонки реестра!);
 * - системные колонки контекста (проект, задача), автор, дата создания, статус аннулирования;
 * - строка действий (изменить / аннулировать) при наличии соответствующих прав.
 */
export function useRegistryTableFields({
  registry,
  definitions,
  hideContextProject = false,
  onEditRow,
  onVoidRow,
}: UseRegistryTableFieldsArgs): DataTableField<RegistryRow>[] {
  return useMemo(() => {
    const canEdit = registry.viewer.canEdit && !registry.appendOnly && Boolean(onEditRow);
    const canVoid = registry.viewer.canVoid && Boolean(onVoidRow);

    const attrFields: DataTableField<RegistryRow>[] = definitions.map((def) => {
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
          const voided = row.voidedAt !== null;
          return (
            <div
              className={cn('flex min-w-0 items-center gap-1', voided && 'line-through opacity-55')}
            >
              <CustomFieldValueView
                definition={def}
                value={val}
                refs={refsById(row.customFieldRefs)}
                compact
              />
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
      {
        id: 'voided',
        label: ui.registries.systemColumns.voided,
        defaultVisible: false,
        defaultWidth: 180,
        render: (row) =>
          row.voidedAt ? (
            <span
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-danger/30 bg-danger/10 px-1.5 py-0.5 text-xs text-danger"
              title={row.voidReason ?? undefined}
            >
              <span className="truncate leading-none pt-px">
                {row.voidReason
                  ? `${ui.registries.voidedBadge}: ${row.voidReason}`
                  : ui.registries.voidedBadge}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ];

    const actionsField: DataTableField<RegistryRow>[] =
      canEdit || canVoid
        ? [
            {
              id: '_actions',
              label: '',
              defaultVisible: true,
              defaultWidth: 72,
              locked: true,
              render: (row) => {
                if (row.voidedAt) {
                  return (
                    <span
                      className="rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger"
                      title={row.voidReason ?? ui.registries.voidedBadge}
                    >
                      {ui.registries.voidedBadge}
                    </span>
                  );
                }
                return (
                  <div className="flex items-center justify-end gap-0.5">
                    {canEdit ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditRow?.(row);
                        }}
                        title={ui.registries.editRow}
                        aria-label={ui.registries.editRow}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Pencil className="size-3.5" strokeWidth={1.75} />
                      </button>
                    ) : null}
                    {canVoid ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onVoidRow?.(row);
                        }}
                        title={ui.registries.voidRow}
                        aria-label={ui.registries.voidRow}
                        className="rounded p-1 text-muted-foreground hover:bg-danger/10 hover:text-danger"
                      >
                        <Ban className="size-3.5" strokeWidth={1.75} />
                      </button>
                    ) : null}
                  </div>
                );
              },
            },
          ]
        : [];

    return [...attrFields, ...systemFields, ...actionsField];
  }, [registry, definitions, hideContextProject, onEditRow, onVoidRow]);
}
