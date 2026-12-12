import {
  BookMarked,
  BookOpen,
  History,
  Info,
  ListTodo,
  ListTree,
  MessageSquare,
  MessagesSquare,
  Plus,
  Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import type { SavedView } from '@nodus/contracts';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import { listsStrings } from '@nodus/contracts';
import {
  PROJECT_TAB_IDS,
  isProjectViewTabId,
  savedViewIdOfTab,
  type ProjectTabId,
} from '../lib/project-tabs.js';

const TAB_META: Record<ProjectTabId, { label: string; icon: LucideIcon }> = {
  structure: { label: ui.projects.tabStructure, icon: ListTree },
  tasks: { label: ui.projects.tabTasks, icon: ListTodo },
  about: { label: ui.projects.tabAbout, icon: Info },
  kb: { label: ui.projects.tabKb, icon: BookOpen },
  chat: { label: ui.projects.tabChat, icon: MessageSquare },
  channel: { label: ui.projects.tabChannel, icon: MessagesSquare },
  members: { label: ui.projects.tabMembers, icon: Users },
  history: { label: ui.projects.tabHistory, icon: History },
};

/** Реестр вкладок проекта в системном порядке (#735): «О проекте» — обычная
 *  вкладка после «Задач». */
export const PROJECT_TAB_DEFS: CardTabDef[] = PROJECT_TAB_IDS.map((id) => {
  const Icon = TAB_META[id].icon;
  return {
    id,
    label: TAB_META[id].label,
    icon: <Icon className="size-3.5 shrink-0 opacity-80" strokeWidth={1.75} />,
  };
});

/** Динамические вкладки-списки проекта (#435): сохранённые настройки рамки —
 *  строка полосы вкладок той же грамматики (иконка закладки), после «Задач». */
export function projectViewTabDefs(views: readonly SavedView[]): CardTabDef[] {
  return views.map((view) => ({
    id: `view:${view.id}`,
    label: view.name,
    icon: <BookMarked className="size-3.5 shrink-0 opacity-80" strokeWidth={1.75} aria-hidden />,
  }));
}

/** «+» области вкладок (#1076): у КАЖДОЙ области свой «+». Галочка —
 *  «вкладка в этой области»: снять — скрыть, поставить — показать здесь (из
 *  соседней области вкладка переезжает, рядом подписано, где она сейчас).
 *  Последнюю вкладку области снять или забрать нельзя — область не остаётся
 *  пустой. «Новый список» появляется в области, чей «+» нажат. */
export function ProjectTabsTrailing({
  groupTabs,
  sideOf,
  canToggle,
  viewTabs,
  availableIds = PROJECT_TAB_IDS,
  onToggle,
  onAddList,
  onAddRegistry,
  onAddReport,
}: {
  /** Вкладки ЭТОЙ области — у них галочка. */
  groupTabs: readonly string[];
  /** Где вкладка сейчас, если в соседней области (подпись «слева/справа»). */
  sideOf: (tabId: string) => string | null;
  canToggle: (tabId: string) => boolean;
  viewTabs: readonly SavedView[];
  /** Доступные системные вкладки (исключает `kb`, если модуль БЗ выключен, #1208). */
  availableIds?: readonly ProjectTabId[];
  onToggle: (id: string) => void;
  onAddList: () => void;
  /** Добавить личную вкладку-реестр в рамке проекта (#637). */
  onAddRegistry?: () => void;
  /** Подключить шаблон отчёта в рамке проекта (#1466). */
  onAddReport?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={ui.projects.tabsManage}
          title={ui.projects.tabsManage}
          className="text-muted-foreground hover:bg-accent"
        >
          <Plus className="size-4" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuItem onSelect={onAddList}>{ui.lists.tabs.addList}</DropdownMenuItem>
        {onAddRegistry ? (
          <DropdownMenuItem onSelect={onAddRegistry}>
            {ui.cardSourceTabs.addRegistryTab}
          </DropdownMenuItem>
        ) : null}
        {onAddReport ? (
          <DropdownMenuItem onSelect={onAddReport}>
            {ui.cardSourceTabs.addReportTab}
          </DropdownMenuItem>
        ) : null}
        {viewTabs.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{listsStrings.panel.savedViews}</DropdownMenuLabel>
            <DropdownMenuGroup>
              {viewTabs.map((view) => {
                const tabId = `view:${view.id}`;
                const side = sideOf(tabId);
                return (
                  <DropdownMenuCheckboxItem
                    key={view.id}
                    checked={groupTabs.includes(tabId)}
                    disabled={!canToggle(tabId)}
                    onCheckedChange={() => onToggle(tabId)}
                    onSelect={(event) => event.preventDefault()}
                  >
                    <span className="min-w-0 truncate" title={view.name}>
                      {view.name}
                      <span className="ml-1.5 text-muted-foreground">
                        {listsStrings.listEntityLabels[view.entity]}
                        {side ? ` · ${side}` : ''}
                      </span>
                    </span>
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        {availableIds.map((id) => {
          const side = sideOf(id);
          return (
            <DropdownMenuCheckboxItem
              key={id}
              checked={groupTabs.includes(id)}
              disabled={!canToggle(id)}
              onCheckedChange={() => onToggle(id)}
              onSelect={(event) => event.preventDefault()}
            >
              {TAB_META[id].label}
              {side ? <span className="ml-1.5 text-muted-foreground">· {side}</span> : null}
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { isProjectViewTabId, savedViewIdOfTab };
