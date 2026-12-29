import { Lock } from 'lucide-react';
import { useMemo } from 'react';
import type { CustomFieldDefinition, TaskListItem, TaskPriority } from '@nodus/contracts';
import { listSystemFieldLabel, ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { formatDateTime } from '../lib/format.js';
import { TaskSpentTimerCell } from '../tasks/task-quick-timer-chip.js';
import { TaskUnreadBadge } from '../tasks/task-unread-badge.js';
import { TaskAwaitingTableCell } from '../ui/board/task-awaiting-hover.js';
import { DeadlineChip } from '../ui/deadline-chip.js';
import { identityTone } from '../ui/identity-tone.js';
import { monoCell, PersonCell } from '../ui/person-cell.js';
import { TaskStatusBadge } from '../ui/task-status-badge.js';
import { TaskTypeIcon } from '../ui/task-type-icon.js';
import { attributeColumnFields } from './attribute-fields.js';
import type { DataTableField } from './data-table.js';
import { CommentsCount } from '../tasks/comments-count.js';

export const priorityTone: Record<TaskPriority, 'muted' | 'warning' | 'danger'> = {
  low: 'muted',
  normal: 'muted',
  high: 'warning',
  urgent: 'danger',
};

/**
 * ЕДИНЫЙ реестр колонок плоского списка задач (стандарт владельца, раунд 3:
 * где бы ни показывались задачи — полный набор полей + настройка видимости,
 * модули не отличаются). Потребители: задачи проекта (карточка проекта),
 * задачи сотрудника (карточка сотрудника) — каждый со СВОИМ viewKey (своя
 * память колонок), но реестр один. Дерево-граф журнала задач — отдельный
 * реестр с контекстом ветки (features/tasks/lib/task-fields.tsx).
 *
 * `projectVisible` — колонка «Проект» по умолчанию: внутри карточки
 * проекта контекст очевиден (false), в остальных местах показываем (true).
 *
 * `definitions` — реестр атрибутов модуля «Задачи» (#632): атрибутные
 * колонки идут после системных, скрыты по умолчанию, сортировки не имеют
 * (клиентская сортировка по вычисленным значениям — отдельная ступень).
 */
export function makeTaskTableFields({
  projectVisible = true,
  typeId,
  definitions,
}: {
  projectVisible?: boolean;
  /** Выбранный тип задач: сужает атрибутные колонки до привязанных к этому типу (#1925). */
  typeId?: string;
  definitions?: readonly CustomFieldDefinition[];
} = {}): DataTableField<TaskListItem>[] {
  return [
    {
      id: 'number',
      label: ui.tasks.fieldNumber,
      defaultVisible: true,
      defaultWidth: 56,
      minWidth: 48,
      maxWidth: 96,
      render: (task) => <span className={monoCell}>{task.number}</span>,
      sortValue: (task) => task.number,
    },
    {
      id: 'title',
      label: ui.tasks.fieldTitle,
      defaultVisible: true,
      defaultWidth: 340,
      minWidth: 160,
      maxWidth: 640,
      flex: true,
      locked: true,
      render: (task) => (
        <>
          <TaskTypeIcon type={task.type} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{task.title}</span>
          <TaskUnreadBadge task={task} variant="row" />
        </>
      ),
      sortValue: (task) => task.title,
    },
    {
      id: 'spent',
      label: ui.tasks.colSpent,
      defaultVisible: true,
      defaultWidth: 100,
      minWidth: 84,
      render: (task) => <TaskSpentTimerCell task={task} className={monoCell} />,
      sortValue: (task) => task.spentMinutes,
    },
    {
      id: 'stage',
      label: ui.tasks.fieldStage,
      defaultVisible: true,
      defaultWidth: 128,
      minWidth: 116,
      render: (task) => <TaskStatusBadge stage={task.stage} />,
      // order стадии — сортировка по ходу workflow, а не по алфавиту.
      sortValue: (task) => task.stage.order,
    },
    {
      id: 'deadline',
      label: ui.tasks.deadline,
      defaultVisible: true,
      defaultWidth: 172,
      minWidth: 140,
      render: (task) => <DeadlineChip deadline={task.deadline} state={task.stage.systemState} />,
      sortValue: (task) => task.deadline,
    },
    {
      id: 'type',
      label: ui.tasks.fieldType,
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 100,
      render: (task) => (
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <TaskTypeIcon type={task.type} />
          <span className="truncate">{task.type.name}</span>
        </span>
      ),
      sortValue: (task) => task.type.name,
    },
    {
      id: 'assignee',
      label: ui.tasks.assignee,
      defaultVisible: true,
      defaultWidth: 160,
      minWidth: 110,
      render: (task) => <PersonCell user={task.assignee} />,
      sortValue: (task) => task.assignee?.displayName ?? null,
    },
    {
      id: 'awaiting',
      label: ui.tasks.awaitingLabel,
      defaultVisible: false,
      defaultWidth: 180,
      minWidth: 130,
      render: (task) => (
        <TaskAwaitingTableCell
          awaiting={task.awaiting}
          assignee={task.assignee}
          creator={task.creator}
        />
      ),
    },
    {
      id: 'creator',
      label: ui.tasks.creator,
      defaultVisible: false,
      defaultWidth: 160,
      minWidth: 110,
      render: (task) => <PersonCell user={task.creator} />,
      sortValue: (task) => task.creator?.displayName ?? null,
    },
    {
      id: 'project',
      label: ui.tasks.project,
      defaultVisible: projectVisible,
      defaultWidth: 180,
      minWidth: 120,
      render: (task) =>
        task.project ? (
          <span
            title={
              task.project.accessible === false ? ui.tasks.closedProjectNoAccess : task.project.name
            }
            className="flex min-w-0 items-center gap-1.5"
          >
            <span
              aria-hidden
              className={`size-1.5 shrink-0 rounded-full ${identityTone[task.project.color].dot}`}
            />
            {task.project.visibility === 'secret' ? (
              <Lock
                className="size-[0.6rem] shrink-0 text-muted-foreground"
                strokeWidth={1.75}
                aria-hidden
              />
            ) : null}
            <span
              className={
                task.project.accessible === false
                  ? 'truncate text-body-xs text-muted-foreground'
                  : 'truncate text-body-xs text-info/80'
              }
            >
              {task.project.name}
            </span>
          </span>
        ) : (
          <span className={monoCell}>—</span>
        ),
      sortValue: (task) => task.project?.name ?? null,
    },
    {
      id: 'priority',
      label: ui.tasks.fieldPriority,
      defaultVisible: false,
      defaultWidth: 108,
      minWidth: 92,
      render: (task) => (
        <NodeChip tone={priorityTone[task.priority]}>{ui.tasks.priority[task.priority]}</NodeChip>
      ),
      // Числом — порядок важности, а не алфавит кода.
      sortValue: (task) => ({ low: 0, normal: 1, high: 2, urgent: 3 })[task.priority],
    },
    {
      id: 'comments',
      label: ui.tasks.colComments,
      defaultVisible: false,
      defaultWidth: 60,
      minWidth: 48,
      render: (task) => <CommentsCount task={task} className={monoCell} />,
      sortValue: (task) => task.commentsCount,
    },
    {
      id: 'updated',
      label: ui.tasks.fieldUpdated,
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 112,
      render: (task) => <span className={monoCell}>{formatDateTime(task.updatedAt)}</span>,
      sortValue: (task) => task.updatedAt,
    },
    // «Кто решил / когда решили» (#435): последнее решение человека по журналу
    // переходов (DTO ext-списков; обычные списки — null). Скрыты по умолчанию.
    {
      id: 'decidedBy',
      label: listSystemFieldLabel('task', 'decidedBy'),
      defaultVisible: false,
      defaultWidth: 160,
      minWidth: 110,
      render: (task) => (task.decidedBy ? <PersonCell user={task.decidedBy} /> : null),
      sortValue: (task) => task.decidedBy?.displayName ?? null,
    },
    {
      id: 'decidedAt',
      label: listSystemFieldLabel('task', 'decidedAt'),
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 112,
      render: (task) =>
        task.decidedAt ? <span className={monoCell}>{formatDateTime(task.decidedAt)}</span> : null,
      sortValue: (task) => task.decidedAt ?? null,
    },
    // Атрибутные колонки (#632) — после системных, скрыты по умолчанию:
    // общая фабрика видов (значение по грамматике типа, fx/«!»). sortValue нет
    // (клиентская сортировка по вычисленным значениям не делается), но в
    // ext-режиме (#435) колонки сортируются СЕРВЕРОМ — кликабельность даёт
    // карта полей списка (listFieldOfColumn), не sortValue.
    ...attributeColumnFields<TaskListItem>({ definitions, module: 'task', targetId: typeId }),
  ];
}

/** Реестр колонок плоского списка задач с атрибутами портала (#632, #1925):
 *  определения грузятся один раз на операцию (кэш query), колонки —
 *  мемо-производная. При переданном `typeId` в реестр попадают только
 *  атрибуты выбранного типа задач. */
export function useTaskTableFields({
  projectVisible = true,
  typeId,
}: { projectVisible?: boolean; typeId?: string } = {}): DataTableField<TaskListItem>[] {
  const { data } = useCustomFieldDefinitions('task');
  return useMemo(
    () => makeTaskTableFields({ projectVisible, typeId, definitions: data }),
    [projectVisible, typeId, data],
  );
}
