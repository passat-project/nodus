import { useEffect, useState } from 'react';
import { Filter, Loader2, Lock, Search, X } from 'lucide-react';
import type { CounterpartyRef, LetterListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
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
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { StageChip } from '../../../../shared/ui/stage-chip.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import {
  countReplyPickerFilters,
  OutgoingReplyFilters,
  type ReplyPickerFiltersState,
} from './outgoing-reply-filters.js';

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
 * рассчитана на тысячи писем — живой серверный поиск, иконка-воронка справа
 * в строке поиска с раскрывающимся блоком системных фильтров (без ответа,
 * корреспондент, проект, дата регистрации), строгий фильтр только по
 * зарегистрированным входящим и постраничная подгрузка.
 */
export function OutgoingReplyPicker({
  open,
  onOpenChange,
  counterparty,
  projectId,
  selectedId,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Корреспондент из формы создания — предзаполняет фильтр при открытии. */
  counterparty?: CounterpartyRef | null;
  /** Проект из формы создания — предзаполняет фильтр при открытии. */
  projectId?: string | null;
  selectedId?: string | null;
  onPick: (letter: PickedReplyLetter) => void;
}) {
  const isMobile = useIsMobile();
  const [query, setQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [resetEpoch, setResetEpoch] = useState(0);
  const [filters, setFilters] = useState<ReplyPickerFiltersState>(() => ({
    onlyUnanswered: true,
    counterparty: counterparty ?? null,
    projectId: projectId ?? null,
    regDateFrom: null,
    regDateTo: null,
  }));

  // При открытии подхватываем выбранного корреспондента и проект из формы.
  useEffect(() => {
    if (!open) return;
    setFilters((prev) => ({
      ...prev,
      counterparty: counterparty ?? null,
      projectId: projectId ?? null,
    }));
  }, [open, counterparty, projectId]);

  const activeFilters = countReplyPickerFilters(filters);
  const search = useDebouncedValue(query.trim(), 250);
  const letters = useLettersInfinite(
    'incoming',
    {
      search: search || undefined,
      preset: filters.onlyUnanswered ? 'unanswered' : undefined,
      counterpartyId: filters.counterparty?.id ?? undefined,
      projectId: filters.projectId ?? undefined,
      regDateFrom: filters.regDateFrom ?? undefined,
      regDateTo: filters.regDateTo ?? undefined,
    },
    { enabled: open },
  );
  const items = letterRows(letters.data).filter((item) => item.regNumber !== null);

  function patchFilters(patch: Partial<ReplyPickerFiltersState>) {
    setFilters((prev) => ({ ...prev, ...patch }));
  }

  function resetFilters() {
    setFilters({
      onlyUnanswered: false,
      counterparty: null,
      projectId: null,
      regDateFrom: null,
      regDateTo: null,
    });
    setResetEpoch((n) => n + 1);
  }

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

        <div className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-input bg-transparent pr-1 pl-2.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 md:h-9 md:min-h-0 dark:bg-input/30">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus={!isMobile}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.replyPickerSearch}
            className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
          />
          {query ? (
            <button
              type="button"
              data-compact-btn=""
              aria-label={ui.common.close}
              onClick={() => setQuery('')}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:size-6"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            data-compact-btn=""
            aria-label={t.replyPickerFilters}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((v) => !v)}
            className={cn(
              'inline-flex h-8 min-w-8 shrink-0 items-center justify-center rounded-md px-1.5 transition-colors md:h-7 md:min-w-7',
              filtersOpen || activeFilters > 0
                ? 'bg-primary/10 text-primary hover:bg-primary/15'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <span className="inline-flex translate-y-px items-end">
              <Filter className="size-3.5" />
              {activeFilters > 0 ? (
                <span className="-ml-0.5 translate-y-[1.5px] text-[9px] leading-none font-semibold tabular-nums">
                  {activeFilters}
                </span>
              ) : null}
            </span>
          </button>
        </div>

        {filtersOpen ? (
          <OutgoingReplyFilters
            value={filters}
            resetEpoch={resetEpoch}
            onChange={patchFilters}
            onReset={resetFilters}
          />
        ) : null}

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
