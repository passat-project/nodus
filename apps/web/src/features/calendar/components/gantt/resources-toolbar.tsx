import { CalendarDays, ClipboardCheck, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { ui, type Resource, type ResourceType, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import type { FilterPreset, ListToolbarState } from '../../../../shared/views/use-list-toolbar.js';
import type { ResourceViewScale } from '../../lib/calendar-view-state.js';
import { resourceFilters } from '../../lib/resource-filters.js';

const SCALES: readonly ResourceViewScale[] = ['day', 'week', 'month', 'year', 'list'];

/**
 * Шапка `h-14` экрана «Календарь → Ресурсы» (#470, #1495) — единый стандарт `ListToolbar`:
 * слева — главная кнопка «Забронировать»;
 * в центре — строка поиска и фильтров (тип ресурса, «Мои брони» / «Мои поездки», статус брони, ответственный);
 * справа — «Заявки» (для ответственных), «Добавить ресурс», «Сегодня» и выбор масштаба.
 */
export function ResourcesToolbar({
  toolbar,
  builtinPresets,
  types,
  resources,
  scale,
  canManageAny,
  canBookAny,
  showDriverPreset,
  canReviewRequests = false,
  requestsUnread,
  onToday,
  onScale,
  onAddResource,
  onCreateBooking,
  onOpenRequests,
}: {
  toolbar: ListToolbarState;
  builtinPresets: FilterPreset[];
  types: readonly ResourceType[];
  resources: readonly Resource[];
  scale: ResourceViewScale;
  canManageAny: boolean;
  canBookAny: boolean;
  showDriverPreset: boolean;
  canReviewRequests?: boolean;
  requestsUnread?: UnreadBuckets;
  onToday: () => void;
  onScale: (scale: ResourceViewScale) => void;
  onAddResource: () => void;
  onCreateBooking: () => void;
  onOpenRequests?: () => void;
}) {
  const t = ui.calendar.resources;
  const defs = useMemo(
    () => resourceFilters({ types, resources, showDriverPreset }),
    [types, resources, showDriverPreset],
  );

  const bookBtn = canBookAny ? (
    <Button
      type="button"
      onClick={onCreateBooking}
      aria-label={t.bookResource}
      title={t.bookResource}
    >
      <Plus data-icon="inline-start" />
      <span className="hidden @min-[485px]/bar:inline">{t.bookResource}</span>
    </Button>
  ) : null;

  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {canReviewRequests && onOpenRequests ? (
        <Button
          type="button"
          variant="ghost"
          aria-label={ui.calendar.requests.button}
          title={ui.calendar.requests.button}
          className="gap-1.5 px-2"
          data-open-resource-requests-btn
          onClick={onOpenRequests}
        >
          <ClipboardCheck className="size-[0.8rem] shrink-0" />
          <span className="hidden @min-[680px]/bar:inline">{ui.calendar.requests.button}</span>
          {hasAnyUnread(requestsUnread) ? (
            <PriorityCountBadge unread={requestsUnread} size="sm" />
          ) : null}
        </Button>
      ) : null}
      {canManageAny ? (
        <Button
          type="button"
          variant="ghost"
          className="px-2"
          onClick={onAddResource}
          aria-label={t.addResource}
          title={t.addResource}
        >
          <Plus data-icon="inline-start" />
          <span className="hidden @min-[980px]/bar:inline">{t.addResource}</span>
        </Button>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        className="px-2"
        onClick={onToday}
        aria-label={t.today}
        title={t.today}
      >
        <CalendarDays className="size-[0.8rem] @min-[540px]/bar:hidden" />
        <span className="hidden @min-[540px]/bar:inline">{t.today}</span>
      </Button>

      <Select value={scale} onValueChange={(v) => onScale(v as ResourceViewScale)}>
        <SelectTrigger
          className="h-8 w-auto shrink-0 @min-[900px]/bar:w-28"
          aria-label={t.scaleLabel}
        >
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
  );

  return (
    <div className="@container/bar shrink-0" data-resources-toolbar>
      <div className="flex min-w-0 items-center gap-3 md:h-14 md:pr-4 md:pl-3">
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={defs}
          builtinPresets={builtinPresets}
          searchPlaceholder={t.searchPlaceholder}
          left={bookBtn}
          mobileInlineStart={bookBtn}
          mobileSecondary={actions}
          right={actions}
        />
      </div>
    </div>
  );
}
