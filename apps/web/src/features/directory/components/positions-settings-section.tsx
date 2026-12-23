import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { Position, UserListItem } from '@nodus/contracts';
import { ErrorCode, filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { ApiError } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { usePositions } from '../../../shared/api/positions.js';
import { DataTable, type DataTableField } from '../../../shared/views/data-table.js';
import type { RowMenuItem } from '../../../shared/views/row-menu.js';
import {
  useCreatePosition,
  useDeletePosition,
  useReassignPosition,
  useUpdatePosition,
} from '../api/directory-api.js';
import { PositionNameDialog, normalizePositionName } from './position-name-dialog.js';
import { ReassignPositionDialog } from './position-delete-dialogs.js';

/**
 * Раздел «Должности» окна «Настройки сотрудников» (#1151): стандартная
 * `DataTable` портала — колонки «Должность»/«Сотрудников», меню строки в
 * ведущей колонке, над таблицей «Добавить» и поиск. Создание/переименование/
 * удаление — только `directory.manage`; читают все. Клик по строке — то же,
 * что «Переименовать» в меню. Удаление: без сотрудников — сразу; с
 * сотрудниками — сначала «Перевести сотрудников» на другую активную
 * управленческую должность (уволенные тоже считаются и переназначаются).
 */
export function PositionsSettingsSection({
  users,
  canManage,
}: {
  users: readonly UserListItem[];
  canManage: boolean;
}) {
  const positionsQuery = usePositions('management');
  const positions = useMemo(() => positionsQuery.data ?? [], [positionsQuery.data]);
  const create = useCreatePosition('management');
  const update = useUpdatePosition('management');
  const remove = useDeletePosition('management');
  const reassign = useReassignPosition('management');
  const [query, setQuery] = useState('');
  const [nameDialog, setNameDialog] = useState<{ open: boolean; position: Position | null }>({
    open: false,
    position: null,
  });
  const [reassignFor, setReassignFor] = useState<Position | null>(null);
  // Число держателей из ответа сервера (409): локальный список мог устареть.
  const [reassignHolders, setReassignHolders] = useState<number | null>(null);

  // Сотрудники на должности — все статусы: уволенные тоже переназначаются.
  const holdersById = useMemo(() => {
    const counts = new Map<string, number>();
    for (const user of users) {
      if (!user.positionId) continue;
      counts.set(user.positionId, (counts.get(user.positionId) ?? 0) + 1);
    }
    return counts;
  }, [users]);
  const holdersOf = (id: string) => holdersById.get(id) ?? 0;

  const pending = create.isPending || update.isPending || remove.isPending || reassign.isPending;
  const targets = reassignFor ? positions.filter((position) => position.id !== reassignFor.id) : [];
  const search = query.trim();
  // Фильтрация должностей по названию с fallback по раскладке клавиатуры.
  const rows = useMemo(
    () =>
      filterWithLayoutFallback(positions, search, (position, needle) =>
        position.name.toLocaleLowerCase('ru').includes(needle),
      ),
    [positions, search],
  );
  const existingNames = useMemo(
    () => positions.map((position) => normalizePositionName(position.name)),
    [positions],
  );

  const defs: DataTableField<Position>[] = useMemo(
    () => [
      {
        id: 'name',
        label: ui.employees.position,
        defaultVisible: true,
        locked: true,
        // Гибкая колонка (#1151): забирает остаток ширины, длинные названия
        // обрезаются с полным текстом в title — соседняя числовая колонка
        // всегда видна и не уезжает в горизонтальный скролл.
        flex: true,
        minWidth: 180,
        render: (position) => (
          <span className="min-w-0 truncate" title={position.name}>
            {position.name}
          </span>
        ),
        sortValue: (position) => position.name,
      },
      {
        id: 'holders',
        label: ui.employees.positionHolders,
        defaultVisible: true,
        // Фиксированная числовая колонка: ширина по шапке «Сотрудников»
        // (128 design-px = 160 на экране при масштабе 1.25), не растягивается
        // и не сжимается при ресайзе соседа; цифры и шапка — по центру.
        defaultWidth: 128,
        minWidth: 128,
        maxWidth: 128,
        align: 'center',
        render: (position) => (
          <span className="font-mono text-label-sm tabular-nums">
            {holdersById.get(position.id) ?? 0}
          </span>
        ),
        sortValue: (position) => holdersById.get(position.id) ?? 0,
      },
    ],
    [holdersById],
  );

  function openRename(position: Position) {
    setNameDialog({ open: true, position });
  }

  function requestDelete(position: Position) {
    if (pending) return;
    if (holdersOf(position.id) > 0) {
      setReassignHolders(null);
      setReassignFor(position);
      return;
    }
    remove.mutate(position.id, {
      onError: (error) => {
        if (error instanceof ApiError && error.code === ErrorCode.DIRECTORY_POSITION_IN_USE) {
          // Сотрудник появился после отрисовки — открываем переназначение
          // со свежим числом от сервера.
          const details = error.details as { holders?: number } | undefined;
          setReassignHolders(typeof details?.holders === 'number' ? details.holders : null);
          setReassignFor(position);
          return;
        }
        toastApiError(error);
      },
    });
  }

  function submitReassign(targetId: string) {
    if (!reassignFor || pending) return;
    reassign.mutate(
      { id: reassignFor.id, targetId },
      {
        onSuccess: () => {
          setReassignFor(null);
          setReassignHolders(null);
        },
      },
    );
  }

  function rowMenu(position: Position): RowMenuItem[] {
    return [
      {
        id: 'rename',
        icon: <Pencil className="size-3.5" />,
        label: ui.employees.renamePosition,
        onSelect: () => openRename(position),
      },
      {
        id: 'delete',
        icon: <Trash2 className="size-3.5" />,
        label: ui.employees.positionDelete,
        danger: true,
        separatorBefore: true,
        onSelect: () => requestDelete(position),
      },
    ];
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 items-center gap-2">
        {canManage ? (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => setNameDialog({ open: true, position: null })}
          >
            <Plus data-icon="inline-start" />
            {ui.employees.positionAdd}
          </Button>
        ) : null}
        <div className="relative min-w-0 flex-1">
          <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={ui.employees.positionSearch}
            aria-label={ui.employees.positionSearch}
            className="h-8 pl-7 text-sm"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1">
        <DataTable
          viewKey="directory.positions.v2"
          selectable={false}
          defs={defs}
          rows={rows}
          rowKey={(position) => position.id}
          isLoading={positionsQuery.isLoading}
          isError={positionsQuery.isError}
          onRetry={() => void positionsQuery.refetch()}
          label={ui.employees.positions}
          onOpenRow={(position) => {
            if (canManage) openRename(position);
          }}
          rowMenu={(position) => (canManage ? rowMenu(position) : [])}
          emptyTitle={search ? ui.filters.notFound : ui.employees.noPositions}
        />
      </div>

      <PositionNameDialog
        open={nameDialog.open}
        position={nameDialog.position}
        existingNames={existingNames}
        onOpenChange={(open) => {
          if (!open) setNameDialog({ open: false, position: null });
        }}
        onSubmit={async (name) => {
          if (nameDialog.position) {
            await update.mutateAsync({ id: nameDialog.position.id, patch: { name } });
          } else {
            await create.mutateAsync({ name, kind: 'management', sortOrder: 0 });
          }
        }}
      />
      <ReassignPositionDialog
        position={reassignFor}
        holders={reassignHolders ?? (reassignFor ? holdersOf(reassignFor.id) : 0)}
        targets={targets}
        pending={reassign.isPending}
        onClose={() => {
          setReassignFor(null);
          setReassignHolders(null);
        }}
        onSubmit={submitReassign}
      />
    </div>
  );
}
