import type { ReactNode } from 'react';
import { BarChart3, Check, ChevronDown, FolderTree } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';

/** Порог доступной ширины рабочей зоны, ниже которого раздел «Отчёты» уходит в компактный режим (#1869). */
export const REPORTS_COMPACT_MAX_WIDTH = 960;

/** Вкладки раздела «Отчёты», доступные из компактной навигации (#1869). */
export type ReportsNavSection = 'personal' | 'shared' | 'templates' | 'access';

const REPORTS_NAV_SECTIONS: readonly { id: ReportsNavSection; label: string }[] = [
  { id: 'personal', label: ui.reports.tabs.personal },
  { id: 'shared', label: ui.reports.tabs.shared },
  { id: 'templates', label: ui.reports.tabs.templates },
  { id: 'access', label: ui.reports.tabs.access },
];

/** Короткая подпись вкладки раздела для компактной панели и шторки дерева. */
export function reportsSectionLabel(section: ReportsNavSection): string {
  return REPORTS_NAV_SECTIONS.find((item) => item.id === section)?.label ?? ui.reports.title;
}

/**
 * Компактная навигация раздела «Отчёты» на узких экранах и в мобильной оболочке (#1869):
 * кнопка «Папки и отчёты» открывает шторку с деревом, селект справа переключает
 * вкладки раздела без обрезанной полосы верхнего топбара.
 */
export function ReportsCompactBar({
  section,
  onOpenTree,
  onSelectSection,
}: {
  section: ReportsNavSection;
  /** Если не передан (например, экран «Права доступа»), вместо кнопки дерева показывается подпись раздела. */
  onOpenTree?: () => void;
  onSelectSection: (next: ReportsNavSection) => void;
}) {
  const currentLabel = reportsSectionLabel(section);
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3 print:hidden">
      {onOpenTree ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2"
          title={ui.reports.tree.treeSection}
          aria-label={ui.reports.tree.treeSection}
          onClick={onOpenTree}
        >
          <FolderTree className="size-4 shrink-0" />
          <span className="optical-center">{ui.reports.tree.treeSection}</span>
        </Button>
      ) : (
        <span className="truncate px-2 text-sm font-medium text-muted-foreground">
          {ui.reports.title}
        </span>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto h-8 gap-1.5 px-2"
            title={`${ui.reports.title}: ${currentLabel}`}
            aria-label={`${ui.reports.title}: ${currentLabel}`}
          >
            <BarChart3 className="size-4 shrink-0 text-primary" />
            <span className="optical-center">{currentLabel}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuRadioGroup
            value={section}
            onValueChange={(value) => onSelectSection(value as ReportsNavSection)}
          >
            {REPORTS_NAV_SECTIONS.map((item) => (
              <DropdownMenuRadioItem key={item.id} value={item.id}>
                {item.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * Мобильная шторка «Папки и отчёты» (#1869): переключатель вкладок раздела
 * и встроенное дерево отчётов без ресайза (по образцу `KbMobileTreeSheet`).
 */
export function ReportsCompactTreeSheet({
  open,
  onOpenChange,
  section,
  onSelectSection,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  section: ReportsNavSection;
  onSelectSection: (next: ReportsNavSection) => void;
  children: ReactNode;
}) {
  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={ui.reports.tree.treeSection}
      noBodyScroll
      className="h-[85dvh]"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <nav
          aria-label={ui.reports.title}
          className="grid shrink-0 grid-cols-2 gap-1.5 border-b border-border p-3"
        >
          {REPORTS_NAV_SECTIONS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelectSection(item.id)}
                className={cn(
                  'flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-sm font-medium transition-colors active:bg-accent',
                  active
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-border bg-card text-foreground hover:bg-accent/60',
                )}
              >
                {active ? <Check className="size-3.5 shrink-0" /> : null}
                <span className="optical-center whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </AdaptiveSheet>
  );
}
