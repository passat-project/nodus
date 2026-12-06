import { MessageSquare, Waypoints } from 'lucide-react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { CardDataColumn } from '../../../shared/ui/entity-card/card-data-column.js';
import { TaskActionBar } from './task-stage-controls.js';
import { TaskChecklist } from './task-checklist.js';
import { TaskCustomFields } from './task-custom-fields.js';
import { TaskDescription } from './task-description.js';
import { TaskFields } from './task-fields.js';
import { TaskResultSection } from './task-result.js';
import { TaskSubtasks } from './task-subtasks.js';
import type { TaskCardLayoutView } from '../lib/task-card-type-layout.js';

/**
 * Левая панель данных карточки задачи на общей колонке карточек
 * (`CardDataColumn`: центрирование, узкая зона — одна колонка 28rem).
 * Название живёт в хроме слайдера и в теле не дублируется — тело начинается
 * с описания; слева от него, в фиксированном отступе, — тоггл навигатора
 * подзадач (вердикт владельца 04.11.2026: кнопка живёт в левой панели, не
 * сдвигает описание и не двигается при растягивании). Нижний бар действий
 * замоноличен (не уезжает со скроллом — модель Битрикса).
 */
export function TaskCardDataPanel({
  task,
  layout,
  onOpenSubtask,
  showBranch,
  branchOpen,
  onToggleBranch,
  onOpenChat,
}: {
  task: TaskDetail;
  layout: TaskCardLayoutView;
  onOpenSubtask: (id: string) => void;
  /** Скрыты и подзадачи, и связи — переключателя навигатора нет (#432, Р7). */
  showBranch: boolean;
  branchOpen: boolean;
  onToggleBranch: () => void;
  /** Мобильная кнопка быстрого перехода в чат задачи из Sticky Action Bar (#1283). */
  onOpenChat?: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <>
      <CardDataColumn
        gutter={
          !isMobile && showBranch ? (
            <button
              type="button"
              onClick={onToggleBranch}
              aria-label={ui.tasks.branch}
              title={ui.tasks.branch}
              className={cn(
                'rounded-lg p-1.5 transition-colors hover:bg-accent',
                branchOpen ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <Waypoints className="size-4" strokeWidth={1.75} />
            </button>
          ) : null
        }
      >
        {layout.blockVisible('description') ? <TaskDescription task={task} /> : null}
        <TaskFields task={task} layout={layout} onOpenSubtask={onOpenSubtask} />
        {/* Поля процесса (#431) — сразу после системных полей: тот же
            реестр-грамматика, своя секция с настройкой. */}
        <TaskCustomFields task={task} />
        {/* Чек-лист — сразу после полей, ДО подзадач (вердикт владельца
            15.09.2026: «чек-листам — важное место»). */}
        {layout.blockVisible('checklist') ? <TaskChecklist task={task} /> : null}
        {layout.blockVisible('subtasks') ? (
          <TaskSubtasks task={task} onOpen={onOpenSubtask} />
        ) : null}
        {layout.blockVisible('result') ? <TaskResultSection task={task} /> : null}
      </CardDataColumn>

      {/* Замоноличенный нижний бар: главные кнопки движения/завершения всегда
          под рукой, не уезжают со скроллом (модель Битрикса). Высота h-16 =
          высоте композера чата: их верхние линии образуют ОДНУ горизонталь
          через границу зон (вердикт владельца). */}
      <div
        className={cn(
          'flex shrink-0 items-center border-t border-border bg-card',
          isMobile
            ? 'min-h-16 flex-wrap gap-2 px-3 py-2.5 pb-[max(env(safe-area-inset-bottom,0px),10px)]'
            : 'h-16 px-5',
        )}
      >
        <TaskActionBar
          task={task}
          showTime={layout.blockVisible('time')}
          onOpenSubtask={onOpenSubtask}
        />
        {isMobile && onOpenChat ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenChat}
            className="h-10 w-full gap-2"
          >
            <MessageSquare className="size-4" strokeWidth={1.75} />
            {ui.mobile.card.openTaskChat}
          </Button>
        ) : null}
      </div>
    </>
  );
}
