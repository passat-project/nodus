import type { PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Check } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

import { PollVoterFaces } from './poll-voter-faces.js';

/**
 * Строка результата опроса по канону Telegram (#1359): только просмотр
 * (переголосование — через «⋯» или ПКМ → «Отменить голос»).
 *
 * Раскладка 2×2:
 * - левая колонка фиксированной ширины `2.1rem` (`42px`) выровнена по ПРАВОМУ
 *   краю: в строке 1 — процент `tabular-nums` напротив текста, в строке 2 —
 *   компактный маркер `14×14px` строго напротив полоски прогресса ТОЛЬКО у
 *   выбранных пользователем вариантов (у остальных пусто);
 * - правая колонка: текст варианта + при `votes > 0` число и мини-аватары
 *   (нули справа не рисуются), на длинных строках счётчик переносится аккуратно
 *   над полоской; снизу — тонкая 4px полоска прогресса с точкой-маркером при 0%.
 */
export function PollOptionResult({
  option,
  percent,
  multiple,
  anonymous,
  mine,
}: {
  option: PollView['options'][number];
  percent: number;
  multiple: boolean;
  anonymous: boolean;
  /** Свой пузырь (`bubble-out`) vs чужой (`bubble-in`) — для точного акцента. */
  mine: boolean;
}) {
  const accentText = mine ? 'text-bubble-out-accent' : 'text-info';
  const fillBg = mine ? 'bg-bubble-out-accent' : 'bg-primary';
  const checkFg = mine ? 'text-bubble-out' : 'text-primary-foreground';
  const ringClass = mine ? 'ring-bubble-out' : 'ring-bubble-in';
  const barWidth = percent > 0 ? `${percent}%` : '4px';

  return (
    <div
      role="listitem"
      className="grid w-full grid-cols-[2.1rem_minmax(0,1fr)] gap-x-2.5 gap-y-[3px] py-1 text-left text-sm"
    >
      <span
        className={cn(
          'self-start text-right text-[13px] leading-snug font-semibold tabular-nums',
          option.mine ? 'text-current' : 'text-current/85',
        )}
      >
        {percent}%
      </span>

      <span className="flex min-w-0 flex-wrap items-center gap-y-1 leading-snug">
        <span className="min-w-0 wrap-break-word">{option.text}</span>
        {option.votes > 0 ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 pl-2">
            <span
              className={cn('font-mono text-xs tabular-nums', accentText)}
              title={ui.chat.poll.votes(option.votes)}
            >
              {option.votes}
            </span>
            {!anonymous && option.sampleVoters.length > 0 ? (
              <PollVoterFaces users={option.sampleVoters} size="sm" ringClass={ringClass} />
            ) : null}
          </span>
        ) : null}
      </span>

      <span className="flex h-[0.7rem] items-center justify-end" aria-hidden>
        {option.mine ? (
          <span
            className={cn(
              'inline-flex size-[0.7rem] shrink-0 items-center justify-center',
              multiple ? 'rounded-[3px]' : 'rounded-full',
              fillBg,
              checkFg,
            )}
          >
            <Check className="size-[0.5rem]" strokeWidth={3.2} />
          </span>
        ) : null}
      </span>

      <span className="flex h-[0.7rem] items-center" aria-hidden>
        <span className="block h-[4px] w-full overflow-hidden rounded-full bg-current/15">
          <span
            className={cn('block h-full rounded-full transition-[width] duration-300', fillBg)}
            style={{ width: barWidth }}
          />
        </span>
      </span>
    </div>
  );
}

/**
 * Строка выбора до голосования (#1359): чистый радио-круг (один ответ) или
 * квадратный чекбокс (несколько ответов) без преждевременных `0%` и шкал.
 */
export function PollOptionChoice({
  text,
  selected,
  multiple,
  canPress,
  mine,
  onSelect,
}: {
  text: string;
  selected: boolean;
  multiple: boolean;
  canPress: boolean;
  mine: boolean;
  onSelect: () => void;
}) {
  const fillBg = mine ? 'bg-bubble-out-accent' : 'bg-primary';
  const checkFg = mine ? 'text-bubble-out' : 'text-primary-foreground';
  return (
    <button
      type="button"
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={selected}
      disabled={!canPress}
      onClick={onSelect}
      className={cn(
        '-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2.5 rounded-lg px-1.5 py-[6px] text-left text-sm transition-colors',
        canPress ? 'cursor-pointer hover:bg-current/5' : 'cursor-default',
      )}
    >
      <span
        className={cn(
          'flex size-[0.9rem] shrink-0 items-center justify-center transition-colors',
          multiple ? 'rounded-[4px]' : 'rounded-full',
          selected ? cn(fillBg, checkFg) : 'border-[1.5px] border-current/45',
        )}
        aria-hidden
      >
        {selected ? <Check className="size-[0.6rem]" strokeWidth={3.2} /> : null}
      </span>
      <span className="min-w-0 flex-1 leading-snug wrap-break-word">{text}</span>
    </button>
  );
}
