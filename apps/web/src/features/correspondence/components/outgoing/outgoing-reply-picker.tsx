import { useEffect, useState } from 'react';
import { Loader2, Lock, Search, X } from 'lucide-react';
import type { CounterpartyRef, LetterListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@nodus/ui/components/sheet';
import { cn } from '@nodus/ui/lib/utils';

import { letterRows, useLettersInfinite } from '../../../../shared/api/letters-list.js';
import { useDebouncedValue } from '../../../../shared/lib/use-debounced-value.js';
import { StageChip } from '../../../../shared/ui/stage-chip.js';
import { formatIsoDate } from '../../lib/letter-format.js';

const t = ui.letters.outgoing;

/** Данные выбранного входящего письма для поля «В ответ на» и автоподстановки реквизитов. */
export interface PickedReplyLetter {
  id: string;
  regNumber: string | null;
  subject: string | null;
  confidential: boolean;
  counterparty: CounterpartyRef | null;
  projectId: string | null;
}

/**
 * Боковая выезжающая панель выбора входящего письма «В ответ на» (#464):
 * рассчитана на тысячи писем (50–100 в день) — живой серверный поиск,
 * быстрые фильтры «Не отвечено» / «Тот же корреспондент» / «Тот же проект»,
 * строгий фильтр только по зарегистрированным входящим и постраничная подгрузка.
 */
export function OutgoingReplyPicker({
  open,
  onOpenChange,
  counterpartyId,
  projectId,
  selectedId,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  counterpartyId?: string | null;
  projectId?: string | null;
  selectedId?: string | null;
  onPick: (letter: PickedReplyLetter) => void;
}) {
  const [query, setQuery] = useState('');
  const [onlyUnanswered, setOnlyUnanswered] = useState(true);
  const [onlyCounterparty, setOnlyCounterparty] = useState(Boolean(counterpartyId));
  const [onlyProject, setOnlyProject] = useState(Boolean(projectId));

  // При каждом открытии синхронизируем быстрые фильтры с текущими полями формы.
  useEffect(() => {
    if (!open) return;
    setOnlyCounterparty(Boolean(counterpartyId));
    setOnlyProject(Boolean(projectId));
  }, [open, counterpartyId, projectId]);

  const search = useDebouncedValue(query.trim(), 250);
  const letters = useLettersInfinite(
    'incoming',
    {
      search: search || undefined,
      preset: onlyUnanswered ? 'unanswered' : undefined,
      counterpartyId: onlyCounterparty && counterpartyId ? counterpartyId : undefined,
      projectId: onlyProject && projectId ? projectId : undefined,
    },
    { enabled: open },
  );
  const items = letterRows(letters.data).filter((item) => item.regNumber !== null);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full max-w-[540px] flex-col gap-3 p-5 sm:max-w-[540px]"
      >
        <SheetHeader className="shrink-0 p-0">
          <SheetTitle>{t.replyPickerTitle}</SheetTitle>
          <SheetDescription className="sr-only">{t.replyPickerSearch}</SheetDescription>
        </SheetHeader>

        <div className="relative shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.replyPickerSearch}
            className="h-9 pr-8 pl-9 text-sm"
          />
          {query ? (
            <button
              type="button"
              aria-label={ui.common.close}
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <FilterChip
            active={onlyUnanswered}
            label={t.replyPickerOnlyUnanswered}
            onToggle={() => setOnlyUnanswered((v) => !v)}
          />
          {counterpartyId ? (
            <FilterChip
              active={onlyCounterparty}
              label={t.replyPickerOnlyCounterparty}
              onToggle={() => setOnlyCounterparty((v) => !v)}
            />
          ) : null}
          {projectId ? (
            <FilterChip
              active={onlyProject}
              label={t.replyPickerOnlyProject}
              onToggle={() => setOnlyProject((v) => !v)}
            />
          ) : null}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
          {letters.isLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : items.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
          ) : (
            <>
              {items.map((item) => (
                <ReplyLetterCard
                  key={item.id}
                  letter={item}
                  selected={item.id === selectedId}
                  onSelect={() => {
                    onPick({
                      id: item.id,
                      regNumber: item.regNumber,
                      subject: item.subject,
                      confidential: item.confidential,
                      counterparty: item.counterparty,
                      projectId: item.project?.id ?? null,
                    });
                    onOpenChange(false);
                  }}
                />
              ))}
              {letters.hasNextPage ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={letters.isFetchingNextPage}
                  onClick={() => void letters.fetchNextPage()}
                  className="mt-1 self-center"
                >
                  {letters.isFetchingNextPage ? (
                    <Loader2 className="size-3.5 animate-spin" data-icon="inline-start" />
                  ) : null}
                  {t.replyPickerLoadMore}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Чип-переключатель быстрого фильтра в панели выбора письма. */
function FilterChip({
  active,
  label,
  onToggle,
}: {
  active: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onToggle}
      className={cn(
        'inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
        active
          ? 'border-primary/40 bg-primary/10 text-primary'
          : 'border-border bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      {label}
    </button>
  );
}

/** Карточка входящего письма в боковой панели выбора «В ответ на». */
function ReplyLetterCard({
  letter,
  selected,
  onSelect,
}: {
  letter: LetterListItem;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent/60',
        selected ? 'border-primary/50 bg-primary/5' : 'border-border/70 bg-transparent',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-medium text-foreground tabular-nums">
          {letter.confidential ? <Lock className="size-3 shrink-0 text-muted-foreground" /> : null}
          <span>{letter.regNumber ?? ui.letters.noNumber}</span>
          {letter.regDate ? (
            <span className="font-normal text-muted-foreground">
              · {formatIsoDate(letter.regDate)}
            </span>
          ) : null}
        </span>
        <StageChip name={letter.stage.name} color={letter.stage.color} />
      </div>
      <span className="line-clamp-2 text-sm font-medium text-foreground">
        {letter.subject ?? ui.letters.noSubject}
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {letter.counterparty ? <span className="truncate">{letter.counterparty.name}</span> : null}
        {letter.project ? (
          <span className="truncate">
            · {letter.project.code ? `${letter.project.code} ` : ''}
            {letter.project.name}
          </span>
        ) : null}
        {letter.theirNumber ? (
          <span className="font-mono tabular-nums">· № {letter.theirNumber}</span>
        ) : null}
      </div>
    </button>
  );
}
