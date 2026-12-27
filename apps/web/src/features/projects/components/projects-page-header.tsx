import { Plus } from 'lucide-react';
import { ui, type ProjectListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { DataTableField } from '../../../shared/views/data-table.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { FilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import type { PortfolioFolder, PortfolioFolderTree } from '../lib/portfolio-folders.js';
import { PortfolioMenu } from './portfolio-menu.js';

/**
 * Верхняя панель журнала проектов (#559, #1283): заголовок со счётчиком,
 * кнопка «Создать», меню «Портфели», строка фильтров, счётчик внимания и настройки колонок.
 */
export function ProjectsPageHeader({
  isMobile,
  isActiveTab,
  mobileOverlayHost,
  itemsCount,
  hasNextPage,
  toolbar,
  filterDefs,
  builtinPresets,
  fields,
  folders,
  selection,
  scope,
  canCreate,
  canManageAny,
  actionRequiredActive,
  attentionCount,
  importantCount,
  onOpenCreate,
  onCreateFolder,
  onSelectFolder,
  onRenameFolder,
  onDeleteFolder,
}: {
  isMobile: boolean;
  isActiveTab: boolean;
  mobileOverlayHost?: HTMLElement | null;
  itemsCount: number;
  hasNextPage: boolean;
  toolbar: FilterWorkspaceState;
  filterDefs: FilterFieldDef<ProjectListItem>[];
  builtinPresets: FilterPreset[];
  fields: DataTableField<ProjectListItem>[];
  folders: PortfolioFolderTree;
  selection: string;
  scope: 'all' | 'mine';
  canCreate: boolean;
  canManageAny: boolean;
  actionRequiredActive: boolean;
  attentionCount: number;
  importantCount: number;
  onOpenCreate: () => void;
  onCreateFolder: (name: string) => void;
  onSelectFolder: (folderId: string) => void;
  onRenameFolder: (folder: PortfolioFolder) => void;
  onDeleteFolder: (folder: PortfolioFolder) => void;
}) {
  return (
    <div className={isMobile ? 'shrink-0' : 'flex h-14 shrink-0 items-center gap-3 px-6'}>
      {!isMobile ? (
        <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
          {ui.projects.title}
          <span className="ml-2 align-middle font-mono text-label-lg font-normal text-muted-foreground tabular-nums">
            {itemsCount}
            {hasNextPage ? '+' : ''}
          </span>
        </h1>
      ) : null}
      <ListToolbar
        className={isMobile ? 'min-w-0 flex-1' : 'min-w-0 flex-1 px-0'}
        toolbar={toolbar}
        workspace={toolbar}
        defs={filterDefs}
        builtinPresets={builtinPresets}
        // Десктоп: имя выбранной папки носит кнопка «Портфели» — чип в строке
        // фильтров не дублирует её (вердикт 13.11.2026). Телефон (#1283):
        // верхняя кнопка «Портфели» убрана, портфель выбирается внутри «Фильтров»
        // и при выборе отображается чипом сброса и счётчиком.
        hiddenChips={isMobile ? [] : ['portfolio']}
        mobileJournal
        mobileControlsTarget={mobileOverlayHost}
        mobileShowControls={isActiveTab}
        left={
          <>
            {canCreate ? (
              <Button type="button" onClick={onOpenCreate}>
                <Plus data-icon="inline-start" />
                {ui.common.create}
              </Button>
            ) : null}
            <PortfolioMenu
              tree={folders}
              selection={selection}
              canCreate={canCreate}
              canManage={canManageAny}
              allLabel={scope === 'mine' ? ui.projects.portfolioMyProjects : undefined}
              onCreate={onCreateFolder}
              onSelect={onSelectFolder}
              onRename={onRenameFolder}
              onDelete={onDeleteFolder}
            />
          </>
        }
        right={
          <>
            {!isMobile ? (
              <JournalCounterToggles
                attention={{
                  count: attentionCount,
                  active: actionRequiredActive,
                  label: ui.projects.summaryAttention,
                  tone: importantCount > 0 ? 'danger' : 'muted',
                  onToggle: () =>
                    toolbar.setFilter('actionRequired', actionRequiredActive ? undefined : 'yes'),
                }}
              />
            ) : null}
            {!isMobile ? <ViewSettings viewKey="projects.list" defs={fields} /> : null}
          </>
        }
      />
    </div>
  );
}
