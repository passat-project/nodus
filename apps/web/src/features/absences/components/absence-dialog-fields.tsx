import { Calendar, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { ui, type AbsenceType, type UserListItem } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { localDay } from '../../../shared/absences/absence-status-store.js';
import { ABSENCE_ICONS, absenceTone } from '../../../shared/absences/absence-visual.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { formatDateRu } from '../../../shared/ui/date-time-grid.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

/** Поле-триггер окна: тот же вид, что у полей проекта и задачи. */
export const FIELD_TRIGGER =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm transition-colors hover:bg-accent/40 dark:bg-transparent';

function PersonLine({ person, placeholder }: { person: UserListItem | null; placeholder: string }) {
  if (!person) return <span className="truncate text-muted-foreground">{placeholder}</span>;
  return (
    <>
      <PersonAvatar
        name={person.displayName}
        avatarUrl={person.avatarUrl}
        decorative
        title=""
        className="size-5 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{withoutPatronymic(person.displayName)}</span>
    </>
  );
}

/** Статичное значение поля (сотрудник записи не меняется; просмотр). */
export function StaticField({ children }: { children: ReactNode }) {
  return <div className="flex h-8 min-w-0 items-center gap-2 text-sm">{children}</div>;
}

/**
 * Сотрудник отсутствия. Отдел кадров выбирает из всего справочника (поиск),
 * руководитель — себя или подчинённого, остальные вносят только своё: поле
 * предлагает ровно тех, кому сервер разрешит добавить запись.
 */
export function EmployeeField({
  value,
  person,
  choices,
  onChange,
}: {
  value: string | null;
  person: UserListItem | null;
  /** `all` — весь справочник; список — только эти люди; `null` — выбор закрыт. */
  choices: 'all' | readonly UserListItem[] | null;
  onChange: (userId: string) => void;
}) {
  const label = ui.absences.fieldEmployee;
  if (choices === null) {
    return (
      <StaticField>
        <PersonLine person={person} placeholder={ui.common.notSet} />
      </StaticField>
    );
  }
  if (choices === 'all') {
    return (
      <PeoplePicker selectedIds={value ? [value] : []} ariaLabel={label} onToggle={onChange}>
        <button type="button" className={FIELD_TRIGGER} aria-label={label}>
          <PersonLine person={person} placeholder={ui.absences.pickEmployee} />
        </button>
      </PeoplePicker>
    );
  }
  return (
    <Select value={value ?? ''} onValueChange={onChange}>
      <SelectTrigger className="h-8 w-full" aria-label={label}>
        <SelectValue placeholder={ui.absences.pickEmployee} />
      </SelectTrigger>
      <SelectContent position="popper">
        {choices.map((user) => (
          <SelectItem key={user.id} value={user.id}>
            {withoutPatronymic(user.displayName)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Причина: значок и тон — те же, что на полосе графика. */
export function TypeField({
  value,
  types,
  onChange,
}: {
  value: AbsenceType;
  types: readonly AbsenceType[];
  onChange: (type: AbsenceType) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as AbsenceType)}>
      <SelectTrigger className="h-8 w-full" aria-label={ui.absences.fieldType}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {types.map((type) => (
          <SelectItem key={type} value={type}>
            <AbsenceTypeLabel type={type} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function AbsenceTypeLabel({ type }: { type: AbsenceType }) {
  const Icon = ABSENCE_ICONS[type];
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon
        className={cn('size-3.5 shrink-0', absenceTone(type).glyph)}
        strokeWidth={1.75}
        aria-hidden
      />
      <span className="truncate">{ui.absences.types[type]}</span>
    </span>
  );
}

/** Дата периода: наш пикер «только дата»; очистки нет — дата обязательна. */
export function DateField({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (date: string) => void;
}) {
  const date = new Date(`${value}T00:00:00`);
  return (
    <DateTimePicker
      value={date}
      onChange={(next) => {
        if (next) onChange(localDay(next));
      }}
      ariaLabel={label}
      withTime={false}
    >
      <button
        type="button"
        className={FIELD_TRIGGER}
        aria-label={`${label}: ${formatDateRu(date)}`}
      >
        <Calendar className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate tabular-nums">{formatDateRu(date)}</span>
      </button>
    </DateTimePicker>
  );
}

/** Кто замещает: клик по полю — выбор, крестик — снять. */
export function SubstituteField({
  value,
  person,
  excludeId,
  onChange,
}: {
  value: string | null;
  person: UserListItem | null;
  excludeId: string | null;
  onChange: (userId: string | null) => void;
}) {
  const label = ui.absences.fieldSubstitute;
  return (
    <div className="relative">
      <PeoplePicker
        selectedIds={value ? [value] : []}
        excludeIds={excludeId ? [excludeId] : []}
        ariaLabel={label}
        onToggle={(userId) => onChange(userId === value ? null : userId)}
      >
        <button type="button" className={cn(FIELD_TRIGGER, value && 'pr-8')} aria-label={label}>
          <PersonLine person={person} placeholder={ui.absences.noSubstitute} />
        </button>
      </PeoplePicker>
      {value ? (
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label={`${ui.common.remove}: ${label}`}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          <X className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'));
const MINUTES = Array.from({ length: 12 }, (_, index) => String(index * 5).padStart(2, '0'));

/**
 * Время частичного дня (#1097): часы и минуты — двумя списками, а не ручным
 * вводом «1700» (баг общего пикера — #1100). Пусто у обоих — весь день.
 */
export function TimeField({
  startTime,
  endTime,
  onChange,
}: {
  startTime: string;
  endTime: string;
  onChange: (next: { startTime: string; endTime: string }) => void;
}) {
  const [fromHour = '', fromMinute = ''] = startTime.split(':');
  const [toHour = '', toMinute = ''] = endTime.split(':');
  const pair = (hour: string, minute: string, fallback: string) =>
    hour ? `${hour}:${minute || '00'}` : fallback;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <TimePair
        label={ui.absences.timeFrom}
        hour={fromHour}
        minute={fromMinute}
        onChange={(hour, minute) => onChange({ startTime: pair(hour, minute, ''), endTime })}
      />
      <span className="text-muted-foreground">–</span>
      <TimePair
        label={ui.absences.timeTo}
        hour={toHour}
        minute={toMinute}
        onChange={(hour, minute) => onChange({ startTime, endTime: pair(hour, minute, '') })}
      />
      {startTime || endTime ? (
        <button
          type="button"
          onClick={() => onChange({ startTime: '', endTime: '' })}
          className="ml-1 shrink-0 rounded px-1 text-label-sm text-muted-foreground hover:text-foreground"
        >
          {ui.absences.timeAllDay}
        </button>
      ) : (
        <span className="ml-1 shrink-0 text-label-sm text-muted-foreground">
          {ui.absences.timeAllDay}
        </span>
      )}
    </div>
  );
}

function TimePair({
  label,
  hour,
  minute,
  onChange,
}: {
  label: string;
  hour: string;
  minute: string;
  onChange: (hour: string, minute: string) => void;
}) {
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      <Select value={hour} onValueChange={(next) => onChange(next, minute)}>
        <SelectTrigger className="h-8 w-16" aria-label={`${label}: ${ui.absences.hoursLabel}`}>
          <SelectValue placeholder="--" />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-64">
          {HOURS.map((item) => (
            <SelectItem key={item} value={item}>
              {item}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-muted-foreground">:</span>
      <Select value={minute} onValueChange={(next) => onChange(hour, next)}>
        <SelectTrigger className="h-8 w-16" aria-label={`${label}: ${ui.absences.minutesLabel}`}>
          <SelectValue placeholder="--" />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-64">
          {MINUTES.map((item) => (
            <SelectItem key={item} value={item}>
              {item}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  );
}
