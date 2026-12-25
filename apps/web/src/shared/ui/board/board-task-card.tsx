import { memo, useMemo, type ReactNode } from 'react';
import type { TaskListItem } from '@nodus/contracts';
import { isCustomFieldValueFilled } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../../auth-store.js';
import { isDashOnly } from '../../custom-fields/formula/formula-preview.js';
import { useCommentsCount } from '../../tasks/comments-live.js';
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
import { BoardCardChecklistBar, BoardCardCounters, BoardCardTopRow } from './board-card-top.js';
import { SubtaskParentTrigger, useBoardParentHighlight } from './board-parent-highlight.js';
import { stageTone } from './stage-tone.js';

/**
 * Карточка задачи канбан-доски (общая оболочка для раздела «Задачи» и проектной доски):
 * - в шапке: слева тихий номер `№1042` (`11px`) и значок источника, справа крупный флажок приоритета
 *   и компактный чип крайнего срока;
 * - над шапкой у подзадач: интерактивная плашка `↳ ПОДЗАДАЧА · №`, которая по наведению мягко приглушает
 *   чужие карточки и подсвечивает родителя движущейся градиентной тенью (`card-parent-shadow-wave`),
 *   а по клику открывает карточку родителя в слайдере;
 * - внизу: прогресс чек-листа, счётчики файлов/чата/времени и единая строка ролей
 *   (`Постановщик › Ответственный`, соисполнители на тихой подложке и наблюдатели в рамке с глазиком).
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
  const viewerId = useAuthStore((s) => s.user?.id);
  const highlightCtx = useBoardParentHighlight();

  const activeHighlight = !overlay ? (highlightCtx?.active ?? null) : null;
  const isTargetParent = activeHighlight !== null && activeHighlight.parentId === task.id;
  const isSourceChild = activeHighlight !== null && activeHighlight.childId === task.id;
  const isDimmed = activeHighlight !== null && !isTargetParent && !isSourceChild;

  const resolvedParentNumber = parentNumber ?? task.parentNumber ?? undefined;
  const priority = task.priority === 'high' || task.priority === 'urgent' ? task.priority : null;
  const showSource =
    isVisible('source') && (task.source === 'letter' || task.source === 'chat_message');
  const showDeadline = isVisible('deadline') && task.deadline !== null;
  const showPriority = isVisible('priority') && priority !== null;
  const showTopRow = isVisible('number') || showSource || showDeadline || showPriority;

  const commentsCount = useCommentsCount(task);
  const attachmentsCount = task.attachmentsCount ?? 0;
  const coexecutors = task.participants ?? [];
  const observers = task.observers ?? [];

  const showCreator = isVisible('creator') && Boolean(task.creator);
  const showAssignee = isVisible('assignee') && Boolean(task.assignee);
  const showCoexecutors = isVisible('coexecutors') && coexecutors.length > 0;
  const showObservers = isVisible('observers') && observers.length > 0;
  const hasPeople = showCreator || showAssignee || showCoexecutors || showObservers;

  const showChecklist = isVisible('checklist') && task.checklistTotal > 0;
  const showAttachments = isVisible('attachments') && attachmentsCount > 0;
  const showComments = isVisible('comments') && commentsCount > 0;
  const showSpent = isVisible('spent') && task.spentMinutes > 0;
  const hasCounters = showAttachments || showComments || showSpent;

  const countersAbovePeople = showChecklist || (showCoexecutors && showObservers && hasCounters);
  const showMetaRow = hasPeople || (!countersAbovePeople && hasCounters);

  const attributes = (fields ?? []).filter(
    (field) => field.attribute !== undefined && isVisible(field.id),
  );
  const refs = useMemo(() => attributeRefs(task), [task]);
  const primary = !overlay && onRunPrimaryAction ? (task.primaryAction ?? null) : null;

  const countersNode = hasCounters ? (
    <BoardCardCounters
      attachmentsCount={attachmentsCount}
      commentsCount={commentsCount}
      spentMinutes={task.spentMinutes}
      showAttachments={showAttachments}
      showComments={showComments}
      showSpent={showSpent}
    />
  ) : null;

  return (
    <div
      data-board-card=""
      data-board-card-id={!overlay ? task.id : undefined}
      data-parent-highlighted={isTargetParent ? 'true' : undefined}
      className={cn(
        'relative isolate w-full transition-opacity duration-300 ease-out',
        isDimmed && 'opacity-40',
        isTargetParent && 'z-10',
      )}
    >
      {isTargetParent ? <span aria-hidden className="card-parent-shadow-wave" /> : null}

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
          'node-card group/bcard relative z-10 flex w-full cursor-pointer flex-col gap-1.5 overflow-hidden !border-0 p-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring',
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

        {showStageBadge ? (
          <span
            data-card-stage-badge=""
            className={cn(
              'inline-flex min-h-[22px] w-fit max-w-full items-center gap-1.5 rounded border px-1.5 py-[2px] text-[11px] font-medium',
              stageTone[task.stage.color].chip,
            )}
          >
            <span
              aria-hidden
              className={cn('size-1.5 shrink-0 rounded-full', stageTone[task.stage.color].dot)}
            />
            <span className="truncate leading-[16px]">{task.stage.name}</span>
          </span>
        ) : null}

        {isVisible('project') && task.project ? (
          <span className="flex min-w-0 items-center gap-1 text-label-sm text-info/80">
            <span
              aria-hidden
              className={cn(
                'size-[0.3rem] shrink-0 rounded-full',
                identityTone[task.project.color].dot,
              )}
            />
            <span className="truncate leading-[18px]">{task.project.name}</span>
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

        {countersAbovePeople ? (
          <span className="flex min-w-0 items-center gap-2 font-mono text-label-xs text-muted-foreground tabular-nums">
            {showChecklist ? (
              <BoardCardChecklistBar done={task.checklistDone} total={task.checklistTotal} />
            ) : null}
            {countersNode}
          </span>
        ) : null}

        {showMetaRow ? (
          <span
            data-card-meta=""
            className="flex min-w-0 flex-wrap items-center justify-between gap-x-1.5 gap-y-1 pt-0.5 text-label-sm text-muted-foreground"
          >
            <BoardCardPeopleCluster
              creator={task.creator}
              assignee={task.assignee}
              coexecutors={coexecutors}
              observers={observers}
              showCreator={showCreator}
              showAssignee={showAssignee}
              showCoexecutors={showCoexecutors}
              showObservers={showObservers}
              viewerId={viewerId}
            />
            {!countersAbovePeople ? countersNode : null}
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
