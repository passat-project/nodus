import { Archive, MoreHorizontal, RotateCcw } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/** Вкладка редактора настроек типа ресурса. */
export type TypeEditorTab = 'rules' | 'form' | 'access';

/** Верхняя полоса редактора типа ресурса: название, вкладки и действия сохранения/архивации. */
export function ResourceTypeEditorHeader({
  activeType,
  activeTab,
  isArchived,
  canSave,
  isSaving,
  isRestoring,
  onSelectTab,
  onSave,
  onArchive,
  onRestore,
}: {
  activeType: ResourceType;
  activeTab: TypeEditorTab;
  isArchived: boolean;
  canSave: boolean;
  isSaving: boolean;
  isRestoring: boolean;
  onSelectTab: (tab: TypeEditorTab) => void;
  onSave: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const t = ui.calendar.admin;
  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
        <div className="flex min-w-0 items-center gap-4">
          <h2 className="shrink-0 text-base font-semibold text-foreground">{activeType.name}</h2>
          <nav className="flex items-center gap-1" aria-label={t.title}>
            {(['rules', 'form', 'access'] as const).map((tabKey) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => onSelectTab(tabKey)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-sm whitespace-nowrap transition-colors',
                  activeTab === tabKey
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                {t.tabs[tabKey]}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isArchived ? (
            <Button
              type="button"
              variant="ghost"
              size="default"
              disabled={isRestoring}
              onClick={onRestore}
            >
              <RotateCcw className="size-4" />
              <span>{t.restoreType}</span>
            </Button>
          ) : (
            <>
              {activeType.code !== 'meeting_rooms' ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={ui.common.rowMenu}
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto min-w-48">
                    <DropdownMenuItem onClick={onArchive}>
                      <Archive className="size-4" />
                      <span>{t.archiveType}</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              <Button type="button" size="default" disabled={!canSave || isSaving} onClick={onSave}>
                {ui.common.save}
              </Button>
            </>
          )}
        </div>
      </div>

      {isArchived ? (
        <div className="flex items-center border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          {t.archivedBanner}
        </div>
      ) : null}
    </>
  );
}
