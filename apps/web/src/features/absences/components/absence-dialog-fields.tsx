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
import { formatDateRu, parseIsoDate } from '../../../shared/ui/date-time-grid.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { PeoplePicker } from '../../../shared/ui/people-picker.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';

/** Минимум данных о сотруднике для отображения в полях формы (подходит и `UserRef`). */
export type PersonBadgeInfo = Pick<UserListItem, 'displayName' | 'avatarUrl'>;

/** Поле-триггер окна: тот же вид, что у полей проекта и задачи. */
export const FIELD_TRIGGER =
  'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm transition-colors hover:bg-accent/40 dark:bg-transparent';

function PersonLine({
  person,
  placeholder,
}: {
  person: PersonBadgeInfo | null;
  placeholder: string;
}) {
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
  person: PersonBadgeInfo | null;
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

/** Дата периода: наш пикер с опциональным временем (для одного дня); очистки нет — дата обязательна. */
export function DateField({
  value,
  label,
  onChange,
  time,
  defaultTime = '09:00',
  onTimeChange,
}: {
  value: string;
  label: string;
  onChange: (date: string) => void;
  /** Время внутри пикера (под календарём) — для частичного дня (`undefined` скрывает время). */
  time?: string;
  /** Дефолтное время для отображения в однодневном режиме («Начало» `09:00`, «Окончание» `18:00`). */
  defaultTime?: string;
  onTimeChange?: (time: string) => void;
}) {
  const withTime = time !== undefined;
  const displayedTime = withTime ? time || defaultTime : undefined;
  const parsed = parseIsoDate(value) ?? new Date();
  const [hours = 0, minutes = 0] = displayedTime ? displayedTime.split(':').map(Number) : [0, 0];
  const date = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), hours, minutes);
  const pad = (part: number) => String(part).padStart(2, '0');
  const displayLabel = displayedTime
    ? `${formatDateRu(date)}, ${displayedTime}`
    : formatDateRu(date);
  return (
    <DateTimePicker
      value={date}
      onChange={(next) => {
        if (!next) return;
        const nextDay = localDay(next);
        const nextTime = `${pad(next.getHours())}:${pad(next.getMinutes())}`;
        // Вызываем onChange и onTimeChange раздельно: клик по дню не перезаписывает
        // «весь день» дефолтным временем, а правка времени не сдвигает дату.
        if (nextDay !== value) onChange(nextDay);
        if (withTime && nextTime !== displayedTime) onTimeChange?.(nextTime);
      }}
      ariaLabel={label}
      withTime={withTime}
    >
      <button type="button" className={FIELD_TRIGGER} aria-label={`${label}: ${displayLabel}`}>
        <Calendar className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate tabular-nums">{displayLabel}</span>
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
  person: PersonBadgeInfo | null;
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
          data-compact-btn=""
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
