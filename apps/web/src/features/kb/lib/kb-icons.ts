import {
  BookOpen,
  Briefcase,
  Building2,
  Compass,
  Cpu,
  FileText,
  FolderKanban,
  GraduationCap,
  Layers,
  ShieldCheck,
  Sparkles,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { KbSpaceIcon } from '@nodus/contracts';

/**
 * Соответствие закрытого каталога иконок баз знаний `KB_SPACE_ICONS` компонентам Lucide (#1208).
 */
export const KB_ICON_MAP: Record<KbSpaceIcon, LucideIcon> = {
  'book-open': BookOpen,
  compass: Compass,
  layers: Layers,
  'shield-check': ShieldCheck,
  'building-2': Building2,
  'folder-kanban': FolderKanban,
  wrench: Wrench,
  'file-text': FileText,
  'graduation-cap': GraduationCap,
  sparkles: Sparkles,
  briefcase: Briefcase,
  cpu: Cpu,
};

/** Возвращает иконку Lucide для указанного ключа значка базы знаний. */
export function kbSpaceIconComponent(icon: KbSpaceIcon): LucideIcon {
  return KB_ICON_MAP[icon] ?? BookOpen;
}

/**
 * Возвращает CSS-выражение цвета акцента базы знаний из категориальной палитры
 * темы «Инструмент» (`--chart-1..6`, без хардкода hex/rgb).
 */
export function kbSpaceToneColor(tone: number): string {
  const clamped = Math.max(1, Math.min(6, Math.round(tone)));
  return `var(--chart-${clamped})`;
}
