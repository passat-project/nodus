import {
  AlignLeft,
  Calendar,
  Hash,
  ListFilter,
  Paperclip,
  Plus,
  SquareCheck,
  Type,
  Users,
  type LucideIcon,
} from 'lucide-react';

import type { PreviewKind } from './builder-host.js';

/** Значок строки палитры — вид контрола, который поле даст в окне (#496). */
const PREVIEW_ICON: Record<PreviewKind, LucideIcon> = {
  input: Type,
  text: AlignLeft,
  select: ListFilter,
  people: Users,
  date: Calendar,
  number: Hash,
  toggle: SquareCheck,
  file: Paperclip,
};

/** Строка палитры (ревизия 27.11): значок контрола, название и тихий «+» справа; клик добавляет поле в конец окна. */
export function PaletteRow({
  preview,
  label,
  title,
  disabled,
  onClick,
}: {
  preview: PreviewKind;
  label: string;
  title?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const Icon = PREVIEW_ICON[preview] ?? Type;
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-secondary-foreground transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <Plus className="size-[0.8rem] shrink-0 text-muted-foreground" strokeWidth={2} aria-hidden />
    </button>
  );
}
