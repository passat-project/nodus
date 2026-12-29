import {
  CalendarClock,
  CalendarPlus,
  Eye,
  Flag,
  FolderKanban,
  GitBranch,
  Hourglass,
  Lock,
  Milestone,
  ChevronDown,
  Shapes,
  Timer,
  User,
  UserPen,
  Users,
} from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import type { TaskDetail } from '@nodus/contracts';
import { taskHierarchyStrings, ui } from '@nodus/contracts';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { TaskLockBadge } from '../../../shared/forms/field-lock-ui.js';
import { formatDateTime } from '../../../shared/lib/format.js';
import { taskAwaitingFieldDefs } from '../../../shared/ui/board/task-awaiting-hover.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { EntityFields, type EntityFieldDef } from '../../../shared/ui/entity-fields.js';
import { useWorkflowDetail } from '../../../shared/workflow/workflow-api.js';
import type { TaskCardLayoutView } from '../lib/task-card-type-layout.js';
import { TaskDeadlineField, TaskPlannedField, TaskPriorityField } from './task-field-editors.js';
import { issuedStageIdsOf, TaskChangeTypeDialog } from './task-change-type-dialog.js';
import { TaskAssigneeField, TaskPeopleField } from './task-people-field.js';
import { TaskParentField } from './task-parent-field.js';
import { TaskProjectField } from './task-project-field.js';
import { TaskStageField } from './task-stage-controls.js';
import { TaskSpentField } from './task-time.js';

const VISIBILITY_KEY = 'nodus-task-fields-v1';

/** Инспектор полей карточки задачи: реестр дескрипторов на общем каркасе
 *  EntityFields (shared/ui/entity-fields.tsx — каркас общий с письмом,
 *  проектом и сотрудником; здесь только доменные defs).
 *  Порядок: в 2-колоночной раскладке «Стадия» оказывается строго под
 *  «Проектом», «Наблюдатели» — под «Соисполнителями» (вердикт владельца).
 *  Личная колонка «Моего плана» здесь НЕ показывается — она меняется
 *  только DnD на доске (модель Битрикса). */
export const TaskFields = memo(function TaskFields({
  task,
  layout,
  onOpenSubtask,
  onReparented,
}: {
  task: TaskDetail;
  /** Состав карточки по типу (#432): подписи ролей, скрытые блоки, обязательные. */
  layout: TaskCardLayoutView;
  /** Переход к подзадаче/родителю заменой в карточке (#391, #1965). */
  onOpenSubtask?: (id: string) => void;
  /** Сброс корня левой панели после смены/открепления родителя (#1965). */
  onReparented?: () => void;
}) {
  const stageReadOnlySet = new Set(task.stageReadOnlyKeys ?? []);
  /** Задача с выключенной правкой конкретного поля, если оно read-only на статусе (#557). */
  const taskForField = (key: string): TaskDetail =>
    stageReadOnlySet.has(key)
      ? {
          ...task,
          access: {
            ...task.access,
            canEdit: false,
            canEditCustomFields: false,
            canDelegate: false,
            canManageParticipants: false,
          },
        }
      : task;
  const lockOf = (key: string) => task.fieldLocks.find((lock) => lock.key === key);
  const lockAddon = (key: string) => {
    if (stageReadOnlySet.has(key)) {
      return (
        <span
          title={ui.tasks.stageReadOnlyBadge}
          aria-label={ui.tasks.stageReadOnlyBadge}
          className="inline-flex text-muted-foreground/70"
        >
          <Lock className="size-3" strokeWidth={1.75} />
        </span>
      );
    }
    const lock = lockOf(key);
    return lock ? <TaskLockBadge lock={lock} /> : undefined;
  };

  const project: EntityFieldDef = {
    key: 'project',
    icon: <FolderKanban className="size-3.5" />,
    label: ui.tasks.project,
    required: layout.isRequired('project'),
    labelAddon: lockAddon('project'),
    render: () => (
      <TaskProjectField
        task={taskForField('project')}
        required={layout.isRequired('project')}
        lock={lockOf('project')}
      />
    ),
  };
  // Тип задачи (ADR-0020): смена типа запрещена сервером (409) для закрытых задач,
  // задач с выданным результатом (`resultIssued`), замороженными полями (`fieldLocks` / `readOnlyFields`)
  // или открытым раундом коллективного нажатия (#557, #1916).
  const [changeTypeOpen, setChangeTypeOpen] = useState(false);
  const typeChangeStaticallyBlocked =
    !task.access.canEdit ||
    task.stage.systemState === 'closed' ||
    task.fieldLocks.length > 0 ||
    stageReadOnlySet.size > 0 ||
    Boolean(task.press && !task.press.completed);
  const currentWorkflow = useWorkflowDetail(
    !typeChangeStaticallyBlocked ? (task.workflowId ?? null) : null,
  );
  const workflowStages = currentWorkflow.data?.document.stages;
  const currentStageDoc = workflowStages?.find((s) => s.id === task.stage.id);
  const currentStageIssued = Boolean(
    currentStageDoc?.resultIssued ||
    (workflowStages && issuedStageIdsOf(workflowStages).has(task.stage.id)),
  );
  const currentStageReadOnly = (currentStageDoc?.readOnlyFields?.length ?? 0) > 0;
  const canChangeType =
    !typeChangeStaticallyBlocked &&
    !currentWorkflow.isLoading &&
    !currentStageIssued &&
    !currentStageReadOnly;
  useEffect(() => {
    if (!canChangeType) setChangeTypeOpen(false);
  }, [canChangeType]);
  const typeChangeDisabledHint = task.access.canEdit
    ? currentStageIssued
      ? ui.automation.resultIssuedHint
      : stageReadOnlySet.size > 0 || currentStageReadOnly
        ? ui.tasks.stageReadOnlyBadge
        : undefined
    : undefined;
  const type: EntityFieldDef = {
    key: 'type',
    icon: <Shapes className="size-3.5" />,
    label: ui.tasks.type,
    render: () =>
      canChangeType ? (
        <>
          <button
            type="button"
            onClick={() => setChangeTypeOpen(true)}
            className="inline-flex min-w-0 items-center gap-1 rounded px-0.5 -mx-0.5 text-left transition-colors hover:bg-accent/50"
            aria-label={`${ui.tasks.changeTypeTitle}: ${task.type.name}`}
          >
            <span className="truncate">{task.type.name}</span>
            <ChevronDown className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
          </button>
          {changeTypeOpen ? (
            <TaskChangeTypeDialog task={task} onClose={() => setChangeTypeOpen(false)} />
          ) : null}
        </>
      ) : (
        <span title={typeChangeDisabledHint}>{task.type.name}</span>
      ),
  };
  const created: EntityFieldDef = {
    key: 'created',
    icon: <CalendarPlus className="size-3.5" />,
    label: ui.tasks.created,
    render: () => (
      <span className="font-mono text-sm tabular-nums">{formatDateTime(task.createdAt)}</span>
    ),
  };
  // Проекты (#52) ещё без бэкенда: в живом режиме поле скрыто, его слот в
  // сетке занимает «Тип» — «Стадия» по-прежнему под третьим рядом.
  const withProject = projectsAvailable() || task.project !== null;

  const defs: EntityFieldDef[] = [
    {
      key: 'priority',
      icon: <Flag className="size-3.5" />,
      label: ui.tasks.fieldPriority,
      required: layout.isRequired('priority'),
      labelAddon: lockAddon('priority'),
      render: () => <TaskPriorityField task={taskForField('priority')} lock={lockOf('priority')} />,
    },
    {
      key: 'deadline',
      icon: <CalendarClock className="size-3.5" />,
      label: ui.tasks.deadline,
      required: layout.isRequired('deadline'),
      labelAddon: lockAddon('deadline'),
      render: () => (
        <TaskDeadlineField
          task={taskForField('deadline')}
          required={layout.isRequired('deadline')}
          lock={lockOf('deadline')}
        />
      ),
    },
    {
      key: 'assignee',
      icon: <User className="size-3.5" />,
      label: layout.roleLabel('assignee'),
      required: layout.isRequired('assignee'),
      labelAddon: lockAddon('assignee'),
      render: () => <TaskAssigneeField task={taskForField('assignee')} lock={lockOf('assignee')} />,
    },
    {
      key: 'creator',
      icon: <UserPen className="size-3.5" />,
      label: layout.roleLabel('creator'),
      render: () => (
        <>
          <PersonAvatar
            name={task.creator.displayName}
            avatarUrl={task.creator.avatarUrl}
            className="size-6 shrink-0"
          />
          <span className="min-w-0 break-words whitespace-normal">{task.creator.displayName}</span>
          <UserDeactivatedBadge user={task.creator} />
        </>
      ),
    },
    withProject ? project : type,
    {
      key: 'participants',
      icon: <Users className="size-3.5" />,
      label: layout.roleLabel('coexecutor'),
      labelAddon: lockAddon('coexecutors'),
      render: () => (
        <TaskPeopleField
          task={taskForField('coexecutors')}
          role="coexecutor"
          lock={lockOf('coexecutors')}
        />
      ),
    },
    {
      key: 'stage',
      icon: <Milestone className="size-3.5" />,
      label: ui.tasks.fieldStage,
      render: () => <TaskStageField task={task} onOpenSubtask={onOpenSubtask} />,
    },
    ...taskAwaitingFieldDefs(task),
    {
      key: 'observers',
      icon: <Eye className="size-3.5" />,
      label: layout.roleLabel('observer'),
      labelAddon: lockAddon('observers'),
      render: () => (
        <TaskPeopleField
          task={taskForField('observers')}
          role="observer"
          lock={lockOf('observers')}
        />
      ),
    },
    // Блок «Время» скрыт типом — нет «Затрачено» и «Плановое время» (#432, Р7).
    ...(layout.blockVisible('time')
      ? [
          {
            key: 'spent',
            icon: <Timer className="size-3.5" />,
            label: ui.tasks.spent,
            render: () => <TaskSpentField task={task} />,
          },
          {
            key: 'planned',
            icon: <Hourglass className="size-3.5" />,
            label: ui.tasks.plannedTime,
            labelAddon: lockAddon('plannedMinutes'),
            render: () => (
              <TaskPlannedField
                task={taskForField('plannedMinutes')}
                lock={lockOf('plannedMinutes')}
              />
            ),
          },
        ]
      : []),
    ...(withProject ? [type, created] : [created]),
    ...(layout.blockVisible('subtasks')
      ? [
          {
            key: 'parent',
            icon: <GitBranch className="size-3.5" />,
            label: taskHierarchyStrings.parentField,
            render: () => (
              <TaskParentField task={task} onOpenTask={onOpenSubtask} onReparented={onReparented} />
            ),
          },
        ]
      : []),
  ];

  return <EntityFields defs={defs} storageKey={VISIBILITY_KEY} />;
});
