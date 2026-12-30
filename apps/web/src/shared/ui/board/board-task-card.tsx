/* eslint-disable nodus-internal/max-lines-warn -- единая карточка канбан-доски В1: шапка, статус+непрочитанные, активность+таймер, люди и кнопка (#2028) */
import { memo, useMemo, type ReactNode } from 'react';
import { Paperclip } from 'lucide-react';
import type { TaskListItem } from '@nodus/contracts';
import { isCustomFieldValueFilled } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../auth-store.js';
import { isDashOnly } from '../../custom-fields/formula/formula-preview.js';
import { formatMinutes } from '../../lib/format.js';
import { TaskQuickTimerChip } from '../../tasks/task-quick-timer-chip.js';
import { canUserLogTime, useTaskActiveTimer } from '../../tasks/task-timer-live.js';
import { TaskUnreadBadge } from '../../tasks/task-unread-badge.js';
import { isTimerStartBlockedState } from '../../tasks/timer-start-bridge.js';
import {
  attributeFormula,
  attributeRefs,
  attributeRenderCell,
  attributeValue,
} from '../../views/attribute-fields.js';
import type { FieldDef } from '../../views/use-view-fields.js';
import { identityTone } from '../identity-tone.js';
import { TaskTypeIcon } from '../task-type-icon.js';
import { BoardCardAction } from './board-card-action.js';
import { BoardCardPeopleCluster } from './board-card-people.js';
import { BoardCardChecklistBar, BoardCardTopRow } from './board-card-top.js';
import { SubtaskParentTrigger, useBoardCardHighlightRole } from './board-parent-highlight.js';
import { stageTone } from './stage-tone.js';

/**
 * Карточка задачи канбан-доски (общая оболочка для раздела «Задачи» и проектной доски, #2028):
 * - шапка: номер `№1042` + источник слева, приоритет + компактный срок справа;
 * - статус + счётчик непрочитанных сообщений `💬 [+N]` справа (длинный статус обрезается;
 *   если статус скрыт в режиме одного типа — счётчик переезжает в строку проекта справа);
 * - строка активности (только если есть чек-лист или вложения): `☑ N/M` (полоска прогресса
 *   видна с ширины контента `225px`, т.е. колонка `≥ 280px`) + вложения слева, живой таймер
 *   или затраченное время справа (0 наложений);
 * - нижняя строка ролей: аватарки единого калибра `20px`, «Вы»-соисполнитель на верхнем слое;
 *   на малонагруженных карточках без чек-листа и вложений таймер живёт прямо здесь справа
 *   (наблюдатели сдвигаются компактно к исполнителям), чтобы не плодить пустую строку;
 *   при переполнении на узкой колонке `flex-wrap` мягко переносит таймер вниз без наложений.
 */
function BoardTaskCardInner({
  task,
  parentNumber,
  isVisible,
  fields,
  overlay = false,
  placeholder = false,
  showStageBadge = false,
  onOpen,
  onHover,
  onRunPrimaryAction,
  renderMoreActions,
  primaryActionPending = false,
}: {
  task: TaskListItem;
  parentNumber?: number;
  isVisible: (fieldId: string) => boolean;
  /** Реестр полей вида — источник атрибутных блоков (необязателен). */
  fields?: readonly FieldDef[];
  overlay?: boolean;
  placeholder?: boolean;
  /** Компактный бейдж реального статуса процесса (режим «Все типы», #438). */
  showStageBadge?: boolean;
  /** Клик по карточке: фича решает, куда открыть (слайдер) и прокидывает rect. */
  onOpen: (task: TaskListItem, rect: DOMRect) => void;
  /** Ховер: префетч детали/обсуждения (опционально). */
  onHover?: (task: TaskListItem) => void;
  /** Нажатие встроенной главной кнопки-действия на карточке (#438). */
  onRunPrimaryAction?: (task: TaskListItem) => void;
  /** Правая половинка split-кнопки (`▾` с меню остальных действий, #438). */
  renderMoreActions?: (task: TaskListItem) => ReactNode;
  /** Главная кнопка прямо сейчас выполняется (защита от двойного клика). */
  primaryActionPending?: boolean;
}) {
  const viewer = useAuthStore((s) => s.user);
  const viewerId = viewer?.id;
  const highlightRole = useBoardCardHighlightRole(overlay ? null : task.id);
  const { data: activeTimer } = useTaskActiveTimer(overlay ? '' : task.id);
  const timerState = activeTimer?.state ?? null;

  const isTargetParent = highlightRole === 'parent';
  const isSourceChild = highlightRole === 'child';

  const resolvedParentNumber = parentNumber ?? task.parentNumber ?? undefined;
  const priority = task.priority === 'high' || task.priority === 'urgent' ? task.priority : null;
  const showSource =
    isVisible('source') && (task.source === 'letter' || task.source === 'chat_message');
  const showDeadline = isVisible('deadline') && task.deadline !== null;
  const showPriority = isVisible('priority') && priority !== null;
  const showTopRow = isVisible('number') || showSource || showDeadline || showPriority;

  const unreadBuckets = task.unreadCommentsBuckets;
  const unreadCount = unreadBuckets
    ? unreadBuckets.urgent + unreadBuckets.important + unreadBuckets.normal
    : (task.unreadCommentsCount ?? 0);
  const hasUrgentUnread = !overlay && (unreadBuckets?.urgent ?? 0) > 0;
  const showUnread = isVisible('comments') && unreadCount > 0;
  const showProject = isVisible('project') && Boolean(task.project);
  const unreadInStageRow = showUnread && (showStageBadge || !showProject);
  const unreadInProjectRow = showUnread && !showStageBadge && showProject;

  const attachmentsCount = task.attachmentsCount ?? 0;
  const coexecutors = task.participants ?? [];
  const observers = task.observers ?? [];

  const showCreator = isVisible('creator') && Boolean(task.creator);
  const showAssignee = isVisible('assignee') && (Boolean(task.assignee) || Boolean(task.awaiting));
  const showCoexecutors = isVisible('coexecutors') && coexecutors.length > 0;
  const showObservers = isVisible('observers') && observers.length > 0;
  const hasPeople = showCreator || showAssignee || showCoexecutors || showObservers;

  const showChecklist = isVisible('checklist') && task.checklistTotal > 0;
  const showAttachments = isVisible('attachments') && attachmentsCount > 0;
  const showSpent = isVisible('spent') && task.spentMinutes > 0;
  const showCardTimer =
    !overlay &&
    (timerState !== null ||
      (canUserLogTime(task, viewer) && !isTimerStartBlockedState(task.stage?.systemState)));
  const showStaticSpent = !showCardTimer && showSpent;
  const hasActivityMetrics = showChecklist || showAttachments;
  const hasTimeSlot = showCardTimer || showStaticSpent;
  /** Строка активности нужна только когда есть чек-лист или вложения — иначе таймер едет в строку людей без пустой строчки. */
  const showActivityRow = hasActivityMetrics;
  const showTimeInPeopleRow = !hasActivityMetrics && hasTimeSlot;
  const showPeopleRow = hasPeople || showTimeInPeopleRow;

  const renderTimeSlot = (extraClassName?: string) =>
    showCardTimer ? (
      <span data-card-timer-slot="" className={cn('flex shrink-0 items-center', extraClassName)}>
        <TaskQuickTimerChip task={task} variant="card" />
      </span>
    ) : showStaticSpent ? (
      <span
        className={cn(
          'optical-center shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums',
          extraClassName,
        )}
      >
        {formatMinutes(task.spentMinutes)}
      </span>
    ) : null;

  const attributes = (fields ?? []).filter(
    (field) => field.attribute !== undefined && isVisible(field.id),
  );
  const refs = useMemo(() => attributeRefs(task), [task]);
  const primary = !overlay && onRunPrimaryAction ? (task.primaryAction ?? null) : null;

  return (
    <div
      data-board-card=""
      data-board-card-id={!overlay ? task.id : undefined}
      data-parent-highlighted={isTargetParent ? 'true' : undefined}
      data-subtask-source={isSourceChild ? 'true' : undefined}
      data-urgent-unread={hasUrgentUnread ? 'true' : undefined}
      data-timer-active={timerState ?? undefined}
      className={cn(
        'relative isolate w-full transition-opacity duration-300 ease-out',
        isTargetParent
          ? 'z-20'
          : isSourceChild
            ? 'z-[15]'
            : (hasUrgentUnread || timerState !== null) && 'z-10',
      )}
    >
      {isTargetParent ? <span aria-hidden className="card-parent-shadow-wave" /> : null}
      {!isTargetParent && hasUrgentUnread ? (
        <span aria-hidden data-urgent-aura="" className="card-urgent-aura" />
      ) : null}
      {!isTargetParent && !hasUrgentUnread && timerState ? (
        <span aria-hidden data-timer-state={timerState} className="card-timer-aura" />
      ) : null}

      <div
        role="button"
        tabIndex={0}
        onPointerEnter={() => onHover?.(task)}
        onClick={(e) => onOpen(task, e.currentTarget.getBoundingClientRect())}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(task, e.currentTarget.getBoundingClientRect());
          }
        }}
        className={cn(
          'node-card @container/bcard group/bcard relative z-10 flex w-full cursor-pointer flex-col gap-1.5 overflow-hidden !border-0 p-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring',
          isVisible('type') &&
            '!bg-[linear-gradient(to_bottom,transparent_0,transparent_3px,var(--surface-raised)_3px)]',
          overlay && 'cursor-grabbing shadow-[0_0_12px_var(--glow)]',
          placeholder && 'opacity-60',
        )}
      >
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-0 z-[5] rounded-[inherit] border border-[var(--card-border)] transition-colors group-hover/bcard:border-[var(--card-border-hover)]',
            timerState === 'running' && '!border-success/75 group-hover/bcard:!border-success',
            timerState === 'paused' && '!border-warning/75 group-hover/bcard:!border-warning',
            hasUrgentUnread && '!border-primary/50 group-hover/bcard:!border-primary/75',
            overlay && '!border-input',
            placeholder && '!border-dashed !border-border group-hover/bcard:!border-input',
          )}
        />
        {isVisible('type') ? (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-x-0 top-0 z-[6] h-[4px]',
              stageTone[task.type.color].dot,
            )}
          />
        ) : null}

        {isVisible('parent') && resolvedParentNumber !== undefined ? (
          <SubtaskParentTrigger
            taskId={task.id}
            parentId={task.parentId}
            parentNumber={resolvedParentNumber}
            parentTitle={task.parentTitle}
            parentStageName={task.parentStageName}
            isSourceChild={isSourceChild}
            overlay={overlay}
          />
        ) : null}

        {showTopRow ? (
          <BoardCardTopRow
            task={task}
            showNumber={isVisible('number')}
            showSource={showSource}
            showDeadline={showDeadline}
            priority={showPriority ? priority : null}
          />
        ) : null}

        <span
          data-card-title=""
          className="flex min-w-0 items-start gap-1.5 text-body-xs font-medium"
        >
          {isVisible('type') ? <TaskTypeIcon type={task.type} className="h-[20px]" /> : null}
          <span className="line-clamp-2 min-w-0 flex-1">{task.title}</span>
        </span>

        {showStageBadge || unreadInStageRow ? (
          <span className="flex min-w-0 items-center justify-between gap-1.5">
            {showStageBadge ? (
              <span
                data-card-stage-badge=""
                title={task.stage.name}
                className={cn(
                  'inline-flex min-h-[22px] max-w-full min-w-0 items-center gap-1.5 rounded border px-1.5 py-[2px] text-[11px] font-medium',
                  stageTone[task.stage.color].chip,
                )}
              >
                <span
                  aria-hidden
                  className={cn('size-1.5 shrink-0 rounded-full', stageTone[task.stage.color].dot)}
                />
                <span className="min-w-0 truncate leading-[16px]">{task.stage.name}</span>
              </span>
            ) : (
              <span />
            )}
            {unreadInStageRow ? <TaskUnreadBadge task={task} variant="card" /> : null}
          </span>
        ) : null}

        {showProject && task.project ? (
          <span className="flex min-w-0 items-center justify-between gap-1.5 text-label-sm text-info/80">
            <span className="flex min-w-0 flex-1 items-center gap-1">
              <span
                aria-hidden
                className={cn(
                  'size-[0.3rem] shrink-0 rounded-full',
                  identityTone[task.project.color].dot,
                )}
              />
              <span className="min-w-0 truncate leading-[18px]">{task.project.name}</span>
            </span>
            {unreadInProjectRow ? <TaskUnreadBadge task={task} variant="card" /> : null}
          </span>
        ) : null}

        {attributes.map((field) => {
          const definition = field.attribute;
          if (!definition) return null;
          const rawValue = attributeValue(task, definition);
          const value = isDashOnly(rawValue) ? undefined : rawValue;
          const formula = attributeFormula(task, definition);
          if (!isCustomFieldValueFilled(value) && !formula?.error) return null;
          return (
            <span
              key={field.id}
              data-card-field={field.id}
              className="flex min-w-0 items-baseline gap-1 text-label-sm"
            >
              <span className="shrink-0 text-muted-foreground">{field.label}</span>
              <span className="line-clamp-1 min-w-0 text-foreground/90">
                {attributeRenderCell(definition, value, refs, { interactive: false, formula })}
              </span>
            </span>
          );
        })}

        {showActivityRow ? (
          <span
            data-card-activity-row=""
            className="mt-0.5 flex min-h-[20px] min-w-0 items-center justify-between gap-1.5 font-mono text-[11px] text-muted-foreground tabular-nums"
          >
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {showChecklist ? (
                <BoardCardChecklistBar
                  done={task.checklistDone}
                  total={task.checklistTotal}
                  hideBarOnNarrow
                />
              ) : null}
              {showAttachments ? (
                <span
                  data-card-attachments-count=""
                  className="inline-flex shrink-0 items-center gap-0.5"
                >
                  <Paperclip className="size-3 shrink-0" />
                  <span className="optical-center">{attachmentsCount}</span>
                </span>
              ) : null}
            </span>
            {renderTimeSlot()}
          </span>
        ) : null}

        {showPeopleRow ? (
          <span
            data-card-meta=""
            className="flex min-h-[24px] min-w-0 flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-label-sm text-muted-foreground"
          >
            {hasPeople ? (
              <BoardCardPeopleCluster
                creator={task.creator}
                assignee={task.assignee}
                coexecutors={coexecutors}
                observers={observers}
                awaiting={task.awaiting ?? null}
                showCreator={showCreator}
                showAssignee={showAssignee}
                showCoexecutors={showCoexecutors}
                showObservers={showObservers}
                viewerId={viewerId}
                splitObservers={!showTimeInPeopleRow}
              />
            ) : null}
            {showTimeInPeopleRow ? renderTimeSlot('ml-auto') : null}
          </span>
        ) : null}

        {primary ? (
          <BoardCardAction
            taskId={task.id}
            primary={primary}
            pending={primaryActionPending}
            onRun={() => onRunPrimaryAction?.(task)}
            moreAction={primary.hasMore ? renderMoreActions?.(task) : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Мемоизация карточки канбана (A6-4, #632): перерисовка только при смене собственных данных. */
export const BoardTaskCard = memo(
  BoardTaskCardInner,
  (prev, next) =>
    prev.task === next.task &&
    prev.parentNumber === next.parentNumber &&
    prev.isVisible === next.isVisible &&
    prev.fields === next.fields &&
    prev.overlay === next.overlay &&
    prev.placeholder === next.placeholder &&
    prev.showStageBadge === next.showStageBadge &&
    prev.primaryActionPending === next.primaryActionPending,
);
