import { CalendarDays, Plus } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import type { ResourcePreset, ResourceViewScale } from '../../lib/calendar-view-state.js';
import { ResourcesTypeMenu } from './resources-type-menu.js';

const SCALES: readonly ResourceViewScale[] = ['day', 'week', 'month', 'year', 'list'];

/**
 * Шапка `h-14` экрана «Календарь → Ресурсы» (#470) — одна строка по эталону `AbsencesToolbar`:
 * слева — заголовок «Ресурсы», главная кнопка «Забронировать», выпадающий фильтр типов
 * (`ResourcesTypeMenu`, как «Подразделение» в графике отсутствий) и пресеты;
 * справа — «Добавить ресурс», «Сегодня» и выбор масштаба. Листание периода и календарь
 * находятся в угловой ячейке диаграммы Ганта, как в графике отсутствий.
 */
export function ResourcesToolbar({
  types,
  selectedTypeId,
  preset,
  scale,
  canManageAny,
  canBookAny,
  showDriverPreset,
  onSelectType,
  onPreset,
  onToday,
  onScale,
  onAddResource,
  onCreateBooking,
}: {
  types: readonly ResourceType[];
  selectedTypeId: string | null;
  preset: ResourcePreset;
  scale: ResourceViewScale;
  canManageAny: boolean;
  canBookAny: boolean;
  showDriverPreset: boolean;
  onSelectType: (typeId: string | null) => void;
  onPreset: (preset: ResourcePreset) => void;
  onToday: () => void;
  onScale: (scale: ResourceViewScale) => void;
  onAddResource: () => void;
  onCreateBooking: () => void;
}) {
  const t = ui.calendar.resources;
  const activeTypes = types.filter((item) => item.archivedAt === null);

  return (
    <div
      className="@container flex h-14 shrink-0 items-center gap-3 pr-4 pl-6"
      data-resources-toolbar
    >
      <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
        {ui.calendar.tabs.resources}
      </h1>

      <div className="flex min-w-0 flex-1 items-center gap-2">
        {canBookAny ? (
          <Button type="button" onClick={onCreateBooking}>
            <Plus data-icon="inline-start" />
            {t.bookResource}
          </Button>
        ) : null}

        <ResourcesTypeMenu types={activeTypes} value={selectedTypeId} onChange={onSelectType} />

        <Button
          type="button"
          variant={preset === 'my_bookings' ? 'secondary' : 'ghost'}
          aria-pressed={preset === 'my_bookings'}
          onClick={() => onPreset(preset === 'my_bookings' ? 'all' : 'my_bookings')}
          className="shrink-0"
        >
          {t.presetMyBookings}
        </Button>

        {showDriverPreset ? (
          <Button
            type="button"
            variant={preset === 'my_trips' ? 'secondary' : 'ghost'}
            aria-pressed={preset === 'my_trips'}
            onClick={() => onPreset(preset === 'my_trips' ? 'all' : 'my_trips')}
            className="shrink-0"
          >
            {t.presetMyTrips}
          </Button>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {canManageAny ? (
            <Button
              type="button"
              variant="outline"
              onClick={onAddResource}
              aria-label={t.addResource}
              title={t.addResource}
            >
              <Plus data-icon="inline-start" />
              <span className="hidden @min-[62rem]:inline">{t.addResource}</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            onClick={onToday}
            aria-label={t.today}
            title={t.today}
          >
            <CalendarDays className="size-3.5 @min-[58rem]:hidden" />
            <span className="hidden @min-[58rem]:inline">{t.today}</span>
          </Button>

          <Select value={scale} onValueChange={(v) => onScale(v as ResourceViewScale)}>
            <SelectTrigger className="ml-1 h-8 w-28 shrink-0" aria-label={t.scaleLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {SCALES.map((s) => (
                <SelectItem key={s} value={s}>
                  {t.scales[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
