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

/** Словарь иконок виджетов и отчётов (безопасный закрытый реестр, #1201, #1466). */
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

/**
 * Проверка: безопасная внутренняя ссылка портала (`/tasks`, `/projects?cards=...`)
 * без protocol-relative `//`, обратных слэшей и управляющих символов.
 */
export function isInternalPortalPath(url: string): boolean {
  // eslint-disable-next-line no-control-regex -- защита от управляющих символов в URL
  if (/[\u0000-\u001f\u007f]/.test(url)) return false;
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) return false;
  try {
    return new URL(url, 'https://portal.invalid').origin === 'https://portal.invalid';
  } catch {
    return false;
  }
}

/** Клиентская defence-in-depth проверка внешнего URL перед `window.open` (`http:` / `https:`). */
export function isSafeExternalHttpUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex -- защита от управляющих символов в URL
  if (/[\u0000-\u001f\u007f]/.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
