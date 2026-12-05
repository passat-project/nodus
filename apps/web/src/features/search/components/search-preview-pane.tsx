import { ArrowUpRight, Eye, Sparkles } from 'lucide-react';
import type { SearchHit } from '@nodus/contracts';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { MatchSourceBadge, RelevanceScoreBadge } from './search-hit-badges.js';
import { searchHitDate, searchHitMeta, searchHitPrimary } from './search-hit-row.js';
import { SnippetText } from './snippet-text.js';

/** Собирает понятный промпт для передачи контекста поиска в ИИ-ассистента. */
export function buildAssistantPromptFromHit(query: string, hit: SearchHit): string {
  const cleanSnippet = hit.snippet
    .split(SEARCH_SNIPPET_START)
    .join('')
    .split(SEARCH_SNIPPET_END)
    .join('')
    .trim();
  const title = searchHitPrimary(hit);
  const parts = [
    `${ui.search.preview.assistantPromptIntro}: «${query.trim()}».`,
    `${ui.search.preview.assistantPromptHit} (${searchTypeLabel(hit.type)}): «${title}».`,
  ];
  if (cleanSnippet && cleanSnippet !== title) {
    parts.push(cleanSnippet);
  }
  return parts.join('\n');
}

interface SearchPreviewPaneProps {
  hit: SearchHit | null;
  query: string;
  showScore: boolean;
  assistantReady: boolean;
  onOpen: (hit: SearchHit) => void;
  onAskAssistant: (hit: SearchHit) => void;
}

/**
 * Правая сворачиваемая панель быстрого предпросмотра выбранного результата (#1253):
 * - показывает расширенный фрагмент текста, метаданные и оценку релевантности;
 * - позволяет открыть сущность или передать найденный контекст в ИИ-ассистента.
 */
export function SearchPreviewPane({
  hit,
  query,
  showScore,
  assistantReady,
  onOpen,
  onAskAssistant,
}: SearchPreviewPaneProps) {
  if (!hit) {
    return (
      <aside
        aria-label={ui.search.preview.title}
        className="hidden w-[262px] shrink-0 flex-col items-center justify-center border-l border-border/70 bg-muted/15 px-5 text-center lg:flex xl:w-[316px]"
      >
        <Eye className="mb-2 size-5 text-muted-foreground/60" aria-hidden />
        <p className="text-[13px] leading-5 text-muted-foreground">{ui.search.preview.empty}</p>
      </aside>
    );
  }

  const Icon = searchTypeIcon(hit.type);
  const primary = searchHitPrimary(hit);
  const meta = searchHitMeta(hit);
  const date = searchHitDate(hit);
  const hasScore = showScore && typeof hit.relevanceScore === 'number';

  return (
    <aside
      aria-label={ui.search.preview.title}
      data-testid="search-preview-pane"
      className="hidden w-[262px] shrink-0 flex-col border-l border-border/70 bg-muted/15 lg:flex xl:w-[316px]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {/* Тип источника и числовой коэффициент (в semantic) */}
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{searchTypeLabel(hit.type)}</span>
          </span>
          {hasScore ? <RelevanceScoreBadge score={hit.relevanceScore!} /> : null}
        </div>

        {/* Заголовок найденной сущности */}
        <h3 className="text-[15px] leading-snug font-semibold break-words text-foreground">
          {primary}
        </h3>

        {/* Метка источника совпадения и файл вложения (если есть) */}
        <div className="flex flex-wrap items-center gap-1.5">
          <MatchSourceBadge hit={hit} className="max-w-full" />
          {hit.matchMeta?.fileName ? (
            <span className="truncate text-[12px] text-muted-foreground">
              {hit.matchMeta.fileName}
            </span>
          ) : null}
        </div>

        {/* Расширенный фрагмент текста (доступен для выделения и копирования) */}
        {hit.snippet.trim() !== '' ? (
          <div className="rounded-xl border border-border/70 bg-card p-3 text-[13px] leading-relaxed text-foreground/90 select-text">
            <SnippetText text={hit.snippet} className="block break-words whitespace-pre-wrap" />
          </div>
        ) : null}

        {/* Сводные метаданные сущности */}
        <dl className="flex flex-col gap-1.5 text-[12px]">
          {meta ? (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-muted-foreground">{ui.search.preview.source}</dt>
              <dd className="min-w-0 text-right font-medium break-words text-foreground">{meta}</dd>
            </div>
          ) : null}
          {date ? (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-muted-foreground">{ui.search.preview.date}</dt>
              <dd className="shrink-0 text-right text-foreground tabular-nums">{date}</dd>
            </div>
          ) : null}
        </dl>
      </div>

      {/* Нижняя зона действий */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-border/70 p-3">
        <Button
          type="button"
          size="sm"
          className="w-full justify-center"
          onClick={() => onOpen(hit)}
        >
          <span>{ui.search.preview.open}</span>
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Button>
        {assistantReady && query.trim() !== '' ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-full justify-center"
            onClick={() => onAskAssistant(hit)}
          >
            <Sparkles className="size-3.5 text-primary" aria-hidden />
            <span>{ui.search.preview.askAssistant}</span>
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
