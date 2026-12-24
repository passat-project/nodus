import { ArrowLeft, BadgeCheck, Maximize2, Minimize2, X } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ui, type TaskDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { useTaskConversation } from '../../../../shared/chat/chat-queries.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { TaskResultEditorView } from './task-result-editor-view.js';
import { useTaskResultPanel, type TaskResultPanelState } from './task-result-panel-context.js';
import { TaskResultsListView } from './task-results-list-view.js';
import { useResultFloatingMotion } from './use-result-floating-motion.js';

/**
 * Парящая панель «Все результаты» / «Добавить результат» / «Редактировать результат» (#1848):
 * - рендерится в стабильном контейнере (`[data-task-card-surface]` при наличии), поэтому
 *   переключение «Развернуть / Свернуть» меняет только CSS-координаты без размонтирования редактора;
 * - по умолчанию парит ровно поверх левой колонки карточки (`inset-2`, чат справа остаётся открытым).
 */
export function TaskResultFloatingCard({
  task,
  onOpenChat,
}: {
  task: TaskDetail;
  onOpenChat?: () => void;
}) {
  const panel = useTaskResultPanel();
  const anchorRef = useRef<HTMLDivElement>(null);
  const [hosts, setHosts] = useState<{
    column: HTMLElement | null;
    surface: HTMLElement | null;
  }>({ column: null, surface: null });

  const open = Boolean(panel?.mode);

  useLayoutEffect(() => {
    const column = anchorRef.current?.parentElement ?? null;
    const surface = column?.closest<HTMLElement>('[data-task-card-surface]') ?? null;
    setHosts((prev) =>
      prev.column === column && prev.surface === surface ? prev : { column, surface },
    );
  }, [open]);

  return (
    <>
      <div ref={anchorRef} className="hidden" aria-hidden />
      {panel?.mode ? (
        <TaskResultFloatingCardOpen
          task={task}
          panel={panel}
          columnHost={hosts.column}
          surfaceHost={hosts.surface}
          onOpenChat={onOpenChat}
        />
      ) : null}
    </>
  );
}

/** Смонтированное содержимое открытой парящей панели (подписывается на беседу только при `open`). */
function TaskResultFloatingCardOpen({
  task,
  panel,
  columnHost,
  surfaceHost,
  onOpenChat,
}: {
  task: TaskDetail;
  panel: TaskResultPanelState;
  columnHost: HTMLElement | null;
  surfaceHost: HTMLElement | null;
  onOpenChat?: () => void;
}) {
  const isMobile = useIsMobile();
  const { data: conversation } = useTaskConversation(task.id);
  const [editorDirty, setEditorDirty] = useState(false);

  const mode = panel.mode!;
  const expanded = panel.expanded;
  const canExpand = Boolean(surfaceHost) && !isMobile;
  const setMode = panel.setMode;
  const toggleExpanded = panel.toggleExpanded;

  const requestCloseRef = useRef<() => void>(() => panel.close());
  const handleBackOrClose = useCallback(() => {
    if (mode.kind !== 'list' && mode.returnToList) {
      setMode({ kind: 'list' });
      return;
    }
    requestCloseRef.current();
  }, [mode, setMode]);

  const { cardRef, bodyRef, colBounds, requestClose } = useResultFloatingMotion({
    columnHost,
    surfaceHost,
    sourceRect: panel.sourceRect,
    closePanel: panel.close,
    onEscape: handleBackOrClose,
  });
  requestCloseRef.current = requestClose;

  const handleOpenChatFromList = useCallback(() => {
    if (expanded) toggleExpanded();
    onOpenChat?.();
  }, [expanded, onOpenChat, toggleExpanded]);

  const title =
    mode.kind === 'list'
      ? ui.tasks.resultAllTitle
      : mode.kind === 'edit'
        ? ui.tasks.resultEditTitle
        : ui.tasks.resultCreateTitle;

  const canGoBack = mode.kind !== 'list' && Boolean(mode.returnToList);
  const resultsCount = task.resultsCount ?? (task.result ? 1 : 0);

  const wrapperStyle: CSSProperties | undefined =
    surfaceHost && !expanded && colBounds
      ? {
          left: colBounds.left,
          top: colBounds.top,
          width: colBounds.width,
          height: colBounds.height,
        }
      : undefined;

  const overlay = (
    <div
      style={wrapperStyle}
      className={cn(
        'pointer-events-none absolute',
        wrapperStyle ? '' : 'inset-0',
        expanded && surfaceHost ? 'z-40' : 'z-20',
      )}
    >
      <div
        aria-hidden
        data-testid="result-floating-backdrop"
        onClick={() => {
          if (mode.kind !== 'list' && editorDirty) return;
          requestClose();
        }}
        className="pointer-events-auto absolute inset-0"
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-label={title}
        data-testid="result-floating-card"
        className="@container slider-shadow pointer-events-auto absolute inset-2 flex flex-col overflow-hidden rounded-2xl border border-border bg-card dark:shadow-none"
      >
        <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-x-hidden">
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3 @min-[480px]:px-5">
            {canGoBack ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setMode({ kind: 'list' })}
                className="-ml-2 min-w-0 gap-1.5 font-semibold text-foreground"
              >
                <ArrowLeft className="size-4 shrink-0" strokeWidth={1.75} />
                <span>{title}</span>
              </Button>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <BadgeCheck className="size-4 shrink-0 text-success" strokeWidth={1.75} />
                <h2 className="text-sm font-semibold text-foreground">{title}</h2>
                {mode.kind === 'list' && resultsCount > 0 ? (
                  <CountBadge count={resultsCount} tone="secondary" />
                ) : null}
              </div>
            )}

            <div className="flex shrink-0 items-center gap-1">
              {canExpand ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={toggleExpanded}
                  aria-label={expanded ? ui.tasks.resultCollapse : ui.tasks.resultExpand}
                  title={expanded ? ui.tasks.resultCollapse : ui.tasks.resultExpand}
                >
                  {expanded ? (
                    <Minimize2 className="size-4" strokeWidth={1.75} />
                  ) : (
                    <Maximize2 className="size-4" strokeWidth={1.75} />
                  )}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={requestClose}
                aria-label={ui.common.close}
                title={ui.common.close}
              >
                <X className="size-4" strokeWidth={1.75} />
              </Button>
            </div>
          </div>

          {mode.kind === 'list' ? (
            <TaskResultsListView
              task={task}
              conversationId={conversation?.id ?? null}
              onOpenChat={handleOpenChatFromList}
              onAddClick={(trigger) => panel.openCreate(trigger, { returnToList: true })}
              onEditClick={(result, trigger) =>
                panel.openEdit(result, trigger, { returnToList: true })
              }
            />
          ) : (
            <TaskResultEditorView
              key={mode.kind === 'edit' ? `edit:${mode.result.id}` : 'create'}
              task={task}
              conversationId={conversation?.id}
              editingResult={mode.kind === 'edit' ? mode.result : undefined}
              onDirtyChange={setEditorDirty}
              onDone={handleBackOrClose}
              onCancel={handleBackOrClose}
            />
          )}
        </div>
      </div>
    </div>
  );

  return surfaceHost ? createPortal(overlay, surfaceHost) : overlay;
}
