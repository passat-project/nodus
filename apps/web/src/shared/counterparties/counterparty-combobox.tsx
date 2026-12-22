import { Building2, Check, Plus, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CounterpartyRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useDebouncedValue } from '../lib/use-debounced-value.js';
import { useActiveOption } from '../ui/use-active-option.js';
import { useCreateCounterparty } from './mutations.js';
import { useCounterpartyOptions, useSimilarCounterparties } from './queries.js';
import { useCanCreateCounterparties } from './use-crm-permissions.js';

type Entry =
  { kind: 'pick'; ref: CounterpartyRef; unp: string | null; similar: boolean } | { kind: 'create' };

/**
 * Выбор контрагента из справочника в едином стандарте пикеров портала
 * (как `ProjectPicker` — триггер-поле с иконкой и очисткой + поповер ровно по
 * ширине поля с поиском сверху, списком с «Похожими» по центру и созданием
 * «на лету» снизу). Серверный поиск по краткому/полному названию и УНП (250 мс),
 * клавиатура ↑/↓/Enter/Esc. Живёт в shared: потребители — корреспонденция и CRM (I6).
 */
export function CounterpartyCombobox({
  value,
  onChange,
  ariaLabel,
  className,
  placeholder = ui.counterparties.searchPlaceholder,
  id,
  invalid,
  describedBy,
  autoFocus,
  onDismiss,
}: {
  value: CounterpartyRef | null;
  onChange: (ref: CounterpartyRef | null) => void;
  ariaLabel: string;
  className?: string;
  placeholder?: string;
  id?: string;
  /** Подсветка ошибки поля (aria-invalid) и связь с текстом ошибки. */
  invalid?: boolean;
  describedBy?: string;
  /** Сразу раскрыть поповер с фокусом в поиске (инлайн-правка в карточке). */
  autoFocus?: boolean;
  /** Сохранено для совместимости вызовов; открытие теперь строго по клику или `autoFocus`. */
  openOnFocus?: boolean;
  /** Список закрыт без выбора — инлайн-правка в карточке выходит из режима редактирования. */
  onDismiss?: () => void;
}) {
  const [open, setOpen] = useState(Boolean(autoFocus));
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const query = useDebouncedValue(text.trim(), 250);
  const { data: options = [], isError, refetch } = useCounterpartyOptions(query);
  const { data: similar = [] } = useSimilarCounterparties({ name: query, unp: '' });
  const create = useCreateCounterparty();
  const canCreate = useCanCreateCounterparties();

  // Сброс поиска при закрытии — во время рендера (канон React, аудит #45).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setText('');
  }

  const q = query.toLowerCase();
  const exact =
    q !== '' &&
    options.some((c) => c.shortName.toLowerCase() === q || c.fullName.toLowerCase() === q);
  const similarOnly =
    q !== '' && !exact ? similar.filter((m) => !options.some((o) => o.id === m.id)) : [];
  // При сбое загрузки справочника отключаем быстрое создание, чтобы не плодить дубли (W14-17).
  const canCreateInline = q !== '' && !exact && canCreate && !isError;

  const entries: Entry[] = [
    ...options.map((c) => ({
      kind: 'pick' as const,
      ref: { id: c.id, name: c.shortName },
      unp: c.unp,
      similar: false,
    })),
    ...similarOnly
      .filter((m) => m.archivedAt === null)
      .map((m) => ({
        kind: 'pick' as const,
        ref: { id: m.id, name: m.shortName },
        unp: m.unp,
        similar: true,
      })),
    ...(canCreateInline ? [{ kind: 'create' as const }] : []),
  ];
  const nav = useActiveOption(entries.length, `${open}:${query}:${entries.length}`);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [nav.active]);

  function choose(ref: CounterpartyRef | null) {
    onChange(ref);
    setText('');
    setOpen(false);
  }

  // mutate + onSuccess, не mutateAsync: ошибку показывает onError мутации (#317).
  function createInline() {
    const name = text.trim();
    if (!name || create.isPending) return;
    create.mutate(
      { fullName: name, shortName: name, unp: null, address: null },
      { onSuccess: (card) => choose({ id: card.id, name: card.shortName }) },
    );
  }

  function pick(index: number) {
    const entry = entries[index];
    if (!entry) return;
    if (entry.kind === 'create') createInline();
    else choose(entry.ref);
  }

  const archivedSimilar = similarOnly.filter((m) => m.archivedAt !== null);
  const pickEntries = entries.filter(
    (e): e is Exclude<Entry, { kind: 'create' }> => e.kind === 'pick',
  );
  const createIndex = canCreateInline ? pickEntries.length : -1;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) onDismiss?.();
      }}
    >
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-expanded={open}
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors hover:bg-accent/40 dark:bg-input/30',
            invalid && 'border-destructive',
            className,
          )}
        >
          <Building2 className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span
            className={cn('min-w-0 flex-1 truncate text-left', !value && 'text-muted-foreground')}
            title={value?.name}
          >
            {value?.name ?? placeholder}
          </span>
          {value ? (
            <span
              role="button"
              tabIndex={-1}
              aria-label={`${ui.filters.reset}: ${ariaLabel}`}
              onClick={(e) => {
                e.stopPropagation();
                choose(null);
              }}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" strokeWidth={1.75} />
            </span>
          ) : null}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-[var(--radix-popover-trigger-width)] p-0"
      >
        <div className="border-b border-border p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setOpen(false);
                  onDismiss?.();
                  return;
                }
                nav.onKeyDown(e, { onPick: pick, onOpen: () => setOpen(true), enabled: open });
              }}
              placeholder={placeholder}
              aria-label={ariaLabel}
              aria-expanded={open}
              aria-autocomplete="list"
              role="combobox"
              className="h-8 pl-8 text-sm"
              autoFocus
            />
          </div>
        </div>
        <div
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="max-h-[min(18rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1.5"
        >
          {pickEntries.map((entry, index) => {
            const selected = entry.ref.id === value?.id;
            const firstSimilar = entry.similar && pickEntries.findIndex((e) => e.similar) === index;
            return (
              <div key={entry.ref.id}>
                {firstSimilar ? <SimilarTitle /> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-active={index === nav.active || undefined}
                  onClick={() => choose(entry.ref)}
                  onPointerMove={() => nav.setActive(index)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-accent',
                    index === nav.active && 'bg-accent',
                    selected && 'bg-accent/60',
                  )}
                >
                  <Building2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{entry.ref.name}</span>
                  {entry.unp ? (
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      {entry.unp}
                    </span>
                  ) : null}
                  {selected ? (
                    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} />
                  ) : null}
                </button>
              </div>
            );
          })}

          {archivedSimilar.length > 0 ? (
            <>
              {pickEntries.some((e) => e.similar) ? null : <SimilarTitle />}
              {archivedSimilar.map((m) => (
                <div
                  key={m.id}
                  title={ui.counterparties.similarArchived}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground"
                >
                  <Building2 className="size-4 shrink-0 opacity-60" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{m.shortName}</span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-label-sm text-muted-foreground">
                    {ui.counterparties.similarArchived}
                  </span>
                </div>
              ))}
            </>
          ) : null}

          {isError ? (
            <div className="flex flex-col items-center gap-1.5 px-3 py-4 text-center">
              <p className="text-xs text-muted-foreground">{ui.common.loadError}</p>
              <button
                type="button"
                onClick={() => void refetch()}
                className="text-xs font-medium text-info underline-offset-2 hover:underline"
              >
                {ui.common.retry}
              </button>
            </div>
          ) : null}

          {!isError &&
          pickEntries.length === 0 &&
          archivedSimilar.length === 0 &&
          !canCreateInline ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              {q !== '' && !exact && !canCreate
                ? ui.counterparties.noCreatePermission
                : q !== ''
                  ? ui.filters.notFound
                  : ui.counterparties.empty}
            </div>
          ) : null}
        </div>

        {canCreateInline ? (
          <div className="border-t border-border p-1.5">
            <button
              type="button"
              data-active={createIndex === nav.active || undefined}
              disabled={create.isPending}
              onClick={createInline}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50',
                createIndex === nav.active && 'bg-accent text-foreground',
              )}
            >
              <Plus className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="truncate">
                {ui.counterparties.createInline} «{text.trim()}»
              </span>
            </button>
          </div>
        ) : q !== '' &&
          !exact &&
          !canCreate &&
          (pickEntries.length > 0 || archivedSimilar.length > 0) ? (
          <div className="border-t border-border px-3 py-2 text-center text-xs text-muted-foreground">
            {ui.counterparties.noCreatePermission}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function SimilarTitle() {
  return (
    <div className="px-2 pt-2 pb-1 text-label-sm font-medium text-muted-foreground uppercase">
      {ui.counterparties.similarTitle}
    </div>
  );
}
