/**
 * Провайдер и триггер визуализации связи «Подзадача → Родительская задача» (#1901).
 * Примечание по размеру (I5): ~260 непустых строк (с JSDoc ~338) — провайдер и его
 * единственный потребитель `SubtaskParentTrigger` держат общий приватный контекст
 * без выноса его в публичный API; store и геометрический расчёт вынесены в
 * `board-parent-highlight-store.ts`.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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
import {
  createBoardHighlightStore,
  findVisibleParentInRoot,
  type ActiveBoardParentHighlight,
  type BoardCardHighlightRole,
  type BoardHighlightStore,
} from './board-parent-highlight-store.js';

export type { ActiveBoardParentHighlight, BoardCardHighlightRole };

/** Задержка намеренного наведения перед приглушением доски (мс): исключает мерцание при пролёте курсора. */
const HOVER_INTENT_DELAY_MS = 320;

interface BoardParentHighlightContextValue {
  store: BoardHighlightStore;
  startHover: (parentId: string, childId: string) => void;
  endHover: (childId: string) => void;
  clearAll: () => void;
  findVisibleParent: (parentId: string) => HTMLElement | null;
  getLoadedTask: (parentId: string) => TaskListItem | undefined;
  openTask: (taskId: string, rect: DOMRect) => void;
  hasOpenTask: () => boolean;
}

const BoardParentHighlightContext = createContext<BoardParentHighlightContextValue | null>(null);

/**
 * Подписка конкретной карточки на её примитивную роль в подсветке (`'parent' | 'child' | null`).
 * При hover/leave перерендериваются ровно 2 карточки (родитель и подзадача), а при DnD/WS
 * `React.memo` у всех карточек доски остаётся нетронутым (#1901).
 */
export function useBoardCardHighlightRole(taskId: string | null): BoardCardHighlightRole {
  const ctx = useContext(BoardParentHighlightContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (ctx ? ctx.store.subscribe(onStoreChange) : () => {}),
    [ctx],
  );
  const getSnapshot = useCallback((): BoardCardHighlightRole => {
    if (!ctx || !taskId) return null;
    const active = ctx.store.getActive();
    if (!active) return null;
    if (active.parentId === taskId) return 'parent';
    if (active.childId === taskId) return 'child';
    return null;
  }, [ctx, taskId]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}

/**
 * Провайдер визуализации связи «Подзадача → Родительская задача» для канбан-досок Nodus:
 * - изолирует поиск родителя внутри собственной доски (`rootRef`), исключая коллизии
 *   между `ProjectKanban` в слайдере и фоновым `TaskKanban`;
 * - не пробивает `React.memo` карточек при DnD/WS и догрузке (данные и колбэки в `ref`,
 *   приглушение чужих карточек через CSS-атрибут `data-board-parent-highlight="active"`);
 * - сбрасывает подсветку и таймер при прокрутке, клике/drag (`pointerdown`) и `Escape`.
 */
export function BoardParentHighlightProvider({
  items,
  onOpenTask,
  children,
}: {
  items: readonly TaskListItem[];
  onOpenTask?: (taskId: string, rect: DOMRect) => void;
  children: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hoverDelayTimerRef = useRef<number | null>(null);
  const dismissCleanupRef = useRef<(() => void) | null>(null);

  const loadedByIdRef = useRef<Map<string, TaskListItem>>(new Map());
  loadedByIdRef.current = useMemo(() => new Map(items.map((task) => [task.id, task])), [items]);

  const onOpenTaskRef = useRef(onOpenTask);
  onOpenTaskRef.current = onOpenTask;

  const storeRef = useRef<BoardHighlightStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createBoardHighlightStore((active) => {
      const root = rootRef.current;
      if (!root) return;
      if (active) {
        root.setAttribute('data-board-parent-highlight', 'active');
      } else {
        root.removeAttribute('data-board-parent-highlight');
      }
    });
  }

  const detachDismissListeners = useCallback(() => {
    dismissCleanupRef.current?.();
    dismissCleanupRef.current = null;
  }, []);

  const clearHoverDelay = useCallback(() => {
    if (hoverDelayTimerRef.current !== null) {
      window.clearTimeout(hoverDelayTimerRef.current);
      hoverDelayTimerRef.current = null;
    }
  }, []);

  const clearAll = useCallback(() => {
    clearHoverDelay();
    detachDismissListeners();
    storeRef.current?.setActive(null);
  }, [clearHoverDelay, detachDismissListeners]);

  const attachDismissListeners = useCallback(() => {
    if (dismissCleanupRef.current || typeof window === 'undefined') return;
    const onScrollOrPointer = () => clearAll();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearAll();
    };
    window.addEventListener('scroll', onScrollOrPointer, true);
    window.addEventListener('pointerdown', onScrollOrPointer, true);
    window.addEventListener('keydown', onKeyDown);
    dismissCleanupRef.current = () => {
      window.removeEventListener('scroll', onScrollOrPointer, true);
      window.removeEventListener('pointerdown', onScrollOrPointer, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [clearAll]);

  useEffect(() => () => clearAll(), [clearAll]);

  const startHover = useCallback(
    (parentId: string, childId: string) => {
      clearHoverDelay();
      attachDismissListeners();
      hoverDelayTimerRef.current = window.setTimeout(() => {
        hoverDelayTimerRef.current = null;
        if (findVisibleParentInRoot(rootRef.current, parentId)) {
          storeRef.current?.setActive({ parentId, childId });
        } else {
          detachDismissListeners();
          storeRef.current?.setActive(null);
        }
      }, HOVER_INTENT_DELAY_MS);
    },
    [attachDismissListeners, clearHoverDelay, detachDismissListeners],
  );

  const endHover = useCallback(
    (childId: string) => {
      clearHoverDelay();
      const active = storeRef.current?.getActive() ?? null;
      if (active && active.childId === childId) {
        detachDismissListeners();
        storeRef.current?.setActive(null);
      } else if (!active) {
        detachDismissListeners();
      }
    },
    [clearHoverDelay, detachDismissListeners],
  );

  const value = useMemo<BoardParentHighlightContextValue>(
    () => ({
      store: storeRef.current!,
      startHover,
      endHover,
      clearAll,
      findVisibleParent: (parentId) => findVisibleParentInRoot(rootRef.current, parentId),
      getLoadedTask: (parentId) => loadedByIdRef.current.get(parentId),
      openTask: (taskId, rect) => onOpenTaskRef.current?.(taskId, rect),
      hasOpenTask: () => Boolean(onOpenTaskRef.current),
    }),
    [clearAll, endHover, startHover],
  );

  return (
    <TooltipProvider
      delayDuration={BOARD_TOOLTIP_DELAY_MS}
      skipDelayDuration={0}
      disableHoverableContent
    >
      <BoardParentHighlightContext.Provider value={value}>
        <div ref={rootRef} className="contents">
          {children}
        </div>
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
  isSourceChild = false,
  overlay = false,
}: {
  taskId: string;
  parentId: string | null;
  parentNumber: number;
  parentTitle?: string | null;
  parentStageName?: string | null;
  isSourceChild?: boolean;
  overlay?: boolean;
}) {
  const ctx = useContext(BoardParentHighlightContext);
  const [offscreenMeta, setOffscreenMeta] = useState<{
    title: string | null;
    stage: string | null;
  } | null>(null);

  useEffect(() => {
    if (!offscreenMeta) return;
    const clearOnScroll = () => setOffscreenMeta(null);
    window.addEventListener('scroll', clearOnScroll, true);
    return () => window.removeEventListener('scroll', clearOnScroll, true);
  }, [offscreenMeta]);

  const handlePointerEnter = useCallback(() => {
    if (overlay || !parentId || !ctx) return;
    if (ctx.findVisibleParent(parentId)) {
      setOffscreenMeta(null);
      ctx.startHover(parentId, taskId);
    } else {
      ctx.clearAll();
      const loaded = ctx.getLoadedTask(parentId);
      setOffscreenMeta({
        title: loaded?.title ?? parentTitle ?? null,
        stage: loaded?.stage.name ?? parentStageName ?? null,
      });
    }
  }, [ctx, overlay, parentId, parentStageName, parentTitle, taskId]);

  const handlePointerLeave = useCallback(() => {
    setOffscreenMeta(null);
    ctx?.endHover(taskId);
  }, [ctx, taskId]);

  const handleClick = useCallback(
    (event: MouseEvent<HTMLSpanElement>) => {
      if (!parentId || !ctx) return;
      event.stopPropagation();
      event.preventDefault();
      setOffscreenMeta(null);
      ctx.clearAll();
      const visibleParentEl = ctx.findVisibleParent(parentId);
      const anchorRect =
        visibleParentEl?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect();
      ctx.openTask(parentId, anchorRect);
    },
    [ctx, parentId],
  );

  const canOpen = Boolean(parentId && ctx?.hasOpenTask());
  const headerLine = offscreenMeta?.stage
    ? `${ui.tasks.parentTooltipPrefix.replace('{number}', String(parentNumber))} · ${offscreenMeta.stage}`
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
              setOffscreenMeta(null);
              ctx.clearAll();
              ctx.openTask(parentId, e.currentTarget.getBoundingClientRect());
            }
          }}
          role={canOpen ? 'button' : undefined}
          tabIndex={canOpen ? 0 : undefined}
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
      {offscreenMeta ? (
        <TooltipContent
          side="top"
          sideOffset={6}
          className="pointer-events-none flex max-w-72 flex-col items-start gap-0.5"
        >
          <span className="font-semibold">{headerLine}</span>
          {offscreenMeta.title ? (
            <span className="line-clamp-2 opacity-90">{offscreenMeta.title}</span>
          ) : null}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
