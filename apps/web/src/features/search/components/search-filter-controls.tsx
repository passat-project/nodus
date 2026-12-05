import type { ReactNode } from 'react';
import { BookOpen, Check, FolderKanban } from 'lucide-react';
import type { KbSpaceSummary } from '@nodus/contracts';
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

/** Компактная кнопка-опция в сетке фильтров периода и сортировки. */
export function ChipButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'truncate rounded-lg border px-2 py-1 text-center text-[12px] transition-colors',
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
export function CheckBoxMark({ checked, small = false }: { checked: boolean; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        small ? 'size-3.5' : 'size-4',
        checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card',
      )}
    >
      {checked ? <Check className={small ? 'size-2.5' : 'size-3'} strokeWidth={2.5} /> : null}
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
        'flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 text-left text-[13px] transition-colors',
        checked ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
        !checked && empty ? 'text-muted-foreground' : 'text-foreground',
      )}
    >
      <CheckBoxMark checked={checked} />
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{searchTypeLabel(type)}</span>
      {count !== undefined ? (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {count}
        </span>
      ) : null}
    </button>
  );
}

/** Вложенный список доступных Баз знаний (`spaceIds`) с чекбоксами (#1253). */
export function KbSpacesChecklist({
  spaces,
  selectedIds,
  onToggle,
}: {
  spaces: readonly KbSpaceSummary[];
  selectedIds: readonly string[];
  onToggle: (spaceId: string) => void;
}) {
  return (
    <div
      data-testid="search-kb-spaces-list"
      className="mt-0.5 ml-3 flex max-h-[156px] flex-col gap-0.5 overflow-y-auto border-l border-border/70 pl-2"
    >
      {spaces.map((space) => {
        const checked = selectedIds.includes(space.id);
        const SpaceIcon = space.kind === 'project' ? FolderKanban : BookOpen;
        return (
          <button
            key={space.id}
            type="button"
            role="checkbox"
            aria-checked={checked}
            onClick={() => onToggle(space.id)}
            title={space.name}
            className={cn(
              'flex h-6 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] transition-colors',
              checked
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
            )}
          >
            <CheckBoxMark checked={checked} small />
            <SpaceIcon className="size-3 shrink-0 opacity-75" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{space.name}</span>
          </button>
        );
      })}
    </div>
  );
}
