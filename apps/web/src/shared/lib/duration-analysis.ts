import { ui } from '@nodus/contracts';

import {
  formatDuration,
  MAX_PLANNED_MINUTES,
  MAX_TIME_ENTRY_MINUTES,
  MINUTES_PER_WORKDAY,
  parseDurationDetailed,
  type DurationInvalidReason,
  type DurationParseOptions,
} from './minutes.js';

/** Один вариант быстрого выбора или уточнения в выпадающей подсказке длительности. */
export interface DurationSuggestion {
  /** Стабильный ключ пункта для React-рендера. */
  key: string;
  /** Значение в целых минутах, которое будет сохранено при выборе. */
  minutes: number;
  /** Основная подпись варианта («2 ч», «45 м», «1 ч 30 м»). */
  label: string;
  /** Дополнительное пояснение справа («по 8 ч в день», «как 1:30»). */
  note?: string;
  /** Признак основного варианта (применяется по Enter без переключения стрелками). */
  primary?: boolean;
}

/** Результат анализа текста поля длительности для отрисовки живой подсказки. */
export type DurationAnalysis =
  | { kind: 'empty' }
  | {
      kind: 'valid';
      /** Основное распознанное значение в минутах. */
      minutes: number;
      /** Каноническое представление («2 ч 45 м»). */
      canonical: string;
      /** Пояснение преобразования (например, для «1д» — «по 8 ч в день»). */
      note?: string;
      /** Варианты уточнения при неоднозначности (голое число или «1.30»). */
      suggestions: DurationSuggestion[];
    }
  | {
      kind: 'invalid';
      /** Код причины ошибки. */
      reason: Exclude<DurationInvalidReason, 'empty'>;
      /** Готовое понятное сообщение для пользователя (из i18n). */
      message: string;
    };

/** Пресеты для планового времени и кастомных полей продолжительности (до 100 000 мин). */
export const PLANNED_DURATION_PRESETS: readonly DurationSuggestion[] = [
  { key: 'preset-30m', minutes: 30, label: `30 ${ui.tasks.minutesShort}` },
  { key: 'preset-1h', minutes: 60, label: `1 ${ui.tasks.hoursShort}` },
  { key: 'preset-2h', minutes: 120, label: `2 ${ui.tasks.hoursShort}` },
  { key: 'preset-4h', minutes: 240, label: `4 ${ui.tasks.hoursShort}` },
  {
    key: 'preset-8h',
    minutes: 480,
    label: `1 ${ui.duration.daysShort}`,
    note: `8 ${ui.tasks.hoursShort}`,
  },
  {
    key: 'preset-16h',
    minutes: 960,
    label: `2 ${ui.duration.daysShort}`,
    note: `16 ${ui.tasks.hoursShort}`,
  },
];

/** Пресеты для ручного списания трудозатрат (лимит 24 ч за одну запись). */
export const TIME_ENTRY_DURATION_PRESETS: readonly DurationSuggestion[] = [
  { key: 'preset-15m', minutes: 15, label: `15 ${ui.tasks.minutesShort}` },
  { key: 'preset-30m', minutes: 30, label: `30 ${ui.tasks.minutesShort}` },
  { key: 'preset-1h', minutes: 60, label: `1 ${ui.tasks.hoursShort}` },
  { key: 'preset-2h', minutes: 120, label: `2 ${ui.tasks.hoursShort}` },
  { key: 'preset-4h', minutes: 240, label: `4 ${ui.tasks.hoursShort}` },
  { key: 'preset-8h', minutes: 480, label: `8 ${ui.tasks.hoursShort}` },
];

/** Форматирует минуты с каноническими русскими сокращениями из i18n. */
export function formatDurationRu(minutes: number): string {
  return formatDuration(minutes, ui.tasks.hoursShort, ui.tasks.minutesShort);
}

/** Возвращает пресеты, подходящие под действующий максимум поля. */
export function presetsForMaxMinutes(maxMinutes: number | null): readonly DurationSuggestion[] {
  const source =
    maxMinutes !== null && maxMinutes <= MAX_TIME_ENTRY_MINUTES
      ? TIME_ENTRY_DURATION_PRESETS
      : PLANNED_DURATION_PRESETS;
  return maxMinutes === null ? source : source.filter((item) => item.minutes <= maxMinutes);
}

/** Преобразует причину ошибки разбора в понятное сообщение для пользователя. */
export function durationErrorMessage(
  reason: Exclude<DurationInvalidReason, 'empty'>,
  maxMinutes: number | null = MAX_PLANNED_MINUTES,
): string {
  switch (reason) {
    case 'zero':
      return ui.duration.errorZero;
    case 'minutes_overflow':
      return ui.duration.errorMinutesOverflow;
    case 'seconds_unsupported':
      return ui.duration.errorSecondsUnsupported;
    case 'over_limit': {
      if (maxMinutes !== null && maxMinutes <= MAX_TIME_ENTRY_MINUTES) {
        return ui.tasks.minutesOverLimit;
      }
      const cap = formatDurationRu(maxMinutes ?? MAX_PLANNED_MINUTES);
      return `${ui.duration.errorOverMaxPrefix} ${cap}`;
    }
    case 'format':
      return ui.tasks.minutesInvalid;
  }
}

/** Строит список вариантов уточнения для голого целого числа («2», «24», «45»). */
function buildBareSuggestions(
  n: number,
  primaryMinutes: number,
  maxMinutes: number | null,
): DurationSuggestion[] {
  const fits = (m: number) => m > 0 && (maxMinutes === null || m <= maxMinutes);
  const candidates: DurationSuggestion[] = [];
  const pushUnique = (item: DurationSuggestion) => {
    if (!fits(item.minutes)) return;
    if (candidates.some((existing) => existing.minutes === item.minutes)) return;
    candidates.push(item);
  };

  // Первым всегда идёт вариант, который применится по Enter.
  pushUnique({
    key: `bare-primary-${primaryMinutes}`,
    minutes: primaryMinutes,
    label: formatDurationRu(primaryMinutes),
    primary: true,
  });

  // Предлагаем часы и минуты как быстрые альтернативы.
  pushUnique({
    key: `bare-h-${n}`,
    minutes: n * 60,
    label: formatDurationRu(n * 60),
  });
  pushUnique({
    key: `bare-m-${n}`,
    minutes: n,
    label: formatDurationRu(n),
  });

  // Для небольших чисел (1..30) предлагаем рабочие дни по 8 часов, если умещаются в лимит.
  if (n <= 30) {
    const workdayMinutes = n * MINUTES_PER_WORKDAY;
    pushUnique({
      key: `bare-d-${n}`,
      minutes: workdayMinutes,
      label: formatDurationRu(workdayMinutes),
      note: `${n} ${ui.duration.daysShort} · ${ui.duration.workdayNote}`,
    });
  }

  return candidates;
}

/**
 * Анализирует текущий текст в поле длительности и готовит данные для живой
 * подсказки: предпросмотр, варианты уточнения единиц/формата или точную ошибку.
 */
export function analyzeDuration(raw: string, options: DurationParseOptions = {}): DurationAnalysis {
  const maxMinutes = options.maxMinutes === undefined ? MAX_PLANNED_MINUTES : options.maxMinutes;
  const parsed = parseDurationDetailed(raw, options);

  if (!parsed.ok) {
    if (parsed.reason === 'empty') return { kind: 'empty' };
    return {
      kind: 'invalid',
      reason: parsed.reason,
      message: durationErrorMessage(parsed.reason, maxMinutes),
    };
  }

  const canonical = formatDurationRu(parsed.minutes);
  let note: string | undefined;
  if (parsed.usedWorkweek) note = ui.duration.workweekNote;
  else if (parsed.usedWorkday) note = ui.duration.workdayNote;

  const suggestions: DurationSuggestion[] = [];

  if (parsed.kind === 'bare' && parsed.bareNumber !== undefined && parsed.bareNumber > 0) {
    suggestions.push(...buildBareSuggestions(parsed.bareNumber, parsed.minutes, maxMinutes));
  } else if (parsed.kind === 'decimal' && parsed.decimalClockHint) {
    const hint = parsed.decimalClockHint;
    const clockText = `${hint.hours}:${String(hint.minutesPart).padStart(2, '0')}`;
    suggestions.push(
      {
        key: `dec-primary-${parsed.minutes}`,
        minutes: parsed.minutes,
        label: canonical,
        note: ui.duration.decimalHoursNote,
        primary: true,
      },
      {
        key: `dec-clock-${hint.clockMinutes}`,
        minutes: hint.clockMinutes,
        label: formatDurationRu(hint.clockMinutes),
        note: `${ui.duration.clockAlternativePrefix} ${clockText}`,
      },
    );
  }

  return {
    kind: 'valid',
    minutes: parsed.minutes,
    canonical,
    note,
    suggestions,
  };
}
