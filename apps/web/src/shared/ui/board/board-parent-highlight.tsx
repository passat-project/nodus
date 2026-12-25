import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { CornerDownRight } from 'lucide-react';
import { ui, type TaskListItem } from '@nodus/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { BOARD_TOOLTIP_DELAY_MS } from './board-card-people.js';

/** Задержка намеренного наведения перед приглушением доски (мс): исключает мерцание при пролёте курсора. */
const HOVER_INTENT_DELAY_MS = 320;

/** Состояние активной подсветки связи «Подзадача → Родитель» на канбане. */
export interface ActiveBoardParentHighlight {
  parentId: string;
  childId: string;
}

/** Запись о загруженной на текущую доску карточке. */
export interface BoardLoadedTaskEntry {
  task: TaskListItem;
  stageName: string;
}

interface BoardParentHighlightContextValue {
  active: ActiveBoardParentHighlight | null;
  startHover: (parentId: string, childId: string) => void;
  endHover: (childId: string) => void;
  clearAll: () => void;
  loadedById: ReadonlyMap<string, BoardLoadedTaskEntry>;
  onOpenTask?: (taskId: string, rect: DOMRect) => void;
}

const BoardParentHighlightContext = createContext<BoardParentHighlightContextValue | null>(null);

/** Хук чтения состояния подсветки родительской карточки на канбан-доске. */
export function useBoardParentHighlight() {
  return useContext(BoardParentHighlightContext);
}

/**
 * Проверяет, находится ли карточка родителя прямо сейчас в видимой зоне экрана (не скрыта скроллом колонки/доски).
 */
function findVisibleParentElement(parentId: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector<HTMLElement>(`[data-board-card-id="${parentId}"]`);
  if (!el) return null;

  const cardRect = el.getBoundingClientRect();
  if (cardRect.height === 0 || cardRect.width === 0) return null;

  const scroller = el.closest<HTMLElement>('[data-board-col-scroll]');
  if (scroller) {
    const scrollRect = scroller.getBoundingClientRect();
    const visibleTop = Math.max(cardRect.top, scrollRect.top);
    const visibleBottom = Math.min(cardRect.bottom, scrollRect.bottom);
    if (Math.max(0, visibleBottom - visibleTop) < cardRect.height * 0.4) {
      return null;
    }
  }

  return el;
}

/**
 * Провайдер визуализации связи «Подзадача → Родительская задача» для канбан-досок Nodus:
 * - если родитель виден в поле зрения на доске: через 320 мс мягко приглушает остальные карточки
 *   и включает вокруг родителя движущуюся градиентную тень;
 * - если родителя сейчас на экране не видно (уехал за скролл, не подгружен пагинацией или скрыт фильтром):
 *   доску не тушит, а показывает в тултипе название и статус родителя;
 * - клик по `↳ ПОДЗАДАЧА · №` ВСЕГДА единообразно открывает карточку родителя в слайдере.
 */
export function BoardParentHighlightProvider({
  items,
  columns,
  axisKeyOf,
  onOpenTask,
  children,
}: {
  items: readonly TaskListItem[];
  columns?: readonly { id: string; name: string }[];
  axisKeyOf?: (task: TaskListItem) => string | null | undefined;
  onOpenTask?: (taskId: string, rect: DOMRect) => void;
  children: ReactNode;
}) {
  const [active, setActive] = useState<ActiveBoardParentHighlight | null>(null);
  const hoverDelayTimerRef = useRef<number | null>(null);

  const clearHoverDelay = useCallback(() => {
    if (hoverDelayTimerRef.current !== null) {
      window.clearTimeout(hoverDelayTimerRef.current);
      hoverDelayTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearHoverDelay(), [clearHoverDelay]);

  const startHover = useCallback(
    (parentId: string, childId: string) => {
      clearHoverDelay();
      hoverDelayTimerRef.current = window.setTimeout(() => {
        hoverDelayTimerRef.current = null;
        // Включаем притухание доски ТОЛЬКО если карточка родителя реально видна сейчас на экране!
        if (findVisibleParentElement(parentId)) {
          setActive({ parentId, childId });
        } else {
          setActive(null);
        }
      }, HOVER_INTENT_DELAY_MS);
    },
    [clearHoverDelay],
  );

  const endHover = useCallback(
    (childId: string) => {
      clearHoverDelay();
      setActive((prev) => (prev && prev.childId === childId ? null : prev));
    },
    [clearHoverDelay],
  );

  const clearAll = useCallback(() => {
    clearHoverDelay();
    setActive(null);
  }, [clearHoverDelay]);

  const loadedById = useMemo(() => {
    const colNameById = new Map((columns ?? []).map((c) => [c.id, c.name]));
    const map = new Map<string, BoardLoadedTaskEntry>();
    for (const task of items) {
      const colId = axisKeyOf ? axisKeyOf(task) : undefined;
      map.set(task.id, {
        task,
        stageName: (colId ? colNameById.get(colId) : undefined) ?? task.stage.name,
      });
    }
    return map;
  }, [items, columns, axisKeyOf]);

  const value = useMemo<BoardParentHighlightContextValue>(
    () => ({ active, startHover, endHover, clearAll, loadedById, onOpenTask }),
    [active, startHover, endHover, clearAll, loadedById, onOpenTask],
  );

  return (
    <TooltipProvider
      delayDuration={BOARD_TOOLTIP_DELAY_MS}
      skipDelayDuration={0}
      disableHoverableContent
    >
      <BoardParentHighlightContext.Provider value={value}>
        {children}
      </BoardParentHighlightContext.Provider>
    </TooltipProvider>
  );
}

/**
 * Интерактивная плашка `↳ ПОДЗАДАЧА · №`:
 * - клик всегда открывает карточку родительской задачи в слайдере (единое предсказуемое действие);
 * - ховер подсвечивает родителя на доске, если он в поле зрения, либо показывает тултип с названием и статусом родителя.
 */
export function SubtaskParentTrigger({
  taskId,
  parentId,
  parentNumber,
  parentTitle,
  parentStageName,
  overlay = false,
}: {
  taskId: string;
  parentId: string | null;
  parentNumber: number;
  parentTitle?: string | null;
  parentStageName?: string | null;
  overlay?: boolean;
}) {
  const ctx = useBoardParentHighlight();
  const [showOffscreenTooltip, setShowOffscreenTooltip] = useState(false);

  const parentEntry = parentId && ctx ? ctx.loadedById.get(parentId) : undefined;
  const resolvedTitle = parentEntry?.task.title ?? parentTitle ?? null;
  const resolvedStage = parentEntry?.stageName ?? parentStageName ?? null;
  const isSourceChild = Boolean(
    ctx?.active && ctx.active.childId === taskId && ctx.active.parentId === parentId,
  );

  useEffect(() => {
    if (!showOffscreenTooltip) return;
    const clearOnScroll = () => setShowOffscreenTooltip(false);
    window.addEventListener('scroll', clearOnScroll, true);
    return () => window.removeEventListener('scroll', clearOnScroll, true);
  }, [showOffscreenTooltip]);

  const handlePointerEnter = useCallback(() => {
    if (overlay || !parentId || !ctx) return;
    const visibleEl = findVisibleParentElement(parentId);
    if (visibleEl) {
      setShowOffscreenTooltip(false);
      ctx.startHover(parentId, taskId);
    } else {
      ctx.clearAll();
      setShowOffscreenTooltip(true);
    }
  }, [ctx, overlay, parentId, taskId]);

  const handlePointerLeave = useCallback(() => {
    setShowOffscreenTooltip(false);
    if (!ctx) return;
    ctx.endHover(taskId);
  }, [ctx, taskId]);

  const handleClick = useCallback(
    (event: MouseEvent<HTMLSpanElement>) => {
      if (!parentId || !ctx) return;
      event.stopPropagation();
      event.preventDefault();
      setShowOffscreenTooltip(false);
      ctx.clearAll();
      const visibleParentEl = findVisibleParentElement(parentId);
      const anchorRect =
        visibleParentEl?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect();
      ctx.onOpenTask?.(parentId, anchorRect);
    },
    [ctx, parentId],
  );

  const headerLine = resolvedStage
    ? `${ui.tasks.parentTooltipPrefix.replace('{number}', String(parentNumber))} · ${resolvedStage}`
    : ui.tasks.parentTooltipPrefix.replace('{number}', String(parentNumber));

  return (
    <Tooltip delayDuration={BOARD_TOOLTIP_DELAY_MS} disableHoverableContent>
      <TooltipTrigger asChild>
        <span
          data-subtask-parent-trigger=""
          onPointerEnter={handlePointerEnter}
          onPointerLeave={handlePointerLeave}
          onPointerCancel={handlePointerLeave}
          onClick={parentId && ctx ? handleClick : undefined}
          onKeyDown={(e) => {
            if (!parentId || !ctx) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              setShowOffscreenTooltip(false);
              ctx.clearAll();
              ctx.onOpenTask?.(parentId, e.currentTarget.getBoundingClientRect());
            }
          }}
          role={parentId && ctx?.onOpenTask ? 'button' : undefined}
          tabIndex={parentId && ctx?.onOpenTask ? 0 : undefined}
          className={cn(
            '-mx-1 flex w-fit max-w-full items-center gap-1 rounded px-1 py-0.5 text-label-xs font-medium tracking-wide uppercase transition-colors',
            parentId && ctx ? 'cursor-pointer' : '',
            isSourceChild
              ? 'bg-primary/12 text-primary'
              : 'text-muted-foreground hover:bg-primary/10 hover:text-primary',
          )}
        >
          <CornerDownRight className="size-3 shrink-0" />
          <span className="truncate leading-normal">
            {ui.tasks.subtaskOf} · {parentNumber}
          </span>
        </span>
      </TooltipTrigger>
      {showOffscreenTooltip ? (
        <TooltipContent
          side="top"
          sideOffset={6}
          className="pointer-events-none flex max-w-72 flex-col items-start gap-0.5"
        >
          <span className="font-semibold">{headerLine}</span>
          {resolvedTitle ? <span className="line-clamp-2 opacity-90">{resolvedTitle}</span> : null}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
