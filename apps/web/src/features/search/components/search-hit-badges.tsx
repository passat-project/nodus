import { FileText, Hash, Image, Mic, Sparkles } from 'lucide-react';
import type { SearchHit, SearchMode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Вспомогательные метки и индикаторы релевантности выдачи поиска (#1253, #1259):
 * - компактные бейджи источника совпадения (`[стр. 14 · скан]`, `[скриншот]`, `[голосовое]`, `[глава БЗ]`);
 * - числовой коэффициент релевантности `0.00–0.99` фиксированной ширины (`w-[46px]`) и высоты (`h-5`),
 *   чтобы не раздувать высоту строки и выстраиваться в идеально ровный вертикальный столбик;
 * - критерий выделения верхнего результата в карточку «Лучшее совпадение» (Top Hit).
 */

/** Строит человекочитаемую подпись источника совпадения; для обычных `title`/`body` возвращает `null`. */
export function formatMatchSourceLabel(hit: SearchHit): string | null {
  const s = ui.search.matchSources;
  const meta = hit.matchMeta;
  switch (hit.matchSource) {
    case 'attachment_pdf':
      return meta?.page ? `${s.pageShort} ${meta.page} · ${s.attachmentOcr}` : s.attachmentPdf;
    case 'attachment_image':
      return s.attachmentImage;
    case 'voice':
      return s.voice;
    case 'kb_section':
      return meta?.headingTitle ? `${s.kbSection} · ${meta.headingTitle}` : s.kbSection;
    case 'semantic':
      return s.semantic;
    default:
      return null;
  }
}

/** Возвращает иконку для бейджа источника совпадения. */
function matchSourceIcon(source: SearchHit['matchSource']) {
  switch (source) {
    case 'attachment_pdf':
      return FileText;
    case 'attachment_image':
      return Image;
    case 'voice':
      return Mic;
    case 'kb_section':
      return Hash;
    case 'semantic':
      return Sparkles;
    default:
      return null;
  }
}

/** Компактная метка источника совпадения (`h-5` — строго в высоту строки заголовка, без прыжка). */
export function MatchSourceBadge({ hit, className }: { hit: SearchHit; className?: string }) {
  const label = formatMatchSourceLabel(hit);
  if (!label) return null;
  const Icon = matchSourceIcon(hit.matchSource);
  return (
    <span
      className={cn(
        'inline-flex h-5 max-w-[200px] shrink-0 items-center gap-1 rounded-md border border-border/80 bg-muted/60 px-1.5 text-[11px] leading-none text-muted-foreground',
        className,
      )}
      title={hit.matchMeta?.fileName ?? label}
    >
      {Icon ? <Icon className="size-3 shrink-0" aria-hidden /> : null}
      <span className="truncate">{label}</span>
    </span>
  );
}

/** Определяет цветовой тон бейджа числового коэффициента по порогам #1253 (строго токены `nodus-ui-style`). */
export function relevanceToneClass(score: number): string {
  if (score >= 0.8) return 'border-success/30 bg-success-soft text-success';
  if (score >= 0.55) return 'border-primary/30 bg-primary/10 text-primary';
  return 'border-border bg-muted text-muted-foreground';
}

/**
 * Моноширинный числовой бейдж релевантности (`0.95`, `0.78`, `0.54`).
 * Рисуется строго в режиме `mode=semantic` при наличии откалиброванного `relevanceScore`;
 * фиксированные `h-5 w-[46px]` исключают прыжок высоты строки и держат единую вертикаль столбца.
 */
export function RelevanceScoreBadge({ score, className }: { score: number; className?: string }) {
  const formatted = Math.max(0, Math.min(0.99, score)).toFixed(2);
  return (
    <span
      data-slot="relevance-score"
      title={ui.search.scoreTooltip}
      aria-label={`${ui.search.scoreTooltip}: ${formatted}`}
      className={cn(
        'inline-flex h-5 w-[46px] shrink-0 items-center justify-center rounded-md border font-mono text-[11px] leading-none font-semibold tabular-nums',
        relevanceToneClass(score),
        className,
      )}
    >
      {formatted}
    </span>
  );
}

/**
 * Определяет, уверенно ли лидирует первый результат выдачи, чтобы вынести его
 * в акцентную карточку «Лучшее совпадение» (Top Hit) наверху списка (#1253).
 */
export function isConfidentTopHit(hits: readonly SearchHit[], mode: SearchMode): boolean {
  const first = hits[0];
  if (!first) return false;
  const second = hits[1];
  if (mode === 'semantic') {
    const s1 = first.relevanceScore ?? 0;
    if (s1 < 0.72) return false;
    if (!second) return true;
    return s1 - (second.relevanceScore ?? 0) >= 0.04;
  }
  if (first.match !== 'exact') return false;
  if (!second) return true;
  return first.score - second.score >= 0.08;
}
