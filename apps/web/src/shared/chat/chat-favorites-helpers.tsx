import { ui, type FavoriteCard } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { localIsoDay } from '../lib/local-day.js';
import { ReactionGlyph } from './reaction-glyph.js';

/** Сводка по одной личной эмодзи-метке внутри текущей беседы (#1691). */
export interface LabelFacet {
  emoji: string;
  count: number;
}

/** Группирует карточки по локальному дню добавления в избранное —
 *  совпадает с серверной осью курсорной пагинации `favoritedAt DESC` (#1691). */
export function groupByFavoritedDay(
  items: FavoriteCard[],
): { key: string; items: FavoriteCard[] }[] {
  const groups: { key: string; items: FavoriteCard[] }[] = [];
  for (const item of items) {
    const key = localIsoDay(item.favoritedAt) ?? item.favoritedAt.slice(0, 10);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  }
  return groups;
}

/** Полоса фильтров по личным эмодзи-меткам в выдвижном окне избранного беседы.
 *  Скрывается полностью, если у закладок этой беседы нет ни одной метки. */
export function FavoritesLabelBar({
  facets,
  activeLabel,
  onSelect,
}: {
  facets: LabelFacet[];
  activeLabel: string | null;
  onSelect: (label: string | null) => void;
}) {
  if (facets.length === 0) return null;
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2"
      role="group"
      aria-label={ui.chat.favoriteLabelsTitle}
    >
      <button
        type="button"
        aria-pressed={activeLabel === null}
        onClick={() => onSelect(null)}
        className={cn(
          'inline-flex h-[1.4rem] cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
          activeLabel === null
            ? 'border-info/40 bg-info-soft/60 text-info'
            : 'border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground',
        )}
      >
        {ui.chat.favoritesFilterAll}
      </button>
      {facets.map((facet) => {
        const active = activeLabel === facet.emoji;
        return (
          <button
            key={facet.emoji}
            type="button"
            aria-pressed={active}
            aria-label={`${facet.emoji} (${facet.count})`}
            onClick={() => onSelect(active ? null : facet.emoji)}
            className={cn(
              'inline-flex h-[1.4rem] cursor-pointer items-center gap-1 rounded-full border px-2 text-xs transition-colors',
              active
                ? 'border-info/40 bg-info-soft/60 text-info'
                : 'border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <ReactionGlyph emoji={facet.emoji} className="size-[0.8rem]" />
            <span className="font-mono text-[11px] tabular-nums">{facet.count}</span>
          </button>
        );
      })}
    </div>
  );
}
