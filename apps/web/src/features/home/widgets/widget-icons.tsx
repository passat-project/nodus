import {
  BarChart3,
  BookOpen,
  Building2,
  Calendar,
  Clock,
  FileText,
  Flame,
  FolderOpen,
  Link2,
  ListTodo,
  Mail,
  Shield,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ChartTone, WidgetIcon } from '@nodus/contracts';

/** Словарь иконок виджетов и быстрых ссылок Главной (#1201). */
export const WIDGET_ICON_MAP: Record<WidgetIcon, LucideIcon> = {
  users: Users,
  folder: FolderOpen,
  tasks: ListTodo,
  mail: Mail,
  clock: Clock,
  flame: Flame,
  chart: BarChart3,
  file: FileText,
  link: Link2,
  calendar: Calendar,
  building: Building2,
  sparkles: Sparkles,
  shield: Shield,
  book: BookOpen,
};

/** CSS-переменная цвета из colorblind-safe палитры `--chart-1..6`. */
export function chartToneVar(tone: ChartTone): string {
  return `var(--${tone})`;
}

/** Все 6 слотов палитры графиков для многосерийных / кольцевых диаграмм. */
export const CHART_PALETTE_VARS: readonly string[] = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
];

/** Проверка: внутренняя ссылка портала (`/tasks`) или внешний URL (`http(s)://`). */
export function isInternalPortalPath(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//');
}
