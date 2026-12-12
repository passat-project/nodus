import { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Share2,
  Star,
  Trash2,
} from 'lucide-react';
import {
  ui,
  type ReportFolder,
  type ReportSection,
  type ReportSummary,
  type ReportTreeResponse,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';
import { CardDataSplitter } from '../../../shared/ui/entity-card/card-data-splitter.js';

const STORAGE_KEY = 'nodus-reports-tree-width-v1';
const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 220;
const MAX_WIDTH = 420;

function readWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_WIDTH;
  const raw = Number(window.localStorage.getItem(STORAGE_KEY));
  return Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH ? raw : DEFAULT_WIDTH;
}

export interface ReportTreePaneProps {
  section: ReportSection;
  tree: ReportTreeResponse | undefined;
  loading: boolean;
  selectedReportId: string | undefined;
  canCreateReport: boolean;
  canCreateFolder: boolean;
  onSelectReport: (id: string) => void;
  onCreateReport: (folderId?: string | null) => void;
  onCreateFolder: (parentId?: string | null) => void;
  onRenameFolder: (folder: ReportFolder) => void;
  onDeleteFolder: (folder: ReportFolder) => void;
  onRenameReport: (report: ReportSummary) => void;
  onDuplicateReport: (report: ReportSummary) => void;
  onShareReport: (report: ReportSummary) => void;
  onDeleteReport: (report: ReportSummary) => void;
  onToggleFavorite: (report: ReportSummary) => void;
  onMoveReportToFolder: (report: ReportSummary, folderId: string | null) => void;
}

/**
 * Ресайзабельная левая колонка дерева папок и отчётов (#1466):
 * по эталону `KbTreePane`, шапка `h-14` на единой горизонтальной линии с шапкой полотна.
 */
export function ReportTreePane({
  section,
  tree,
  loading,
  selectedReportId,
  canCreateReport,
  canCreateFolder,
  onSelectReport,
  onCreateReport,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onRenameReport,
  onDuplicateReport,
  onShareReport,
  onDeleteReport,
  onToggleFavorite,
  onMoveReportToFolder,
}: ReportTreePaneProps) {
  const colRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(readWidth);
  const [search, setSearch] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});

  const handleCommit = (next: number) => {
    setWidth(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // Игнорируем отказ хранилища.
    }
  };

  const handleReset = () => {
    if (colRef.current) {
      colRef.current.style.width = `${DEFAULT_WIDTH}px`;
      colRef.current.style.minWidth = `${DEFAULT_WIDTH}px`;
    }
    handleCommit(DEFAULT_WIDTH);
  };

  const q = search.trim().toLowerCase();
  const filteredReports = useMemo(() => {
    const list = tree?.reports ?? [];
    return list.filter((r) => {
      if (onlyFavorites && !r.isFavorite) return false;
      if (q && !r.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [onlyFavorites, q, tree?.reports]);

  const ownReports = useMemo(
    () => filteredReports.filter((r) => !r.sharedWithMe),
    [filteredReports],
  );
  const sharedWithMe = useMemo(
    () => filteredReports.filter((r) => r.sharedWithMe),
    [filteredReports],
  );
  const favoriteReports = useMemo(
    () => filteredReports.filter((r) => r.isFavorite),
    [filteredReports],
  );

  const folders = useMemo(() => tree?.folders ?? [], [tree?.folders]);
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  // Отчёты без папки или из скрытой родительской папки поднимаются в корень (Р5).
  const rootReports = useMemo(
    () => ownReports.filter((r) => !r.folderId || !folderIds.has(r.folderId)),
    [folderIds, ownReports],
  );

  const renderReportRow = (report: ReportSummary, depth = 0) => {
    const Icon = WIDGET_ICON_MAP[report.icon] ?? WIDGET_ICON_MAP.chart;
    const isActive = report.id === selectedReportId;
    return (
      <div
        key={report.id}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        className={cn(
          'group flex h-9 items-center justify-between gap-1.5 rounded-lg pr-1.5 transition-colors',
          isActive
            ? 'bg-primary/10 text-primary font-medium'
            : 'text-foreground/90 hover:bg-accent/55',
        )}
      >
        <button
          type="button"
          onClick={() => onSelectReport(report.id)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Icon className="size-4 shrink-0 opacity-80" strokeWidth={1.75} />
          <span className="truncate leading-normal text-sm">{report.title}</span>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          {report.isFavorite ? (
            <Star className="size-3 fill-warning text-warning" aria-hidden="true" />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={ui.reports.aria.reportActions}
                onClick={(e) => e.stopPropagation()}
                className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onToggleFavorite(report)}>
                <Star className="mr-2 size-4" />
                {report.isFavorite ? ui.reports.tree.removeFavorite : ui.reports.tree.addFavorite}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onDuplicateReport(report)}>
                <Copy className="mr-2 size-4" />
                {ui.reports.tree.duplicate}
              </DropdownMenuItem>
              {report.canEdit ? (
                <>
                  <DropdownMenuItem onSelect={() => onRenameReport(report)}>
                    <Pencil className="mr-2 size-4" />
                    {ui.reports.tree.rename}
                  </DropdownMenuItem>
                  {section !== 'templates' ? (
                    <DropdownMenuItem onSelect={() => onShareReport(report)}>
                      <Share2 className="mr-2 size-4" />
                      {ui.reports.tree.share}
                    </DropdownMenuItem>
                  ) : null}
                  {report.folderId ? (
                    <DropdownMenuItem onSelect={() => onMoveReportToFolder(report, null)}>
                      <Folder className="mr-2 size-4" />
                      {ui.reports.tree.moveToRoot}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => onDeleteReport(report)}
                    className="text-danger focus:text-danger"
                  >
                    <Trash2 className="mr-2 size-4" />
                    {ui.reports.tree.delete}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    );
  };

  const renderFolderBranch = (parentId: string | null, depth: number) => {
    const childFolders = folders.filter((f) => (f.parentId ?? null) === parentId);
    return childFolders.map((folder) => {
      const collapsed = collapsedFolders[folder.id] === true && !q;
      const folderReports = ownReports.filter((r) => r.folderId === folder.id);
      return (
        <div key={folder.id}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className="group flex h-9 items-center justify-between gap-1 rounded-lg pr-1.5 text-muted-foreground hover:bg-accent/45 hover:text-foreground"
          >
            <button
              type="button"
              onClick={() =>
                setCollapsedFolders((prev) => ({ ...prev, [folder.id]: !prev[folder.id] }))
              }
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {collapsed ? (
                <ChevronRight className="size-4 shrink-0" />
              ) : (
                <ChevronDown className="size-4 shrink-0" />
              )}
              {collapsed ? (
                <Folder className="size-4 shrink-0 text-primary/75" />
              ) : (
                <FolderOpen className="size-4 shrink-0 text-primary/75" />
              )}
              <span className="truncate leading-normal text-sm font-medium">{folder.name}</span>
            </button>

            {canCreateFolder ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={ui.reports.aria.folderActions}
                    className="flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canCreateReport ? (
                    <DropdownMenuItem onSelect={() => onCreateReport(folder.id)}>
                      <Plus className="mr-2 size-4" />
                      {ui.reports.tree.createReport}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onSelect={() => onCreateFolder(folder.id)}>
                    <FolderPlus className="mr-2 size-4" />
                    {ui.reports.tree.createFolder}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onRenameFolder(folder)}>
                    <Pencil className="mr-2 size-4" />
                    {ui.reports.tree.rename}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => onDeleteFolder(folder)}
                    className="text-danger focus:text-danger"
                  >
                    <Trash2 className="mr-2 size-4" />
                    {ui.reports.tree.delete}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          {!collapsed ? (
            <div className="space-y-0.5">
              {renderFolderBranch(folder.id, depth + 1)}
              {folderReports.map((rep) => renderReportRow(rep, depth + 1))}
            </div>
          ) : null}
        </div>
      );
    });
  };

  return (
    <div
      ref={colRef}
      style={{ width: `${width}px`, minWidth: `${width}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-border bg-card print:hidden"
    >
      {/* Шапка дерева `h-14` на единой горизонтальной линии с шапкой отчёта */}
      <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ui.reports.tree.searchPlaceholder}
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={ui.reports.tree.favoritesGroup}
          aria-label={ui.reports.tree.favoritesGroup}
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites((prev) => !prev)}
          className={cn(onlyFavorites && 'bg-primary/10 text-primary')}
        >
          <Star className={cn('size-4', onlyFavorites && 'fill-warning text-warning')} />
        </Button>
        {canCreateReport || canCreateFolder ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={ui.reports.tree.createReport}
              >
                <Plus className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canCreateReport ? (
                <DropdownMenuItem onSelect={() => onCreateReport(null)}>
                  <Plus className="mr-2 size-4" />
                  {ui.reports.tree.createReport}
                </DropdownMenuItem>
              ) : null}
              {canCreateFolder ? (
                <DropdownMenuItem onSelect={() => onCreateFolder(null)}>
                  <FolderPlus className="mr-2 size-4" />
                  {ui.reports.tree.createFolder}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {/* Тело дерева */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2">
        {loading ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-8 animate-pulse rounded-lg bg-muted/60" />
            ))}
          </div>
        ) : filteredReports.length === 0 && folders.length === 0 ? (
          <div className="p-4 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              {section === 'shared'
                ? ui.reports.tree.emptyShared
                : section === 'personal'
                  ? ui.reports.tree.emptyPersonal
                  : ui.reports.tree.emptyTemplates}
            </p>
            <p className="mt-1">{ui.reports.tree.emptyHint}</p>
          </div>
        ) : (
          <>
            {!onlyFavorites && favoriteReports.length > 0 && !q ? (
              <section className="space-y-0.5">
                <div className="px-2 pb-1 text-label-xs font-semibold tracking-[0.08em] uppercase text-muted-foreground">
                  {ui.reports.tree.favoritesGroup}
                </div>
                {favoriteReports.map((r) => renderReportRow(r))}
              </section>
            ) : null}

            <section className="space-y-0.5">
              {renderFolderBranch(null, 0)}
              {rootReports.map((r) => renderReportRow(r))}
            </section>

            {section === 'personal' && sharedWithMe.length > 0 ? (
              <section className="space-y-0.5 border-t border-border pt-3">
                <div className="px-2 pb-1 text-label-xs font-semibold tracking-[0.08em] uppercase text-muted-foreground">
                  {ui.reports.tree.sharedWithMeGroup}
                </div>
                {sharedWithMe.map((r) => renderReportRow(r))}
              </section>
            ) : null}
          </>
        )}
      </div>

      <CardDataSplitter
        dataRef={colRef}
        dataW={width}
        min={MIN_WIDTH}
        max={MAX_WIDTH}
        onCommit={handleCommit}
        onReset={handleReset}
      />
    </div>
  );
}
