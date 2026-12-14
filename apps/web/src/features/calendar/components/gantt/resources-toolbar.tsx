import { CalendarDays, ClipboardCheck, Plus } from 'lucide-react';
import { ui, type ResourceType, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';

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
  canReviewRequests = false,
  requestsUnread,
  onSelectType,
  onPreset,
  onToday,
  onScale,
  onAddResource,
  onCreateBooking,
  onOpenRequests,
}: {
  types: readonly ResourceType[];
  selectedTypeId: string | null;
  preset: ResourcePreset;
  scale: ResourceViewScale;
  canManageAny: boolean;
  canBookAny: boolean;
  showDriverPreset: boolean;
  canReviewRequests?: boolean;
  requestsUnread?: UnreadBuckets;
  onSelectType: (typeId: string | null) => void;
  onPreset: (preset: ResourcePreset) => void;
  onToday: () => void;
  onScale: (scale: ResourceViewScale) => void;
  onAddResource: () => void;
  onCreateBooking: () => void;
  onOpenRequests?: () => void;
}) {
  const t = ui.calendar.resources;
  const activeTypes = types.filter((item) => item.archivedAt === null);

  return (
    <div
      className="@container flex h-14 shrink-0 items-center gap-3 pr-4 pl-6 max-md:h-auto max-md:px-2 max-md:py-1"
      data-resources-toolbar
    >
      <h1 className="hidden shrink-0 text-xl font-semibold text-balance text-foreground @min-[850px]:block">
        {ui.calendar.tabs.resources}
      </h1>

      <div className="flex min-w-0 flex-1 items-center gap-2 max-md:flex-wrap max-md:gap-1">
        {canBookAny ? (
          <Button
            type="button"
            onClick={onCreateBooking}
            aria-label={t.bookResource}
            title={t.bookResource}
          >
            <Plus data-icon="inline-start" />
            <span className="hidden @min-[800px]:inline max-md:@min-[360px]:inline">
              {t.bookResource}
            </span>
          </Button>
        ) : null}

        <div className="flex items-center gap-1 max-md:order-last max-md:w-full">
          <ResourcesTypeMenu types={activeTypes} value={selectedTypeId} onChange={onSelectType} />

          <Button
            type="button"
            variant={preset === 'my_bookings' ? 'secondary' : 'ghost'}
            aria-pressed={preset === 'my_bookings'}
            onClick={() => onPreset(preset === 'my_bookings' ? 'all' : 'my_bookings')}
            className="shrink-0 max-md:px-2"
          >
            {t.presetMyBookings}
          </Button>

          {showDriverPreset ? (
            <Button
              type="button"
              variant={preset === 'my_trips' ? 'secondary' : 'ghost'}
              aria-pressed={preset === 'my_trips'}
              onClick={() => onPreset(preset === 'my_trips' ? 'all' : 'my_trips')}
              className="shrink-0 max-md:px-2"
            >
              {t.presetMyTrips}
            </Button>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-md:gap-0">
          {canReviewRequests && onOpenRequests ? (
            <Button
              type="button"
              variant="ghost"
              aria-label={ui.calendar.requests.button}
              title={ui.calendar.requests.button}
              className="gap-1.5"
              data-open-resource-requests-btn
              onClick={onOpenRequests}
            >
              <ClipboardCheck className="size-[0.8rem] shrink-0" />
              <span className="hidden @min-[900px]:inline">{ui.calendar.requests.button}</span>
              {hasAnyUnread(requestsUnread) ? (
                <PriorityCountBadge unread={requestsUnread} size="sm" />
              ) : null}
            </Button>
          ) : null}
          {canManageAny ? (
            <Button
              type="button"
              variant="ghost"
              onClick={onAddResource}
              aria-label={t.addResource}
              title={t.addResource}
            >
              <Plus data-icon="inline-start" />
              <span className="hidden @min-[68rem]:inline">{t.addResource}</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            onClick={onToday}
            aria-label={t.today}
            title={t.today}
          >
            <CalendarDays className="size-[0.8rem] @min-[58rem]:hidden" />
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
