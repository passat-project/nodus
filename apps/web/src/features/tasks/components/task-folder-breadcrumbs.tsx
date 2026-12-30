import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FolderKanban, MoreHorizontal } from 'lucide-react';
import { ui, type NodeKindIcon } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';
import { NodeKindGlyph } from '../../../shared/ui/node-kind-icon.js';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useTaskDetail } from '../api/tasks-api.js';

/** Элемент кликабельной цепочки пути: проект-корень либо папка структуры с иконкой её вида. */
interface BreadcrumbSegment {
  kind: 'project' | 'folder';
  id: string;
  name: string;
  icon?: NodeKindIcon | null;
}

/**
 * Вычисляет минимальное число промежуточных папок (`0..N-2`), которые нужно спрятать
 * под кнопку `…`, чтобы оставшиеся звенья пути поместились в доступную ширину `availableWidth`
 * без искусственного обрезания текста (#2068).
 *
 * - Если все сегменты помещаются целиком — возвращает `0` (кнопка `…` не показывается).
 * - Если не помещаются — прячет по одной папке начиная с ближайшей к корню после проекта,
 *   оставляя проект и как можно больше последних папок полностью читаемыми.
 * - При `availableWidth <= 0` (например, в jsdom) не прячет ничего (`0`).
 */
export function computeBreadcrumbHiddenCount(
  availableWidth: number,
  segmentWidths: readonly number[],
  separatorWidth: number,
  ellipsisWidth: number,
): number {
  const count = segmentWidths.length;
  if (availableWidth <= 0 || count <= 2) return 0;

  const fullWidth =
    segmentWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, count - 1) * separatorWidth;
  if (fullWidth <= availableWidth) return 0;

  const maxHide = count - 2;
  for (let hidden = 1; hidden <= maxHide; hidden += 1) {
    let visibleWidth = segmentWidths[0]! + separatorWidth + ellipsisWidth;
    for (let i = 1 + hidden; i < count; i += 1) {
      visibleWidth += separatorWidth + segmentWidths[i]!;
    }
    if (visibleWidth <= availableWidth) return hidden;
  }
  return maxHide;
}

/** Монохромная иконка звена пути: для проекта — FolderKanban, для папки — иконка её вида. */
function SegmentIcon({ segment }: { segment: BreadcrumbSegment }) {
  if (segment.kind === 'project') {
    return <FolderKanban className="size-3 shrink-0 opacity-70" strokeWidth={1.75} aria-hidden />;
  }
  return <NodeKindGlyph icon={segment.icon ?? 'folder'} className="size-3 shrink-0 opacity-70" />;
}

/**
 * Компактные адаптивные хлебные крошки пути папок прямо под названием задачи в шапке слайдера (#2068).
 *
 * - Показывают максимум звеньев целиком (без жёсткого `max-w` и без лишней `…`), используя
 *   всю доступную ширину шапки карточки.
 * - Сворачивают минимально необходимое число промежуточных папок в кликабельную капсулу `…`
 *   только при реальном нехватке ширины (измеряется через `ResizeObserver`).
 * - У каждой папки выводится её фирменная иконка вида (`NodeKind.icon`) в монохромном стиле.
 */
export function TaskFolderBreadcrumbs({ taskId }: { taskId: string }) {
  const { data: task, error } = useTaskDetail(taskId);
  const openCard = useOpenCard();
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [hiddenCount, setHiddenCount] = useState(0);

  const isRevokedOrNotFound =
    error instanceof ApiError && (error.status === 404 || error.status === 403);

  const allSegments = useMemo<BreadcrumbSegment[]>(() => {
    if (!task || isRevokedOrNotFound || !task.project) return [];
    const folders =
      task.nodePath && task.nodePath.length > 0
        ? task.nodePath
        : task.nodeRef
          ? [task.nodeRef]
          : [];
    if (folders.length === 0) return [];
    return [
      { kind: 'project', id: task.project.id, name: task.project.name },
      ...folders.map((folder) => ({
        kind: 'folder' as const,
        id: folder.id,
        name: folder.name,
        icon: folder.icon ?? null,
      })),
    ];
  }, [task, isRevokedOrNotFound]);

  useLayoutEffect(() => {
    const navEl = navRef.current;
    const measureEl = measureRef.current;
    if (!navEl || !measureEl || allSegments.length <= 2) {
      setHiddenCount(0);
      return;
    }

    const recalc = () => {
      const availW = navEl.clientWidth;
      if (availW <= 0) {
        setHiddenCount(0);
        return;
      }
      const segEls = measureEl.querySelectorAll<HTMLElement>('[data-seg-idx]');
      const widths = Array.from(segEls, (el) =>
        Math.ceil(Math.max(el.scrollWidth, el.getBoundingClientRect().width)),
      );
      const sepEl = measureEl.querySelector<HTMLElement>('[data-sep]');
      const ellEl = measureEl.querySelector<HTMLElement>('[data-ellipsis]');
      // Учитываем `gap-0.5` (2px слева и 2px справа от каждого разделителя) и 8px запаса на субпиксели,
      // чтобы `computeBreadcrumbHiddenCount` прятал уровень в `…` раньше, чем текст начнёт обрезаться.
      const sepW = Math.ceil((sepEl?.getBoundingClientRect().width ?? 12) + 4);
      const ellW = Math.ceil((ellEl?.getBoundingClientRect().width ?? 24) + 4);
      const next = computeBreadcrumbHiddenCount(Math.max(0, availW - 8), widths, sepW, ellW);
      setHiddenCount((prev) => (prev === next ? prev : next));
    };

    recalc();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(recalc);
    ro.observe(navEl);
    return () => ro.disconnect();
  }, [allSegments]);

  if (allSegments.length === 0 || !task?.project) return null;

  const projectId = task.project.id;
  const fullPathTitle = allSegments.map((segment) => segment.name).join(' › ');
  const clampedHidden = Math.min(hiddenCount, Math.max(0, allSegments.length - 2));
  const leadingSegment = allSegments[0]!;
  const hiddenSegments = clampedHidden > 0 ? allSegments.slice(1, 1 + clampedHidden) : [];
  const trailingSegments = allSegments.slice(1 + clampedHidden);

  const openSegment = (segment: BreadcrumbSegment, anchor?: HTMLElement | null) => {
    if (segment.kind === 'project') {
      openCard({ kind: 'project', id: segment.id }, anchor?.getBoundingClientRect());
      return;
    }
    openProjectFolderViaBridge(projectId, segment.id);
  };

  const renderSegmentButton = (segment: BreadcrumbSegment, isCurrent: boolean) => (
    <button
      type="button"
      title={segment.name}
      onClick={(e) => openSegment(segment, e.currentTarget)}
      className={cn(
        'inline-flex min-w-0 items-center gap-1 rounded px-0.5 text-[11px] leading-tight transition-colors',
        'hover:text-foreground hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        // Приоритет текущей родительской папке задачи: не сжимается первой (`shrink-0`),
        // пока сама не превышает половину полосы (фидбек владельца #2068).
        isCurrent
          ? 'max-w-[50%] shrink-0 font-medium text-foreground/85'
          : 'shrink text-muted-foreground',
      )}
    >
      <SegmentIcon segment={segment} />
      <span className="min-w-0 truncate">{segment.name}</span>
    </button>
  );

  return (
    <nav
      ref={navRef}
      aria-label={ui.structure.folderPath}
      title={fullPathTitle}
      className="relative mt-0.5 flex w-full min-w-0 items-center gap-0.5 overflow-hidden text-muted-foreground"
    >
      {/* Невидимый измерительный слой (`w-max` + `shrink-0`): даёт честные несжатые ширины
          звеньев в текущем шрифте и масштабе, чтобы сворачивать уровни в `…` без обрезки. */}
      <div
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center gap-0.5 whitespace-nowrap"
      >
        {allSegments.map((segment, idx) => (
          <span
            key={segment.id}
            data-seg-idx={idx}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 px-0.5 text-[11px] leading-tight',
              idx === allSegments.length - 1 && 'font-medium',
            )}
          >
            <SegmentIcon segment={segment} />
            <span>{segment.name}</span>
          </span>
        ))}
        <span data-sep="" className="inline-flex shrink-0 items-center">
          <ChevronRight className="size-3" strokeWidth={1.75} />
        </span>
        <span data-ellipsis="" className="inline-flex h-4 shrink-0 items-center rounded px-1.5">
          <MoreHorizontal className="size-3" strokeWidth={1.75} />
        </span>
      </div>

      {renderSegmentButton(leadingSegment, false)}

      {hiddenSegments.length > 0 ? (
        <>
          <ChevronRight
            className="size-3 shrink-0 text-muted-foreground/50"
            strokeWidth={1.75}
            aria-hidden
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={ui.structure.hiddenFolders}
                title={`${ui.structure.hiddenFolders} (${hiddenSegments.length}): ${hiddenSegments.map((s) => s.name).join(' › ')}`}
                className="inline-flex h-4 shrink-0 items-center justify-center rounded bg-muted/70 px-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <MoreHorizontal className="size-3" strokeWidth={1.75} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-48 max-w-96">
              {hiddenSegments.map((segment) => (
                <DropdownMenuItem
                  key={segment.id}
                  onSelect={() => openSegment(segment)}
                  className="gap-2 text-xs"
                >
                  <SegmentIcon segment={segment} />
                  <span className="truncate">{segment.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : null}

      {trailingSegments.map((segment, index) => (
        <Fragment key={segment.id}>
          <ChevronRight
            className="size-3 shrink-0 text-muted-foreground/50"
            strokeWidth={1.75}
            aria-hidden
          />
          {renderSegmentButton(segment, index === trailingSegments.length - 1)}
        </Fragment>
      ))}
    </nav>
  );
}
