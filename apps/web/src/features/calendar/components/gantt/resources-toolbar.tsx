import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import type { ResourcePreset, ResourceViewScale } from '../../lib/calendar-view-state.js';
import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

const SCALES: readonly ResourceViewScale[] = ['day', 'week', 'month', 'year', 'list'];

/**
 * Двухполосный тулбар экрана «Календарь → Ресурсы» (#470, §4c):
 * верхняя полоса (`h-12`) — навигация `< Сегодня >`, период, масштаб и кнопки действий;
 * нижняя полоса (`h-11`) — чипы типов без обрезания и пресеты «Мои брони» / «Мои поездки».
 */
export function ResourcesToolbar({
  types,
  selectedTypeId,
  preset,
  scale,
  periodText,
  canManageAny,
  canBookAny,
  showDriverPreset,
  onSelectType,
  onPreset,
  onShiftPeriod,
  onToday,
  onScale,
  onAddResource,
  onCreateBooking,
}: {
  types: readonly ResourceType[];
  selectedTypeId: string | null;
  preset: ResourcePreset;
  scale: ResourceViewScale;
  periodText: string;
  canManageAny: boolean;
  canBookAny: boolean;
  showDriverPreset: boolean;
  onSelectType: (typeId: string | null) => void;
  onPreset: (preset: ResourcePreset) => void;
  onShiftPeriod: (dir: -1 | 1) => void;
  onToday: () => void;
  onScale: (scale: ResourceViewScale) => void;
  onAddResource: () => void;
  onCreateBooking: () => void;
}) {
  const t = ui.calendar.resources;
  const activeTypes = types.filter((item) => item.archivedAt === null);

  return (
    <div className="flex shrink-0 flex-col bg-card" data-resources-toolbar>
      <div className="flex h-12 items-center justify-between gap-3 border-b border-border/60 px-4">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t.prevPeriod}
              onClick={() => onShiftPeriod(-1)}
            >
              <ChevronLeft />
            </Button>
            <Button type="button" variant="ghost" size="default" onClick={onToday}>
              {t.today}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t.nextPeriod}
              onClick={() => onShiftPeriod(1)}
            >
              <ChevronRight />
            </Button>
          </div>

          <span className="text-sm font-medium whitespace-nowrap text-foreground">
            {periodText}
          </span>

          <Select value={scale} onValueChange={(v) => onScale(v as ResourceViewScale)}>
            <SelectTrigger className="h-8 w-auto min-w-28">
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

        <div className="flex shrink-0 items-center gap-2">
          {canManageAny ? (
            <Button type="button" variant="ghost" size="default" onClick={onAddResource}>
              <Plus className="size-4" />
              <span>{t.addResource}</span>
            </Button>
          ) : null}

          {canBookAny ? (
            <Button type="button" size="default" onClick={onCreateBooking}>
              <Plus className="size-4" />
              <span>{t.bookResource}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex h-11 items-center justify-between gap-2 px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => onSelectType(null)}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors',
              selectedTypeId === null
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            {t.allTypes}
          </button>

          {activeTypes.map((type) => {
            const Icon = resourceIconOf(type.icon);
            const tone = resourceToneOf(type.color);
            const active = selectedTypeId === type.id;
            return (
              <button
                key={type.id}
                type="button"
                onClick={() => onSelectType(active ? null : type.id)}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors',
                  active
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
                <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span>{type.name}</span>
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onPreset(preset === 'my_bookings' ? 'all' : 'my_bookings')}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors',
              preset === 'my_bookings'
                ? 'bg-primary/15 font-medium text-primary'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            {t.presetMyBookings}
          </button>

          {showDriverPreset ? (
            <button
              type="button"
              onClick={() => onPreset(preset === 'my_trips' ? 'all' : 'my_trips')}
              className={cn(
                'inline-flex h-8 shrink-0 items-center rounded-lg px-2.5 text-sm whitespace-nowrap transition-colors',
                preset === 'my_trips'
                  ? 'bg-primary/15 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              {t.presetMyTrips}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
