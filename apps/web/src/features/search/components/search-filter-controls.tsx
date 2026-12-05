import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';

/** Секция левой панели фильтров с компактным uppercase-заголовком. */
export function RailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="px-2 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * Кнопка-опция фильтров периода и сортировки (#1259): без `truncate` — подписи
 * контролов всегда читаются целиком (правило №10 `nodus-ui-style`).
 */
export function ChipButton({
  active,
  align = 'center',
  onClick,
  children,
}: {
  active: boolean;
  /** Выравнивание текста: `center` для сетки периодов, `left` для полноширинной сортировки. */
  align?: 'center' | 'left';
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'w-full rounded-lg border px-2 py-1 text-[12px] leading-4 whitespace-nowrap transition-colors',
        align === 'left' ? 'text-left' : 'text-center',
        active
          ? 'border-primary/40 bg-primary/10 font-medium text-primary'
          : 'border-transparent bg-transparent text-foreground/85 hover:bg-accent/60',
      )}
    >
      {children}
    </button>
  );
}

/** Визуальная галочка чекбокса на токенах `--primary` / `--input`. */
export function CheckBoxMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card',
      )}
    >
      {checked ? <Check className="size-3" strokeWidth={2.5} /> : null}
    </span>
  );
}

/** Строка источника с ARIA-чекбоксом (`role="checkbox"`), иконкой и фасетом. */
export function SourceCheckbox({
  type,
  checked,
  count,
  empty,
  onToggle,
}: {
  type: Parameters<typeof searchTypeLabel>[0];
  checked: boolean;
  count: number | undefined;
  empty: boolean;
  onToggle: () => void;
}) {
  const Icon = searchTypeIcon(type);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className={cn(
        'flex h-7 w-full items-center gap-1.5 rounded-lg px-2 text-left text-[13px] transition-colors',
        checked ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
        !checked && empty ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      <CheckBoxMark checked={checked} />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex-1 whitespace-nowrap">{searchTypeLabel(type)}</span>
      {count !== undefined ? (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}
