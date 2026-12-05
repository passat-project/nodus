import type { SearchHit } from '@nodus/contracts';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatListTimestamp } from '../../../shared/lib/format.js';
import { searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { MatchSourceBadge, RelevanceScoreBadge } from './search-hit-badges.js';
import { SnippetText, snippetClassName } from './snippet-text.js';

/** Первая строка результата: у сообщения название строки — контекст беседы
 *  («чат задачи ПП-123»), у остальных — заголовок источника. */
export function searchHitPrimary(hit: SearchHit): string {
  if (hit.type === 'message') return hit.meta.conversationLabel;
  return hit.title;
}

/** Вторая строка: идентификаторы и контекст БЕЗ даты — дата стоит справа
 *  первой строки (вердикт владельца 18.11.2026: строка — два слоя текста). */
export function searchHitMeta(hit: SearchHit): string {
  switch (hit.type) {
    case 'task':
      return [hit.meta.number ? `ПП-${hit.meta.number}` : null, hit.meta.projectName]
        .filter(Boolean)
        .join(' · ');
    case 'letter':
      return [hit.meta.regNumber, hit.meta.counterpartyName].filter(Boolean).join(' · ');
    case 'message':
      return hit.meta.authorName ?? '';
    case 'project':
      return hit.meta.code ?? '';
    case 'employee':
      return [hit.meta.positionName, hit.meta.departmentName].filter(Boolean).join(' · ');
    case 'kb_page':
      return [hit.meta.spaceName, hit.meta.pathLabel].filter(Boolean).join(' · ');
  }
}

/** Дата справа первой строки; у сотрудника даты-события нет. */
export function searchHitDate(hit: SearchHit): string | null {
  switch (hit.type) {
    case 'task':
    case 'letter':
    case 'project':
    case 'kb_page':
      return formatListTimestamp(hit.sourceCreatedAt);
    case 'message':
      return formatListTimestamp(hit.meta.createdAt);
    case 'employee':
      return null;
  }
}

/** Сниппет, только если он не повторяет первую строку (у задачи без описания
 *  сервер отдаёт окно названия — дублировать строку незачем). */
export function searchHitSnippet(hit: SearchHit): string | null {
  const plain = hit.snippet
    .split(SEARCH_SNIPPET_START)
    .join('')
    .split(SEARCH_SNIPPET_END)
    .join('')
    .trim();
  if (plain === '' || plain === searchHitPrimary(hit).trim()) return null;
  return hit.snippet;
}

/**
 * Содержимое результата выдачи (#952, #1253):
 * - в режиме `featured` (карточка Top Hit) — акцентная иконка, крупный заголовок,
 *   до 3 строк сниппета, контекст и числовой бейдж релевантности в `semantic`;
 * - в обычной плотной строке — 2 слоя текста, метка источника (`[стр. N · скан]`,
 *   `[скриншот]`, `[голосовое]`, `[глава БЗ]`), дата и бейдж `0.95` в `semantic`.
 */
export function SearchHitContent({
  hit,
  showScore = false,
  featured = false,
}: {
  hit: SearchHit;
  /** Показывать числовой коэффициент `relevanceScore` (строго в `mode=semantic`). */
  showScore?: boolean;
  /** Крупная карточка «Лучшее совпадение» наверху выдачи. */
  featured?: boolean;
}) {
  const Icon = searchTypeIcon(hit.type);
  const snippet = searchHitSnippet(hit);
  const meta = searchHitMeta(hit);
  const date = searchHitDate(hit);
  const hasScore = showScore && typeof hit.relevanceScore === 'number';

  if (featured) {
    return (
      <div className="flex w-full min-w-0 items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[15px] leading-5 font-semibold text-foreground">
              {searchHitPrimary(hit)}
            </span>
            <MatchSourceBadge hit={hit} />
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {hasScore ? <RelevanceScoreBadge score={hit.relevanceScore!} /> : null}
              {date !== null ? (
                <span className="text-[11px] text-muted-foreground tabular-nums">{date}</span>
              ) : null}
            </span>
          </div>
          {snippet !== null ? (
            <SnippetText
              text={snippet}
              className="line-clamp-3 text-[13px] leading-5 text-muted-foreground"
            />
          ) : null}
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted-foreground">
            <span className="shrink-0 font-medium text-foreground/75">
              {searchTypeLabel(hit.type)}
            </span>
            {meta ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{meta}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 items-center gap-2.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[14px] leading-5 font-medium text-foreground">
            {searchHitPrimary(hit)}
          </span>
          {hit.match === 'similar' ? (
            <span className="shrink-0 rounded-md border border-border px-1.5 text-[10px] leading-4 text-muted-foreground">
              {ui.search.matchSimilar}
            </span>
          ) : null}
          <MatchSourceBadge hit={hit} />
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {hasScore ? <RelevanceScoreBadge score={hit.relevanceScore!} /> : null}
            {date !== null ? (
              <span className="text-[11px] text-muted-foreground tabular-nums">{date}</span>
            ) : null}
          </span>
        </span>
        {snippet !== null ? (
          <SnippetText text={snippet} className={cn(snippetClassName, 'leading-[18px]')} />
        ) : (
          <span className="truncate text-[12px] leading-[18px] text-muted-foreground">{meta}</span>
        )}
      </span>
    </div>
  );
}

/** Интерактивная опция списка выдачи (`role="option"`) для `SearchCommand`. */
export function SearchHitOption({
  hit,
  selected,
  showScore,
  featured,
  optionRef,
  onSelect,
  onHover,
}: {
  hit: SearchHit;
  selected: boolean;
  showScore: boolean;
  featured: boolean;
  optionRef: (el: HTMLDivElement | null) => void;
  onSelect: () => void;
  onHover: () => void;
}) {
  return (
    <div
      id={`search-opt-${hit.type}-${hit.id}`}
      ref={optionRef}
      role="option"
      aria-selected={selected}
      onMouseEnter={onHover}
      onClick={onSelect}
      className={cn(
        'cursor-pointer transition-colors outline-none',
        featured ? 'rounded-xl border p-3.5' : 'rounded-lg px-2.5 py-2',
        featured && selected
          ? 'border-primary/40 bg-accent/80 text-accent-foreground'
          : featured
            ? 'border-border/80 bg-card/90 hover:border-input hover:bg-accent/50'
            : selected
              ? 'bg-accent text-accent-foreground'
              : 'hover:bg-accent/50',
      )}
    >
      <SearchHitContent hit={hit} showScore={showScore} featured={featured} />
    </div>
  );
}
