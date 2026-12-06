/**
 * Единый разбор и форматирование длительности для всего портала (#311, #1009, #1265).
 * Поддерживает русские и английские единицы (недели, рабочие дни 8 ч, часы, минуты),
 * составные записи («2ч 45м», «2 часа 45 минут», «2ч 45», «1д 2ч»), разделители
 * «:», «-», «/», десятичные часы («1.5», «1,5») и голые числа.
 */

/** Предел планового времени и кастомных полей duration, минут (1 666 ч 40 м). */
export const MAX_PLANNED_MINUTES = 100_000;

/** Предел одной ручной записи списания трудозатрат, минут (24 часа). */
export const MAX_TIME_ENTRY_MINUTES = 1440;

/** Число минут в одном стандартном рабочем дне (8 часов). */
export const MINUTES_PER_WORKDAY = 480;

/** Число минут в одной стандартной рабочей неделе (5 дней × 8 часов = 40 часов). */
export const MINUTES_PER_WORKWEEK = 2400;

/** Режим трактовки голого целого числа без букв и разделителей. */
export type BareNumberMode = 'smart' | 'hours';

/** Параметры разбора строки длительности. */
export interface DurationParseOptions {
  /** Верхняя граница в минутах (`null` — без ограничения; по умолчанию MAX_PLANNED_MINUTES). */
  maxMinutes?: number | null;
  /** Допускать ли нулевое значение (нужно в фильтрах диапазона, по умолчанию `false`). */
  allowZero?: boolean;
  /** Правило для голого целого: `smart` (≤ 12 ч, > 12 м) или `hours` (всегда часы). */
  bareNumberMode?: BareNumberMode;
}

/** Вид распознанной записи длительности (нужен анализатору подсказок). */
export type DurationMatchKind = 'units' | 'clock' | 'separator' | 'decimal' | 'bare';

/** Причина отказа разбора строки длительности. */
export type DurationInvalidReason =
  'empty' | 'format' | 'zero' | 'minutes_overflow' | 'seconds_unsupported' | 'over_limit';

/** Детали десятичной записи «X.MM» / «X,MM» для детекции путаницы с «X:MM». */
export interface DecimalClockHint {
  /** Целые часы до точки/запятой. */
  hours: number;
  /** Двузначная дробная часть (01..59), которую часто вводят вместо минут. */
  minutesPart: number;
  /** Значение в минутах, если пользователь имел в виду «hours:minutesPart». */
  clockMinutes: number;
}

/** Подробный результат разбора строки длительности. */
export type DurationParseResult =
  | {
      ok: true;
      /** Итоговая длительность в целых минутах. */
      minutes: number;
      /** Способ, которым строка была распознана. */
      kind: DurationMatchKind;
      /** Использовались ли в записи рабочие дни (8 ч). */
      usedWorkday: boolean;
      /** Использовались ли в записи рабочие недели (40 ч). */
      usedWorkweek: boolean;
      /** Исходное целое число для `kind === 'bare'`. */
      bareNumber?: number;
      /** Подсказка альтернативной трактовки для `kind === 'decimal'` вида `1.30`. */
      decimalClockHint?: DecimalClockHint;
    }
  | {
      ok: false;
      /** Причина, по которой ввод не принят. */
      reason: DurationInvalidReason;
      /** Разобранное число минут до отсечения по потолку (для `over_limit`). */
      parsedMinutes?: number;
      /** Действующий предел минут (для `over_limit`). */
      maxMinutes?: number;
    };

/** Поддерживаемые ключи единиц времени. */
type UnitKey = 'w' | 'd' | 'h' | 'm';

/** Соответствие текстовых обозначений единицам измерения. */
const UNIT_MAP: Record<string, UnitKey> = {
  н: 'w',
  нед: 'w',
  неделя: 'w',
  недели: 'w',
  недель: 'w',
  неделю: 'w',
  w: 'w',
  wk: 'w',
  wks: 'w',
  week: 'w',
  weeks: 'w',
  д: 'd',
  дн: 'd',
  день: 'd',
  дня: 'd',
  дней: 'd',
  d: 'd',
  day: 'd',
  days: 'd',
  ч: 'h',
  час: 'h',
  часа: 'h',
  часов: 'h',
  чс: 'h',
  h: 'h',
  hr: 'h',
  hrs: 'h',
  hour: 'h',
  hours: 'h',
  м: 'm',
  мин: 'm',
  минута: 'm',
  минуты: 'm',
  минут: 'm',
  минуту: 'm',
  m: 'm',
  min: 'm',
  mins: 'm',
  minute: 'm',
  minutes: 'm',
};

/** Коэффициент перевода каждой единицы в минуты. */
const UNIT_MULTIPLIER: Record<UnitKey, number> = {
  w: MINUTES_PER_WORKWEEK,
  d: MINUTES_PER_WORKDAY,
  h: 60,
  m: 1,
};

/** Признак упоминания секунд в строке (например, «30с», «15 сек», «1м 20s»). */
const SECONDS_TOKEN_RE =
  /(?:^|[\s,+])(\d+(?:[.,]\d+)?)\s*(?:с|сек|секунда|секунды|секунд|секунду|s|sec|secs|second|seconds)\.?(?=$|[\s,+])/i;

/** Разбор записи с двоеточием «ч:мм» (допускает 1–5 цифр часов и 1–2 цифры минут). */
const CLOCK_RE = /^(\d{1,5}):(\d{1,2})$/;

/** Разбор записи через дефис или слэш «ч-мм» / «ч/мм» (строго 2 цифры минут). */
const SEPARATOR_RE = /^(\d{1,5})\s*[-/]\s*(\d{2})$/;

/** Разбор десятичного числа без букв («1.5», «1,30»). */
const DECIMAL_RE = /^(\d+)[.,](\d+)$/;

/** Разбор голого целого числа без букв и разделителей («2», «45»). */
const BARE_INT_RE = /^\d+$/;

/** Проверка границ разобранного числа минут. */
function checkBounds(
  minutes: number,
  options: Required<Pick<DurationParseOptions, 'allowZero'>> & { maxMinutes: number | null },
):
  | { ok: true; minutes: number }
  | { ok: false; reason: 'zero' | 'over_limit'; parsedMinutes?: number; maxMinutes?: number } {
  if (!Number.isFinite(minutes) || minutes < 0) {
    return { ok: false, reason: 'zero' };
  }
  if (minutes === 0) {
    return options.allowZero ? { ok: true, minutes: 0 } : { ok: false, reason: 'zero' };
  }
  if (options.maxMinutes !== null && minutes > options.maxMinutes) {
    return {
      ok: false,
      reason: 'over_limit',
      parsedMinutes: minutes,
      maxMinutes: options.maxMinutes,
    };
  }
  return { ok: true, minutes };
}

/** Разбирает составное выражение с единицами («2ч 45м», «2 часа и 15 минут», «1д 2ч 30»). */
function parseUnitsExpression(
  normalized: string,
  bounds: { allowZero: boolean; maxMinutes: number | null },
): DurationParseResult | null {
  // Десятичную запятую внутри числа переводим в точку, не трогая запятую-разделитель («2ч, 30м»).
  const withDecimalDot = normalized.replace(/(\d),(\d)/g, '$1.$2');
  const hasPlus = withDecimalDot.includes('+');
  // Мягкие соединители между частями заменяем на пробел.
  const cleaned = withDecimalDot
    .replace(/\s+и\s+/g, ' ')
    .replace(/[,+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokenRe = /(\d+(?:\.\d+)?)\s*([a-zа-яё]+\.?)?/gi;
  let cursor = 0;
  let totalMinutes = 0;
  let tokenCount = 0;
  let hasHour = false;
  let hasMinute = false;
  let usedWorkday = false;
  let usedWorkweek = false;
  const seenUnits = new Set<UnitKey>();

  for (const match of cleaned.matchAll(tokenRe)) {
    // Любой нераспознанный текст между токенами означает неверный формат.
    const between = cleaned.slice(cursor, match.index).trim();
    if (between.length > 0) return null;
    cursor = (match.index ?? 0) + match[0].length;

    const rawNum = match[1];
    const rawUnit = match[2]?.replace(/\.$/, '') ?? '';
    if (!rawNum) return null;

    if (!rawUnit) {
      // Хвостовое целое число без единицы после часов — минуты («2ч 45», «1h30»).
      const isLast = cleaned.slice(cursor).trim().length === 0;
      if (!isLast || !hasHour || hasMinute || rawNum.includes('.')) return null;
      const trailingMinutes = Number(rawNum);
      if (trailingMinutes >= 60) {
        return { ok: false, reason: 'minutes_overflow' };
      }
      totalMinutes += trailingMinutes;
      hasMinute = true;
      tokenCount += 1;
      continue;
    }

    const unit = UNIT_MAP[rawUnit];
    if (!unit) return null;
    // Дробные минуты не поддерживаются — минимальный шаг 1 минута.
    if (unit === 'm' && rawNum.includes('.')) return null;
    // Повтор одинаковой единицы допустим только при явном сложении через «+».
    if (!hasPlus && seenUnits.has(unit)) return null;

    seenUnits.add(unit);
    if (unit === 'h') hasHour = true;
    if (unit === 'm') hasMinute = true;
    if (unit === 'd') usedWorkday = true;
    if (unit === 'w') usedWorkweek = true;

    totalMinutes += Math.round(Number(rawNum) * UNIT_MULTIPLIER[unit]);
    tokenCount += 1;
  }

  // Хвост после последнего токена не должен содержать посторонних символов.
  if (tokenCount === 0 || cleaned.slice(cursor).trim().length > 0) return null;

  const checked = checkBounds(totalMinutes, bounds);
  if (!checked.ok) return checked;
  return {
    ok: true,
    minutes: checked.minutes,
    kind: 'units',
    usedWorkday,
    usedWorkweek,
  };
}

/**
 * Подробно разбирает строку длительности, возвращая либо целые минуты и
 * метаданные распознавания, либо точную причину отказа.
 */
export function parseDurationDetailed(
  raw: string,
  options: DurationParseOptions = {},
): DurationParseResult {
  const maxMinutes = options.maxMinutes === undefined ? MAX_PLANNED_MINUTES : options.maxMinutes;
  const allowZero = options.allowZero ?? false;
  const bareNumberMode = options.bareNumberMode ?? 'smart';
  const bounds = { allowZero, maxMinutes };

  const normalized = raw
    .replace(/[\u00a0\u202f]/g, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return { ok: false, reason: 'empty' };
  if (normalized.startsWith('-')) return { ok: false, reason: 'format' };

  // 1. Секунды — отдельное дружелюбное пояснение вместо общей ошибки формата.
  if (SECONDS_TOKEN_RE.test(normalized)) {
    return { ok: false, reason: 'seconds_unsupported' };
  }

  // 2. Двоеточие «ч:мм» (вкл. «1:5», «0:45», «100:30»).
  const clockMatch = CLOCK_RE.exec(normalized);
  if (clockMatch) {
    const hours = Number(clockMatch[1]);
    const mins = Number(clockMatch[2]);
    if (mins >= 60) return { ok: false, reason: 'minutes_overflow' };
    const checked = checkBounds(hours * 60 + mins, bounds);
    if (!checked.ok) return checked;
    return {
      ok: true,
      minutes: checked.minutes,
      kind: 'clock',
      usedWorkday: false,
      usedWorkweek: false,
    };
  }

  // 3. Дефис и слэш «ч-мм» / «ч/мм» (строго две цифры минут).
  const sepMatch = SEPARATOR_RE.exec(normalized);
  if (sepMatch) {
    const hours = Number(sepMatch[1]);
    const mins = Number(sepMatch[2]);
    if (mins >= 60) return { ok: false, reason: 'minutes_overflow' };
    const checked = checkBounds(hours * 60 + mins, bounds);
    if (!checked.ok) return checked;
    return {
      ok: true,
      minutes: checked.minutes,
      kind: 'separator',
      usedWorkday: false,
      usedWorkweek: false,
    };
  }

  // 4. Десятичные часы без букв («1.5», «1,5», «1.30»).
  const decMatch = DECIMAL_RE.exec(normalized);
  if (decMatch) {
    const intPart = decMatch[1] ?? '0';
    const fracPart = decMatch[2] ?? '0';
    const hoursFloat = Number(`${intPart}.${fracPart}`);
    const total = Math.round(hoursFloat * 60);
    const checked = checkBounds(total, bounds);
    if (!checked.ok) return checked;

    let decimalClockHint: DecimalClockHint | undefined;
    if (fracPart.length === 2) {
      const minutesPart = Number(fracPart);
      if (minutesPart >= 1 && minutesPart <= 59) {
        const clockMinutes = Number(intPart) * 60 + minutesPart;
        if (
          clockMinutes !== checked.minutes &&
          (maxMinutes === null || clockMinutes <= maxMinutes)
        ) {
          decimalClockHint = { hours: Number(intPart), minutesPart, clockMinutes };
        }
      }
    }

    return {
      ok: true,
      minutes: checked.minutes,
      kind: 'decimal',
      usedWorkday: false,
      usedWorkweek: false,
      decimalClockHint,
    };
  }

  // 5. Голое целое число без букв и разделителей.
  if (BARE_INT_RE.test(normalized)) {
    const bareNumber = Number(normalized);
    const total =
      bareNumberMode === 'hours' ? bareNumber * 60 : bareNumber > 12 ? bareNumber : bareNumber * 60;
    const checked = checkBounds(total, bounds);
    if (!checked.ok) return checked;
    return {
      ok: true,
      minutes: checked.minutes,
      kind: 'bare',
      usedWorkday: false,
      usedWorkweek: false,
      bareNumber,
    };
  }

  // 6. Выражения с русскими/английскими единицами («2ч 45м», «1д 2ч», «2ч 45»).
  const unitsResult = parseUnitsExpression(normalized, bounds);
  if (unitsResult) return unitsResult;

  return { ok: false, reason: 'format' };
}

/**
 * Разбирает строку длительности в целые минуты или `null`, если строка пустая,
 * не распознана либо выходит за допустимые пределы.
 */
export function parseDuration(raw: string, options?: DurationParseOptions): number | null {
  const result = parseDurationDetailed(raw, options);
  return result.ok ? result.minutes : null;
}

/**
 * Форматирует минуты в деловую запись «1 ч 30 м» / «45 м» / «2 ч»
 * (для таблиц и счётчиков используется `formatDurationClock` → «1:30»).
 */
export function formatDuration(minutes: number, h: string, m: string): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (hours === 0) return `${rest} ${m}`;
  return rest === 0 ? `${hours} ${h}` : `${hours} ${h} ${rest} ${m}`;
}

/**
 * Форматирует минуты в компактную запись «ч:мм» (90 → «1:30», 45 → «0:45»).
 */
export function formatDurationClock(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${hours}:${String(rest).padStart(2, '0')}`;
}
