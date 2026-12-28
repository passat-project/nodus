import { CalendarClock, ChevronDown, Flag, Milestone, User } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { TaskBulkAction, TaskListItem, TaskStageWithCount } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useTaskStages } from '../../../shared/api/task-stages.js';
import { BulkIsland, bulkActionClass as action } from '../../../shared/views/bulk-island.js';
import { stageTone } from '../../../shared/ui/board/stage-tone.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { useBulkTasks } from '../api/task-edit-api.js';
import { TaskPriorityMenuItems } from './task-priority-menu-items.js';

const BULK_LIMIT = 100;

/**
 * Оценивает доступность целевого статуса в массовом меню «Статус» для выбранных задач (#1970):
 * - если среди выбранных есть хотя бы одна задача с прямым переходом без обязательной формы — пункт активен;
 * - если из выбранных ведут только переходы с обязательной формой — пункт неактивен с пометкой «в карточке»;
 * - если все задачи уже в этом статусе или прямого перехода нет — пункт неактивен с пояснением.
 */
export function evaluateBulkStageOption(
  stage: Pick<TaskStageWithCount, 'id' | 'bulkDirectFromStageIds' | 'bulkFormOnlyFromStageIds'>,
  selectedTasks: readonly TaskListItem[],
): { disabled: boolean; needsForm: boolean; hint?: string } {
  // Обратная совместимость: если сервер/мок не передал карту переходов, оставляем пункт доступным.
  if (stage.bulkDirectFromStageIds === undefined) {
    return { disabled: false, needsForm: false };
  }
  const stageIds = selectedTasks
    .map((task) => task.stage?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (stageIds.length === 0) {
    return { disabled: false, needsForm: false };
  }
  if (stageIds.every((id) => id === stage.id)) {
    return { disabled: true, needsForm: false, hint: ui.tasks.bulkStageAlreadyHereHint };
  }
  const uniqueFromIds = [...new Set(stageIds)].filter((id) => id !== stage.id);
  const hasDirect = uniqueFromIds.some((fromId) => stage.bulkDirectFromStageIds!.includes(fromId));
  if (hasDirect) return { disabled: false, needsForm: false };
  const hasFormOnly = uniqueFromIds.some((fromId) =>
    (stage.bulkFormOnlyFromStageIds ?? []).includes(fromId),
  );
  if (hasFormOnly) {
    return { disabled: true, needsForm: true, hint: ui.tasks.bulkStageNeedsFormHint };
  }
  return { disabled: true, needsForm: false, hint: ui.tasks.bulkStageUnavailableHint };
}

function ActionLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <>
      {icon}
      {children}
      <ChevronDown className="size-3 opacity-60" strokeWidth={1.75} />
    </>
  );
}

/**
 * Островок массовых действий журнала задач (#311): каркас — общий
 * `shared/views/bulk-island` (одна механика во всех модулях), здесь —
 * только действия задачи: стадия (только для задач одного типа),
 * ответственный, срок, приоритет. Каждая задача проверяется сервером
 * отдельно (права, гейты маршрута): отчёт «изменено n из m» + сколько
 * пропущено. Меню островка не модальные (modal={false}): открытие не
 * блокирует прокрутку и не двигает раскладку (#1445).
 */
export function TaskBulkIsland({
  selectedIds,
  selectedTasks,
  onClear,
}: {
  selectedIds: readonly string[];
  /** Снапшоты выбранных строк: массовая «Стадия» — только одного типа (#378). */
  selectedTasks: readonly TaskListItem[];
  onClear: () => void;
}) {
  const bulk = useBulkTasks();
  const typeIds = new Set(selectedTasks.map((t) => t.type.id));
  const singleType = typeIds.size <= 1;
  // Статусы маршрута выбранного типа: у разных типов свои «В работе».
  const { data: stages } = useTaskStages(singleType ? [...typeIds][0] : undefined);
  // Счётчик фазы выхода: островок уезжает с последним числом, а не с нулём.
  const [shownCount, setShownCount] = useState(selectedIds.length);
  if (selectedIds.length > 0 && shownCount !== selectedIds.length) {
    setShownCount(selectedIds.length);
  }
  const visible = selectedIds.length > 0;

  function run(a: TaskBulkAction) {
    // Контракт bulk — до 100 задач за раз: больше не отбрасываем молча.
    if (selectedIds.length > BULK_LIMIT) {
      toast.error(`${ui.tasks.bulkLimit} ${BULK_LIMIT}`);
      return;
    }
    bulk.mutate({ taskIds: [...selectedIds], action: a });
  }

  return (
    <BulkIsland
      visible={visible}
      count={shownCount}
      ariaLabel={ui.tasks.title}
      pending={bulk.isPending}
      onClear={onClear}
    >
      {/* «Статус» — только для задач одного типа: у каждого типа свой маршрут
          и свои статусы (#378). При разных типах кнопки нет: задизейленная, но
          выглядящая рабочей кнопка молча не реагировала (#1445). */}
      {singleType ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger className={action} tabIndex={visible ? 0 : -1}>
            <ActionLabel icon={<Milestone className="size-4" strokeWidth={1.75} />}>
              {ui.tasks.bulkStage}
            </ActionLabel>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="w-auto min-w-56">
            {stages?.map((s) => {
              const option = evaluateBulkStageOption(s, selectedTasks);
              const item = (
                <DropdownMenuItem
                  key={s.id}
                  disabled={option.disabled}
                  onSelect={() => {
                    if (!option.disabled) run({ kind: 'move_to_stage', stageId: s.id });
                  }}
                >
                  <span
                    aria-hidden
                    className={cn('size-2 shrink-0 rounded-full', stageTone[s.color].dot)}
                  />
                  <span className="flex-1 whitespace-nowrap">{s.name}</span>
                  {option.needsForm ? (
                    <span className="ml-2 shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                      {ui.tasks.bulkStageNeedsFormShort}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              );
              return option.disabled && option.hint ? (
                <div key={s.id} title={option.hint}>
                  {item}
                </div>
              ) : (
                item
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <PeoplePicker
        selectedIds={[]}
        onToggle={(assigneeId) => run({ kind: 'set_assignee', assigneeId })}
        ariaLabel={ui.tasks.bulkAssignee}
        width="inline"
      >
        <button type="button" className={action} tabIndex={visible ? 0 : -1}>
          <ActionLabel icon={<User className="size-4" strokeWidth={1.75} />}>
            {ui.tasks.bulkAssignee}
          </ActionLabel>
        </button>
      </PeoplePicker>
      <DateTimePicker
        value={null}
        onChange={(d) => run({ kind: 'set_deadline', deadline: d?.toISOString() ?? null })}
        ariaLabel={ui.tasks.bulkDeadline}
        clearLabel={ui.tasks.removeDeadline}
        alwaysShowClear
      >
        <button type="button" className={action} tabIndex={visible ? 0 : -1}>
          <ActionLabel icon={<CalendarClock className="size-4" strokeWidth={1.75} />}>
            {ui.tasks.bulkDeadline}
          </ActionLabel>
        </button>
      </DateTimePicker>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger className={action} tabIndex={visible ? 0 : -1}>
          <ActionLabel icon={<Flag className="size-4" strokeWidth={1.75} />}>
            {ui.tasks.bulkPriority}
          </ActionLabel>
        </DropdownMenuTrigger>
        {/* Ширина = ширине кнопки (--radix-dropdown-menu-trigger-width по умолчанию),
            без запаса справа: вертикальный попап ровно над кнопкой (#1445). */}
        <DropdownMenuContent align="center" side="top" className="min-w-0">
          <TaskPriorityMenuItems onPick={(priority) => run({ kind: 'set_priority', priority })} />
        </DropdownMenuContent>
      </DropdownMenu>
    </BulkIsland>
  );
}
