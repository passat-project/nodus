import type { Ref } from 'react';
import { Lock, Waypoints } from 'lucide-react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { FileDropOverlay, useFileDrop } from '../../../shared/chat/feed-dropzone.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { ActionBarCompactProvider } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { CardDataColumn } from '../../../shared/ui/entity-card/card-data-column.js';
import { TaskActionBar } from './task-stage-controls.js';
import { TaskChecklist } from './task-checklist.js';
import { TaskCustomFields } from './task-custom-fields.js';
import { TaskDescription } from './task-description.js';
import { TaskFields } from './task-fields.js';
import { TaskFilesBlock, useTaskFileUploader } from './task-files-block.js';
import { TaskResultSection } from './task-result.js';
import { TaskSubtasks } from './task-subtasks.js';
import { TaskTimeFloatingCard } from './time-panel/task-time-floating-card.js';
import { TaskTimePanelProvider } from './time-panel/task-time-panel-context.js';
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
type TaskCardDataPanelProps = {
  task: TaskDetail;
  layout: TaskCardLayoutView;
  onOpenSubtask: (id: string) => void;
  /** Скрыты и подзадачи, и связи — переключателя навигатора нет (#432, Р7). */
  showBranch: boolean;
  branchOpen: boolean;
  onToggleBranch: () => void;
  /** Колбэк удаления вложения — закрывает открытую вкладку этого файла (#495). */
  onFileRemoved?: (fileId: string) => void;
  /** Необязательный ref на контейнер нижнего бара действий для измерения требуемой ширины. */
  actionBarRef?: Ref<HTMLDivElement>;
  /** Компактный режим бара (#1539): вторичные кнопки и таймер — иконками. */
  compact?: boolean;
  /** Необязательный обработчик перехода в чат задачи (зарезервировано для совместимости). */
  onOpenChat?: () => void;
};

/**
 * Левая колонка данных карточки задачи: обёртка с `key={task.id}` гарантирует сброс
 * состояния загрузчика файлов (`useTaskFileUploader`) и парящей карточки учёта времени
 * при переключении задачи в навигаторе ветки без ремаунта слайдера (W16-06).
 */
export function TaskCardDataPanel(props: TaskCardDataPanelProps) {
  return <TaskCardDataPanelBody key={props.task.id} {...props} />;
}

/** Внутреннее тело колонки данных задачи, изолированное по `task.id`. */
function TaskCardDataPanelBody({
  task,
  layout,
  onOpenSubtask,
  showBranch,
  branchOpen,
  onToggleBranch,
  onFileRemoved,
  actionBarRef,
  compact = false,
}: TaskCardDataPanelProps) {
  const isMobile = useIsMobile();
  const filesVisible = layout.blockVisible('files');
  const { uploads, uploadFiles } = useTaskFileUploader(task);
  const fileDrop = useFileDrop(uploadFiles, !filesVisible || !task.access?.canUploadAttachments);
  return (
    <TaskTimePanelProvider>
      {/* Область тела между шапкой названия и нижним баром: здесь парит карточка «Учёт времени» с равными отступами (#1374),
          и вся левая половина карточки выступает drop-зоной для прикрепления файлов к задаче (#495). */}
      <div className="relative flex min-h-0 flex-1 flex-col" {...fileDrop.handlers}>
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
          <TaskExternalAccessNotice task={task} />
          {layout.blockVisible('description') ? <TaskDescription task={task} /> : null}
          {filesVisible ? (
            <TaskFilesBlock
              task={task}
              uploads={uploads}
              onPickFiles={uploadFiles}
              onFileRemoved={onFileRemoved}
            />
          ) : null}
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
        <FileDropOverlay active={fileDrop.active} label={ui.tasks.files.dropTitle} />
        {!isMobile ? <TaskTimeFloatingCard task={task} /> : null}
      </div>

      {/* Замоноличенный нижний бар: на мобильном — одна строка кнопок процесса
          без дублирования safe-area (его даёт нижняя панель); если действий нет,
          пустая полоса скрывается. */}
      <div
        ref={actionBarRef}
        className={cn(
          // min-w-0 + overflow-hidden (#1356): бар не выпускает кнопки процесса
          // за границу панели данных — на минимуме ширины (320) правая колонка
          // («Обсуждение») не перехватывает клики по «Ещё действия».
          'flex min-w-0 shrink-0 items-center overflow-hidden border-t border-border bg-card',
          isMobile ? 'min-h-16 px-3 py-2.5 has-[[data-mobile-action-empty]]:hidden' : 'h-16 px-5',
        )}
      >
        <ActionBarCompactProvider compact={compact}>
          <TaskActionBar
            task={task}
            showTime={layout.blockVisible('time')}
            onOpenSubtask={onOpenSubtask}
          />
        </ActionBarCompactProvider>
      </div>
    </TaskTimePanelProvider>
  );
}

/** Спокойная инфо-плашка о точечном доступе в задаче закрытого проекта (#1794):
 *  показывается только участникам закрытого проекта, когда к задаче привлечены
 *  люди вне состава проекта (самому внешнему достаточно замка в поле «Проект»). */
function TaskExternalAccessNotice({ task }: { task: TaskDetail }) {
  if (task.project?.accessible === false) return null;
  const externalIds = task.externalParticipantIds ?? [];
  if (externalIds.length === 0) return null;
  const peopleById = new Map(
    [
      task.creator,
      ...(task.assignee ? [task.assignee] : []),
      ...task.participants,
      ...task.observers,
    ].map((person) => [person.id, withoutPatronymic(person.displayName)]),
  );
  const names = externalIds
    .map((id) => peopleById.get(id))
    .filter((name): name is string => Boolean(name));
  if (names.length === 0) return null;
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <Lock className="mt-0.5 size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
      <span>
        {ui.tasks.externalBannerPrefix}{' '}
        <strong className="font-medium text-foreground">{names.join(', ')}</strong> —{' '}
        {ui.tasks.externalBannerTail}
      </span>
    </div>
  );
}
