import { ArrowUpRight } from 'lucide-react';
import type { SearchFileHit, SearchHit } from '@nodus/contracts';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatBytes, formatListTimestamp } from '../../../shared/lib/format.js';
import { searchTypeIcon, searchTypeLabel } from '../lib/search-labels.js';
import { MatchSourceBadge, RelevanceScoreBadge } from './search-hit-badges.js';
import { SnippetText } from './snippet-text.js';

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
      return [
        hit.meta.number ? `ПП-${hit.meta.number}` : null,
        hit.meta.projectName,
        hit.matchedAttr ? `${hit.matchedAttr.label}: ${hit.matchedAttr.value}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'letter':
      return [
        hit.meta.regNumber,
        hit.meta.counterpartyName,
        hit.matchedAttr ? `${hit.matchedAttr.label}: ${hit.matchedAttr.value}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'message':
      return hit.meta.authorName ?? '';
    case 'project':
      return [
        hit.meta.code,
        hit.matchedAttr ? `${hit.matchedAttr.label}: ${hit.matchedAttr.value}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'project_node':
      return [
        hit.meta.code,
        hit.meta.projectName,
        hit.meta.kindName,
        hit.matchedAttr ? `${hit.matchedAttr.label}: ${hit.matchedAttr.value}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
    case 'employee':
      return [hit.meta.positionName, hit.meta.departmentName].filter(Boolean).join(' · ');
    case 'kb_page':
      return [hit.meta.spaceName, hit.meta.pathLabel].filter(Boolean).join(' · ');
    case 'file':
      return [
        hit.meta.ext ? hit.meta.ext.toUpperCase() : null,
        hit.meta.size > 0 ? formatBytes(hit.meta.size) : null,
        hit.meta.contextLabel,
        hit.meta.projectName,
      ]
        .filter(Boolean)
        .join(' · ');
  }
}

/** Дата справа первой строки; у сотрудника даты-события нет. */
export function searchHitDate(hit: SearchHit): string | null {
  switch (hit.type) {
    case 'task':
    case 'letter':
    case 'project':
    case 'project_node':
    case 'kb_page':
    case 'file':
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
 * Правый столбец строки выдачи (#1259):
 * - в результатах умного поиска (`showScore`) самым правым элементом идёт ТОЛЬКО
 *   числовой коэффициент (`w-[46px]`) — правее него ничего нет (`Δx = 0px`);
 * - в обычном мгновенном поиске справа показывается дата источника.
 */
function HitTrailingMeta({
  showScore,
  score,
  date,
}: {
  showScore: boolean;
  score: number | null | undefined;
  date: string | null;
}) {
  if (showScore) {
    return (
      <span className="ml-auto flex h-5 shrink-0 items-center">
        {typeof score === 'number' ? (
          <RelevanceScoreBadge score={score} />
        ) : (
          <span aria-hidden className="inline-block h-5 w-[46px] shrink-0" />
        )}
      </span>
    );
  }
  if (date === null) return null;
  return (
    <span className="ml-auto shrink-0 text-right text-[11px] leading-5 whitespace-nowrap text-muted-foreground tabular-nums">
      {date}
    </span>
  );
}

/**
 * Содержимое результата выдачи (#952, #1253, #1259):
 * - в режиме `featured` (карточка Top Hit) — акцентная иконка, крупный заголовок,
 *   до 3 строк сниппета, контекст и выровненные правые колонки коэффициента и даты;
 * - в обычной плотной строке — фиксированная первая строка `h-5` (бейджи не меняют
 *   высоту при включении `semantic`), метка источника и выровненные колонки справа.
 */
export function SearchHitContent({
  hit,
  showScore = false,
  featured = false,
  onOpenFileSource,
}: {
  hit: SearchHit;
  /** Показывать числовой коэффициент `relevanceScore` (строго в `mode=semantic`). */
  showScore?: boolean;
  /** Крупная карточка «Лучшее совпадение» наверху выдачи. */
  featured?: boolean;
  /** Переход к родительской сущности файла (письмо, задача, чат, статья БЗ, #1833). */
  onOpenFileSource?: (hit: SearchFileHit) => void;
}) {
  const Icon = searchTypeIcon(hit.type);
  const snippet = searchHitSnippet(hit);
  const meta = searchHitMeta(hit);
  const date = searchHitDate(hit);
  const canOpenFileSource =
    hit.type === 'file' &&
    Boolean(
      onOpenFileSource &&
      hit.meta.contextType &&
      hit.meta.contextId &&
      (hit.meta.contextType !== 'message' || hit.meta.conversationId),
    );

  const fileSourceButton = canOpenFileSource ? (
    <button
      type="button"
      data-testid={`search-file-source-${hit.id}`}
      title={ui.search.openFileSource}
      aria-label={ui.search.openFileSource}
      onClick={(event) => {
        event.stopPropagation();
        onOpenFileSource?.(hit);
      }}
      className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md border border-border/70 bg-transparent px-1.5 text-[11px] leading-none font-medium text-muted-foreground transition-colors hover:border-input hover:bg-accent hover:text-foreground"
    >
      <ArrowUpRight className="size-[0.65rem] shrink-0" aria-hidden />
      <span>{ui.search.openFileSource}</span>
    </button>
  ) : null;

  if (featured) {
    return (
      <div className="flex w-full min-w-0 items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex h-5 min-w-0 items-center gap-2">
            <span
              className="truncate text-[15px] leading-5 font-semibold text-foreground"
              title={searchHitPrimary(hit)}
            >
              {searchHitPrimary(hit)}
            </span>
            <MatchSourceBadge hit={hit} />
            <HitTrailingMeta showScore={showScore} score={hit.relevanceScore} date={date} />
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
                <span className="truncate" title={meta}>
                  {meta}
                </span>
              </>
            ) : null}
            {fileSourceButton ? <span className="ml-auto shrink-0">{fileSourceButton}</span> : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 items-center gap-2.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex h-5 min-w-0 items-center gap-2">
          <span
            className="truncate text-[14px] leading-5 font-medium text-foreground"
            title={searchHitPrimary(hit)}
          >
            {searchHitPrimary(hit)}
          </span>
          {hit.match === 'similar' ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-md border border-border px-1.5 text-[10px] leading-none text-muted-foreground">
              {ui.search.matchSimilar}
            </span>
          ) : null}
          <MatchSourceBadge hit={hit} />
          <HitTrailingMeta showScore={showScore} score={hit.relevanceScore} date={date} />
        </span>
        {/* Вторая строка фиксированной высоты `h-[18px]` (`Δh = 0px`): компактные метаданные
            рядом со сниппетом; при пустых метаданных и сниппете показываем тип источника, чтобы
            строка не схлопывалась (#1264). */}
        <span className="flex h-[18px] min-w-0 items-center gap-1.5 text-[12px] leading-[18px] text-muted-foreground">
          {meta ? (
            <span
              className={cn(
                'truncate text-foreground/70',
                snippet !== null ? 'max-w-[40%] shrink-0' : 'min-w-0 flex-1',
              )}
              title={meta}
            >
              {meta}
            </span>
          ) : null}
          {meta && snippet !== null ? (
            <span aria-hidden className="shrink-0 opacity-60">
              ·
            </span>
          ) : null}
          {snippet !== null ? (
            <SnippetText
              text={snippet}
              className="min-w-0 flex-1 truncate text-[12px] leading-[18px] text-muted-foreground"
            />
          ) : !meta ? (
            <span className="truncate">{searchTypeLabel(hit.type)}</span>
          ) : null}
          {fileSourceButton}
        </span>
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
  onOpenFileSource,
  onHover,
}: {
  hit: SearchHit;
  selected: boolean;
  showScore: boolean;
  featured: boolean;
  optionRef: (el: HTMLDivElement | null) => void;
  onSelect: () => void;
  onOpenFileSource?: (hit: SearchFileHit) => void;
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
        'cursor-pointer border transition-colors outline-none',
        // Одинаковые боковые поля `px-2.5` и 1px-бордюр держат правую колонку коэффициентов строго на одной оси.
        featured ? 'rounded-xl px-2.5 py-3' : 'rounded-lg border-transparent px-2.5 py-2',
        featured && selected
          ? 'border-primary/40 bg-accent/80 text-accent-foreground'
          : featured
            ? 'border-border/80 bg-card/90 hover:border-input hover:bg-accent/50'
            : selected
              ? 'bg-accent text-accent-foreground'
              : 'hover:bg-accent/50',
      )}
    >
      <SearchHitContent
        hit={hit}
        showScore={showScore}
        featured={featured}
        onOpenFileSource={onOpenFileSource}
      />
    </div>
  );
}
