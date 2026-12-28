import { useCallback, useRef, type Ref } from 'react';
import { Lock, Waypoints } from 'lucide-react';
import type { TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { FileDropOverlay, useFileDrop } from '../../../shared/chat/feed-dropzone.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { ActionBarCompactProvider } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { CardDataColumn } from '../../../shared/ui/entity-card/card-data-column.js';
import type { TaskCardLayoutView } from '../lib/task-card-type-layout.js';
import { TaskResultFloatingCard } from './result-panel/task-result-floating-card.js';
import {
  TaskResultPanelProvider,
  useTaskResultPanel,
} from './result-panel/task-result-panel-context.js';
import { TaskActionBar } from './task-stage-controls.js';
import { TaskChecklist } from './task-checklist.js';
import { TaskCustomFields } from './task-custom-fields.js';
import { TaskDescription } from './task-description.js';
import { TaskFields } from './task-fields.js';
import { TaskFilesBlock, useTaskFileUploader } from './task-files-block.js';
import { TaskRelations } from './task-relations.js';
import { TaskResultSection } from './task-result.js';
import { TaskSubtasks } from './task-subtasks.js';
import { TaskTimeFloatingCard } from './time-panel/task-time-floating-card.js';
import { TaskTimePanelProvider, useTaskTimePanel } from './time-panel/task-time-panel-context.js';

/**
 * Левая панель данных карточки задачи на общей колонке карточек
 * (`CardDataColumn`: центрирование, узкая зона — одна колонка 28rem).
 *
 * Структура системных блоков (#1848):
 * 1. Постановка: баннер доступа (если есть) → Описание → Файлы задачи.
 * 2. Базовые поля (`TaskFields`: постановщик, ответственный, срок, статус, учёт времени, дата создания).
 * 3. Итог (`TaskResultSection`) — сразу под базовым блоком ключевых полей, на виду без прокрутки вниз.
 * 4. Детализация работы: Атрибуты типа (`TaskCustomFields`) → Чек-лист → Подзадачи.
 */
type TaskCardDataPanelProps = {
  task: TaskDetail;
  layout: TaskCardLayoutView;
  onOpenSubtask: (id: string) => void;
  /** Переход в связанную задачу заменой в карточке (с открытием вкладки «Связи» и «Назад», #1965). */
  onOpenRelated?: (id: string) => void;
  /** Обновление корня левой панели после смены/открепления родителя (#1965). */
  onReparented?: () => void;
  /** Скрыты и подзадачи, и связи — переключателя навигатора нет (#432, Р7). */
  showBranch: boolean;
  branchOpen: boolean;
  /** Фактически ли отрисована панель ветки (false при нехватке ширины, #1968). */
  branchRendered?: boolean;
  onToggleBranch: () => void;
  /** Колбэк удаления вложения — закрывает открытую вкладку этого файла (#495). */
  onFileRemoved?: (fileId: string) => void;
  /** Необязательный ref на контейнер нижнего бара действий для измерения требуемой ширины. */
  actionBarRef?: Ref<HTMLDivElement>;
  /** Компактный режим бара (#1539): вторичные кнопки и таймер — иконками. */
  compact?: boolean;
  /** Обработчик перехода на вкладку чата задачи (для прыжка к сообщению-источнику итога, #1848). */
  onOpenChat?: () => void;
  /** Обработчик перехода на вкладку «Таймер» в мобильной карточке (вместо десктопной парящей панели, #1967). */
  onOpenTime?: () => void;
};

/**
 * Левая колонка данных карточки задачи: обёртка с `key={task.id}` гарантирует сброс
 * состояния загрузчика файлов и парящих панелей («Учёт времени», «Все результаты»)
 * при переключении задачи в навигаторе ветки без ремаунта слайдера (W16-06).
 */
export function TaskCardDataPanel(props: TaskCardDataPanelProps) {
  return <TaskCardDataPanelShell key={props.task.id} {...props} />;
}

/** Оболочка провайдеров двух взаимоисключающих парящих панелей левой колонки. */
function TaskCardDataPanelShell(props: TaskCardDataPanelProps) {
  const isMobile = useIsMobile();
  const closeResultRef = useRef<() => void>(() => {});
  const closeTimeRef = useRef<() => void>(() => {});
  const handleTimeWillOpen = useCallback(() => closeResultRef.current(), []);
  const handleResultWillOpen = useCallback(() => closeTimeRef.current(), []);

  return (
    <TaskTimePanelProvider
      onWillOpen={handleTimeWillOpen}
      onOpenOverride={isMobile ? props.onOpenTime : undefined}
      disabled={isMobile && !props.onOpenTime}
    >
      <TaskResultPanelProvider onWillOpen={handleResultWillOpen}>
        <TaskCardDataPanelBody
          {...props}
          closeTimeRef={closeTimeRef}
          closeResultRef={closeResultRef}
        />
      </TaskResultPanelProvider>
    </TaskTimePanelProvider>
  );
}

/** Внутреннее тело колонки данных задачи, изолированное по `task.id`. */
function TaskCardDataPanelBody({
  task,
  layout,
  onOpenSubtask,
  onOpenRelated,
  onReparented,
  showBranch,
  branchOpen,
  branchRendered = branchOpen,
  onToggleBranch,
  onFileRemoved,
  actionBarRef,
  compact = false,
  onOpenChat,
  closeTimeRef,
  closeResultRef,
}: TaskCardDataPanelProps & {
  closeTimeRef: { current: () => void };
  closeResultRef: { current: () => void };
}) {
  const isMobile = useIsMobile();
  const timePanel = useTaskTimePanel();
  const resultPanel = useTaskResultPanel();
  closeTimeRef.current = () => timePanel?.close();
  closeResultRef.current = () => resultPanel?.close();

  const filesVisible = layout.blockVisible('files');
  const { uploads, uploadFiles } = useTaskFileUploader(task);
  // При открытой парящей панели результатов или времени внешний drop на карточку отключаем,
  // чтобы перетаскивание файлов в редактор итога не улетало в общий блок «Файлы задачи» (#1848).
  const overlayOpen = Boolean(resultPanel?.open || timePanel?.open);
  const fileDrop = useFileDrop(
    uploadFiles,
    !filesVisible || !task.access?.canUploadAttachments || overlayOpen,
  );

  return (
    <>
      {/* Область тела между шапкой названия и нижним баром: здесь парят панели «Учёт времени»
          и «Все результаты» / «Добавить результат» поверх левой колонки (#1374, #1848). */}
      <div className="relative flex min-h-0 flex-1 flex-col" {...fileDrop.handlers}>
        <CardDataColumn
          gutter={
            !isMobile && showBranch ? (
              <button
                type="button"
                onClick={onToggleBranch}
                aria-label={ui.tasks.branch}
                aria-pressed={branchRendered}
                title={branchOpen && !branchRendered ? ui.tasks.branchHidden : ui.tasks.branch}
                data-branch-hidden={branchOpen && !branchRendered ? 'true' : undefined}
                className={cn(
                  'rounded-lg p-1.5 transition-colors hover:bg-accent',
                  branchRendered
                    ? 'text-foreground'
                    : branchOpen
                      ? 'text-warning'
                      : 'text-muted-foreground',
                )}
              >
                <Waypoints className="size-4" strokeWidth={1.75} />
              </button>
            ) : null
          }
        >
          {/* 1. Постановка задачи: плашка доступа, описание и исходные файлы */}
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

          {/* 2. Ключевые поля задачи */}
          <TaskFields
            task={task}
            layout={layout}
            onOpenSubtask={onOpenSubtask}
            onReparented={onReparented}
          />

          {/* 3. Итог задачи — сразу под базовым блоком ключевых полей (#1848) */}
          {layout.blockVisible('result') ? (
            <TaskResultSection task={task} onOpenChat={onOpenChat} />
          ) : null}

          {/* 4. Детализация работы: атрибуты типа, чек-лист, подзадачи и связанные задачи */}
          <TaskCustomFields task={task} />
          {layout.blockVisible('checklist') ? <TaskChecklist task={task} /> : null}
          {layout.blockVisible('subtasks') ? (
            <TaskSubtasks task={task} onOpen={onOpenSubtask} />
          ) : null}
          {layout.blockVisible('relations') ? (
            <TaskRelations task={task} onOpen={onOpenRelated ?? onOpenSubtask} />
          ) : null}
        </CardDataColumn>

        <FileDropOverlay active={fileDrop.active} label={ui.tasks.files.dropTitle} />
        {!isMobile ? <TaskTimeFloatingCard task={task} /> : null}
        <TaskResultFloatingCard task={task} onOpenChat={onOpenChat} />
      </div>

      {/* Замоноличенный нижний бар действий (высота h-16 сходится с композером чата справа). */}
      <div
        ref={actionBarRef}
        className={cn(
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
    </>
  );
}

/** Спокойная инфо-плашка о точечном доступе в задаче закрытого проекта (#1794). */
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
