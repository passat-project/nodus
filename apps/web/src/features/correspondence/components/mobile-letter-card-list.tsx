import { useRef } from 'react';
import { Lock, Paperclip } from 'lucide-react';
import { ui, type LetterBox, type LetterListItem } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { formatIsoDate } from '../../../shared/custom-fields/value-format.js';
import { formatDateTimeShort } from '../../../shared/lib/format.js';
import { StageChip } from '../../../shared/ui/stage-chip.js';
import {
  RequiresActionDot,
  ResponseDeadline,
  UnreadChatDot,
} from '../../../shared/views/letter-table-cells.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';

export interface MobileLetterCardListProps {
  /** Журнал писем (`new`, `incoming`, `outgoing`). */
  box: LetterBox;
  /** Список писем. */
  letters: readonly LetterListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Есть ли следующая страница. */
  hasNextPage?: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage?: boolean;
  /** Догрузка следующей страницы. */
  onLoadMore: () => void;
  /** Открытие карточки письма. */
  onOpenLetter: (letterId: string) => void;
  /** Заголовок пустого состояния (при активных фильтрах). */
  emptyTitle: string;
}

/**
 * Одноколоночный мобильный список карточек писем (`< 768px`, #1283):
 * рег. номер и дата (или дата получения в очереди «Новые»), цветная стадия,
 * тема до 2 строк с маркерами непрочитанного/требует действия/конфиденциальности,
 * корреспондент/отправитель, срок ответа и количество вложений.
 */
export function MobileLetterCardList({
  box,
  letters,
  isLoading,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onOpenLetter,
  emptyTitle,
}: MobileLetterCardListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const fresh = box === 'new';

  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (letters.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <p className="text-center text-sm text-muted-foreground">{emptyTitle}</p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-3 pt-2.5 pb-24">
      <div className="flex flex-col gap-2.5">
        {letters.map((letter) => {
          const unread = fresh && !letter.viewed;
          const needsAction = !fresh && Boolean(letter.requiresMyAction);
          const counterpartyLabel =
            letter.counterparty?.name ??
            (letter.source === 'mail'
              ? (letter.mailFromName ?? letter.mailFromAddress ?? ui.letters.pipeline.senderManual)
              : ui.letters.pipeline.senderManual);

          return (
            <button
              key={letter.id}
              type="button"
              onClick={() => onOpenLetter(letter.id)}
              className="flex w-full flex-col gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
            >
              {/* Верхняя строка: номер + дата и стадия */}
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums">
                  {!fresh ? (
                    <span className="truncate text-foreground">
                      {letter.regNumber ?? ui.letters.noNumber}
                    </span>
                  ) : null}
                  {!fresh && letter.regDate ? (
                    <span className="shrink-0">{formatIsoDate(letter.regDate)}</span>
                  ) : (
                    <span className="shrink-0">{formatDateTimeShort(letter.receivedAt)}</span>
                  )}
                </div>
                {!fresh ? (
                  <StageChip name={letter.stage.name} color={letter.stage.color} />
                ) : unread ? (
                  <span
                    title={ui.letters.list.unreadDot}
                    className="size-2 shrink-0 rounded-full bg-info"
                  />
                ) : null}
              </div>

              {/* Тема письма (до 2 строк) */}
              <p
                className={cn(
                  'line-clamp-2 text-sm leading-snug wrap-anywhere',
                  letter.subject
                    ? unread || needsAction
                      ? 'font-semibold text-foreground'
                      : 'font-medium text-foreground'
                    : 'text-muted-foreground',
                )}
              >
                {needsAction ? <RequiresActionDot /> : null}
                {letter.confidential ? (
                  <Lock
                    aria-label={ui.letters.confidential.badge}
                    className="mr-1 inline size-3.5 align-middle text-muted-foreground"
                  />
                ) : null}
                {letter.subject ?? ui.letters.noSubject}
                {letter.hasUnreadChat ? <UnreadChatDot /> : null}
              </p>

              {/* Нижняя строка: корреспондент/отправитель, срок ответа и вложения */}
              <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {counterpartyLabel}
                </span>

                <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
                  {!fresh && box !== 'outgoing' && letter.responseDeadline ? (
                    <ResponseDeadline
                      deadline={letter.responseDeadline}
                      state={letter.stage.systemState}
                    />
                  ) : null}
                  {letter.attachmentCount > 0 ? (
                    <span
                      className="inline-flex items-center gap-1 font-mono"
                      aria-label={ui.letters.fields.files}
                    >
                      <Paperclip className="size-3.5" strokeWidth={1.75} />
                      {letter.attachmentCount}
                    </span>
                  ) : null}
                </div>
              </div>
            </button>
          );
        })}
      </div>
      <div ref={sentinelRef} className="h-4 w-full" aria-hidden />
      {isFetchingNextPage ? (
        <div className="py-2 text-center text-xs text-muted-foreground">{ui.common.loading}</div>
      ) : null}
    </div>
  );
}
