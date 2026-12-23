import { useCallback, useEffect, useRef } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { BarChart3, Folder } from 'lucide-react';
import {
  getLayoutFallbackQuery,
  ui,
  type ReportFolder,
  type ReportSummary,
  type ReportTreeResponse,
} from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

/** Внутренний проход фильтрации дерева отчётов по поисковому токену в нижнем регистре. */
function runReportTreeFilter(
  tree: ReportTreeResponse | undefined,
  needle: string,
  onlyFavorites: boolean,
) {
  const matchesFilter = (r: ReportSummary) => {
    if (onlyFavorites && !r.isFavorite) return false;
    if (needle && !r.title.toLowerCase().includes(needle)) return false;
    return true;
  };
  const own: ReportSummary[] = [];
  const sharedMap = new Map<string, ReportSummary>();
  const favMap = new Map<string, ReportSummary>();

  for (const r of tree?.reports ?? []) {
    if (!matchesFilter(r)) continue;
    if (r.sharedWithMe) sharedMap.set(r.id, r);
    else own.push(r);
    if (r.isFavorite) favMap.set(r.id, r);
  }
  for (const r of tree?.sharedWithMe ?? []) {
    if (!matchesFilter(r)) continue;
    sharedMap.set(r.id, r);
    if (r.isFavorite) favMap.set(r.id, r);
  }
  for (const r of tree?.favorites ?? []) {
    if (needle && !r.title.toLowerCase().includes(needle)) continue;
    favMap.set(r.id, r);
  }

  const shared = [...sharedMap.values()];
  const favs = [...favMap.values()];
  return {
    ownReports: own,
    sharedWithMe: shared,
    favoriteReports: favs,
    hasAnyVisibleReports: own.length > 0 || shared.length > 0 || favs.length > 0,
  };
}

/** Фильтрует дерево отчётов по поиску (с автосменой раскладки при пустой выдаче) и флагу «Только избранные». */
export function filterReportTreeGroups(
  tree: ReportTreeResponse | undefined,
  query: string,
  onlyFavorites: boolean,
) {
  const trimmed = query.trim();
  const direct = runReportTreeFilter(tree, trimmed.toLowerCase(), onlyFavorites);
  if (!trimmed || direct.hasAnyVisibleReports) return direct;
  const fallback = getLayoutFallbackQuery(trimmed);
  return fallback ? runReportTreeFilter(tree, fallback.toLowerCase(), onlyFavorites) : direct;
}

/** Идентификаторы зон сброса в корень дерева отчётов (1-в-1 с `KbTree`). */
export const REPORT_TREE_ROOT_DROP_ID = 'report-drop-root';
export const REPORT_TREE_ROOT_BOTTOM_DROP_ID = 'report-drop-root-bottom';

/** Задержка hover-префетча отчёта (мс): защищает от залпа запросов при быстром проходе курсора. */
const HOVER_PREFETCH_DELAY_MS = 100;

/** Единое правило права переноса отчёта по папкам (1-в-1 с серверным `assertCanMoveReportFolder`). */
export function canMoveReport(report: ReportSummary, canCreateFolder: boolean): boolean {
  return report.canEdit && !report.sharedWithMe && (report.canShare || canCreateFolder);
}

/** Хук отложенного hover-префетча с отменой при уходе курсора, клике, активном DnD и unmount. */
export function useReportHoverPrefetch(
  reportId: string,
  onPrefetchReport: ((id: string) => void) | undefined,
  isTreeDragging: boolean | undefined,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => cancel, [cancel]);

  const schedule = useCallback(() => {
    if (!onPrefetchReport || isTreeDragging) return;
    cancel();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onPrefetchReport(reportId);
    }, HOVER_PREFETCH_DELAY_MS);
  }, [cancel, isTreeDragging, onPrefetchReport, reportId]);

  return { schedule, cancel };
}

/** Разбирает событие сброса DnD в дереве отчётов и возвращает целевое действие переноса. */
export function resolveReportTreeDrop(params: {
  draggedKey: string;
  overKey: string;
  folders: readonly ReportFolder[];
  ownReports: readonly ReportSummary[];
}):
  | { kind: 'report'; report: ReportSummary; folderId: string | null }
  | { kind: 'folder'; folder: ReportFolder; parentId: string | null }
  | null {
  const { draggedKey, overKey, folders, ownReports } = params;
  const targetFolderId =
    overKey === REPORT_TREE_ROOT_DROP_ID || overKey === REPORT_TREE_ROOT_BOTTOM_DROP_ID
      ? null
      : overKey.startsWith('folder:')
        ? overKey.slice(7)
        : overKey.startsWith('report:')
          ? (ownReports.find((r) => r.id === overKey.slice(7))?.folderId ?? null)
          : undefined;
  if (targetFolderId === undefined) return null;

  if (draggedKey.startsWith('report:')) {
    const report = ownReports.find((r) => r.id === draggedKey.slice(7));
    if (!report || (report.folderId ?? null) === targetFolderId) return null;
    return { kind: 'report', report, folderId: targetFolderId };
  }
  if (draggedKey.startsWith('folder:')) {
    const folder = folders.find((f) => f.id === draggedKey.slice(7));
    if (!folder || (folder.parentId ?? null) === targetFolderId) return null;
    if (targetFolderId && isFolderDescendant(folders, folder.id, targetFolderId)) return null;
    return { kind: 'folder', folder, parentId: targetFolderId };
  }
  return null;
}

/** Плавающий бейдж перетаскиваемого элемента в `DragOverlay` (1-в-1 с `KbTree`). */
export function ReportTreeDragPreview({
  meta,
}: {
  meta: { kind: 'folder' | 'report'; title: string } | null;
}) {
  if (!meta) return null;
  return (
    <div className="pointer-events-none flex max-w-60 items-center gap-2 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-sm font-medium text-foreground shadow-sm">
      {meta.kind === 'folder' ? (
        <Folder className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <BarChart3 className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{meta.title}</span>
    </div>
  );
}

/** Проверяет, является ли `candidateId` потомком `folderId` (защита от цикла при DnD папок). */
export function isFolderDescendant(
  folders: readonly ReportFolder[],
  folderId: string,
  candidateId: string,
): boolean {
  const byId = new Map(folders.map((f) => [f.id, f.parentId ?? null]));
  let cursor: string | null = candidateId;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor === folderId) return true;
    if (visited.has(cursor)) return false;
    visited.add(cursor);
    cursor = byId.get(cursor) ?? null;
  }
  return false;
}

/**
 * Постоянный заголовок «Папки и отчёты», одновременно работающий как зона сброса DnD в корень
 * (1-в-1 с `KbTreeRootDropZone`): всегда занимает свою строку (`Δy = 0px`, дерево не прыгает вниз).
 */
export function ReportTreeRootDropZone({
  enabled,
  dragging,
}: {
  enabled: boolean;
  dragging: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: REPORT_TREE_ROOT_DROP_ID,
    disabled: !enabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'mb-1 flex h-7 items-center justify-between gap-2 rounded-lg border border-transparent px-2 transition-colors',
        dragging && 'border-dashed border-border bg-muted/30',
        isOver && 'border-primary bg-primary/12 text-primary ring-1 ring-primary/40',
      )}
    >
      <NodeLabel label={ui.reports.tree.treeSection} className={cn(isOver && 'text-primary')} />
      {dragging ? (
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-none font-medium transition-colors',
            isOver ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
          )}
        >
          {ui.reports.tree.moveToRoot}
        </span>
      ) : null}
    </div>
  );
}

/** Нижняя свободная область под деревом для сброса в корень (1-в-1 с `KbTreeBottomRootDropZone`). */
export function ReportTreeBottomRootDropZone({
  enabled,
  dragging,
}: {
  enabled: boolean;
  dragging: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: REPORT_TREE_ROOT_BOTTOM_DROP_ID,
    disabled: !enabled || !dragging,
  });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'mt-2 min-h-12 flex-1 rounded-lg transition-colors',
        dragging &&
          'flex items-start justify-center border border-dashed border-transparent pt-2.5 text-[11px] text-muted-foreground/70',
        isOver && 'border-primary bg-primary/10 font-medium text-primary',
      )}
    >
      {dragging && isOver ? ui.reports.tree.moveToRoot : null}
    </div>
  );
}
