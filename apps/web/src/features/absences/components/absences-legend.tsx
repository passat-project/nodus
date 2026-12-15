import { ABSENCE_TYPE_ORDER, ui, type AbsenceType } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';

/**
 * Легенда графика (#1097): причины — тем же значком и тоном, что на полосах,
 * и два вида полосы: «оформлен» (заливка) и «по графику» (пунктир). В легенде
 * только причины, которые есть среди показанных записей: закрытая причина
 * (прогул) не подсказывает постороннему о своём существовании.
 */
export function AbsencesLegend({
  shownTypes,
  hint,
}: {
  shownTypes: ReadonlySet<AbsenceType>;
  /** Подсказка о жесте добавления — тем, кому есть куда добавлять. */
  hint?: string;
}) {
  const types = ABSENCE_TYPE_ORDER.filter((type) => shownTypes.has(type));
  return (
    <ul
      aria-label={ui.absences.legend}
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-6 py-2 text-xs text-secondary-foreground"
    >
      {types.map((type) => {
        const Icon = ABSENCE_ICONS[type];
        return (
          <li key={type} className="flex items-center gap-1.5">
            <Icon
              className={cn('size-3.5 shrink-0', absenceTone(type).glyph)}
              strokeWidth={1.75}
              aria-hidden
            />
            {ui.absences.typesShort[type]}
          </li>
        );
      })}
      {hint ? (
        <li className="ml-auto hidden truncate text-muted-foreground xl:block">{hint}</li>
      ) : null}
      <li className={cn('flex shrink-0 items-center gap-3', hint ? 'ml-auto xl:ml-0' : 'ml-auto')}>
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn('h-3 w-5 rounded-sm border', absenceTone('vacation').chip)}
          />
          {ui.absences.confirmed}
        </span>
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              'h-3 w-5 rounded-sm border border-dashed bg-transparent',
              absenceTone('vacation').chip,
              'bg-transparent',
            )}
          />
          {ui.absences.planned}
        </span>
      </li>
    </ul>
  );
}
