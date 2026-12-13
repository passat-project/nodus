import {
  BarChart3,
  Cake,
  CalendarDays,
  CalendarOff,
  FileText,
  Gauge,
  Grid3x3,
  Image as ImageIcon,
  Megaphone,
  Newspaper,
  Table2,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import { ui, type DashboardWidgetKind } from '@nodus/contracts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

interface CatalogItem {
  kind: DashboardWidgetKind;
  icon: LucideIcon;
  group: 'bi' | 'content' | 'company';
}

const CATALOG_ITEMS: readonly CatalogItem[] = [
  { kind: 'kpi', icon: Gauge, group: 'bi' },
  { kind: 'chart', icon: BarChart3, group: 'bi' },
  { kind: 'pivot', icon: Grid3x3, group: 'bi' },
  { kind: 'table', icon: Table2, group: 'bi' },
  { kind: 'leaderboard', icon: Trophy, group: 'bi' },
  { kind: 'media', icon: ImageIcon, group: 'content' },
  { kind: 'markdown', icon: FileText, group: 'content' },
  { kind: 'banner', icon: Megaphone, group: 'content' },
  { kind: 'news_feed', icon: Newspaper, group: 'company' },
  { kind: 'absences_today', icon: CalendarOff, group: 'company' },
  { kind: 'calendar_today', icon: CalendarDays, group: 'company' },
  { kind: 'birthdays', icon: Cake, group: 'company' },
];

interface WidgetCatalogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (kind: DashboardWidgetKind) => void;
  /** Скрывать корпоративные ленты в проектном контексте, чтобы не смешивать уровни. */
  allowCompanyWidgets?: boolean;
  allowCalendar?: boolean;
}

/**
 * Диалог каталога виджетов (#1201, #1466): виды виджетов (BI-аналитика,
 * медиа/контент, корпоративные блоки). Фиксированная высота исключает скачки окна.
 */
export function WidgetCatalogDialog({
  open,
  onOpenChange,
  onPick,
  allowCompanyWidgets = true,
  allowCalendar = false,
}: WidgetCatalogDialogProps) {
  const biItems = CATALOG_ITEMS.filter((i) => i.group === 'bi');
  const contentItems = CATALOG_ITEMS.filter((i) => i.group === 'content');
  const companyItems = allowCompanyWidgets
    ? CATALOG_ITEMS.filter(
        (i) => i.group === 'company' && (allowCalendar || i.kind !== 'calendar_today'),
      )
    : [];

  const renderGroup = (title: string, items: readonly CatalogItem[]) => {
    if (items.length === 0) return null;
    return (
      <section className="space-y-2.5">
        <h3 className="text-label font-semibold tracking-[0.08em] uppercase text-muted-foreground">
          {title}
        </h3>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {items.map((item) => {
            const Icon = item.icon;
            const copy = ui.home.dashboard.catalog.kinds[item.kind];
            return (
              <button
                key={item.kind}
                type="button"
                onClick={() => {
                  onPick(item.kind);
                  onOpenChange(false);
                }}
                className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3.5 text-left transition-colors hover:border-input hover:bg-accent/60"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-primary">
                  <Icon className="size-4" strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-foreground">{copy.name}</span>
                  <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                    {copy.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(82vh,640px)] flex-col gap-4 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{ui.home.dashboard.catalog.title}</DialogTitle>
          <DialogDescription>{ui.home.dashboard.catalog.subtitle}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
          {renderGroup(ui.home.dashboard.catalog.groupBi, biItems)}
          {renderGroup(ui.home.dashboard.catalog.groupContent, contentItems)}
          {renderGroup(ui.home.dashboard.catalog.groupCompany, companyItems)}
        </div>
      </DialogContent>
    </Dialog>
  );
}
