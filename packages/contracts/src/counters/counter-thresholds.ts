import { companyDate, DEFAULT_COMPANY_TIMEZONE } from '../time/company-time.js';

/**
 * Единая таблица порогов счётчиков портала (#1416).
 * Все «магические числа» сроков и застоя собраны в одном месте и разделяются
 * между API, воркерами и вебом. Для сроков («скоро срок») шаг считается
 * по рабочим дням (Пн–Пт), чтобы в пятницу уже были видны понедельничные сроки.
 */
export const COUNTER_THRESHOLDS = {
  /** За сколько календарных часов (эквивалент 1 рабочего дня) до срока задача
   *  начинает подсвечиваться красным у текущего держателя шага. */
  TASK_DEADLINE_SOON_HOURS: 24,
  /** За сколько календарных часов (эквивалент 1 рабочего дня) до срока ответа
   *  письмо начинает подсвечиваться красным у исполнителя и расписавшего. */
  LETTER_DEADLINE_SOON_HOURS: 24,
  /** Через сколько часов незарегистрированное новое входящее или исходящее
   *  «Готово к отправке» краснеет у канцелярии. */
  LETTER_NEW_STALE_HOURS: 24,
  /** Через сколько часов проект, ожидающий ручной кнопки руководства, краснеет. */
  PROJECT_MANUAL_STEP_STALE_HOURS: 24,
  /** За сколько часов (эквивалент 1 рабочего дня) до начала встречи неотвеченное приглашение краснеет (#1495). */
  CALENDAR_INVITE_SOON_HOURS: 24,
  /** За сколько часов (эквивалент 1 рабочего дня) до начала брони заявка на ресурс краснеет (#1495). */
  RESOURCE_BOOKING_SOON_HOURS: 24,
  /** Через сколько часов заявка на ресурс, ожидающая решения ответственного, краснеет (#1495). */
  RESOURCE_BOOKING_STALE_HOURS: 24,
} as const;

/** Граница «скоро срок» по рабочим дням в часовом поясе компании. */
export interface WorkdayDeadlineCutoff {
  /** Календарная дата `YYYY-MM-DD` (включительно) для DATE-полей вроде `responseDeadline`. */
  dateIso: string;
  /** Конец этой даты `23:59:59.999` в часовом поясе компании (UTC Date) для `Timestamptz`. */
  endUtc: Date;
}

/** Прибавляет `days` календарных дней к дате `YYYY-MM-DD` и возвращает её же + день недели (0=Вс..6=Сб). */
function addCalendarDay(dateIso: string, delta: number): { dateIso: string; dow: number } {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  const iso = dt.toISOString().slice(0, 10);
  return { dateIso: iso, dow: dt.getUTCDay() };
}

/**
 * Вычисляет UTC-границу конца указанной календарной даты (`YYYY-MM-DD`) в заданном поясе.
 * Итеративно выравнивает смещение пояса на этот день (корректно для любых IANA-зон, включая `Europe/Minsk`).
 */
function endOfCompanyDayUtc(dateIso: string, timeZone: string): Date {
  const next = addCalendarDay(dateIso, 1).dateIso;
  const [y, m, d] = next.split('-').map(Number);
  // Начинаем с UTC-полночи следующего дня и вычитаем локальное смещение этого дня.
  const guess = new Date(Date.UTC(y!, m! - 1, d!, 0, 0, 0, 0));
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(guess);
  const num = (t: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === t)?.value ?? 0);
  const localAsUtc = Date.UTC(
    num('year'),
    num('month') - 1,
    num('day'),
    num('hour') === 24 ? 0 : num('hour'),
    num('minute'),
    num('second'),
  );
  const offsetMs = localAsUtc - guess.getTime();
  // Полночь следующего дня в часовом поясе компании минус 1 мс = 23:59:59.999 целевого дня.
  return new Date(guess.getTime() - offsetMs - 1);
}

/**
 * Возвращает границу «скоро срок» на `hours` вперёд по рабочим дням (Пн–Пт)
 * в часовом поясе компании:
 * - Пн–Чт (+24ч → +1 рабочий день): завтра до конца дня;
 * - Пятница (+24ч → +1 рабочий день): понедельник до конца дня (выходные пропускаются);
 * - Суббота/Воскресенье (+24ч → +1 рабочий день): понедельник до конца дня.
 */
export function workdayDeadlineCutoff(
  now: Date = new Date(),
  hours: number = COUNTER_THRESHOLDS.TASK_DEADLINE_SOON_HOURS,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): WorkdayDeadlineCutoff {
  const workdays = Math.max(1, Math.ceil(hours / 24));
  let cur = companyDate(now, timeZone);
  let remaining = workdays;
  while (remaining > 0) {
    const next = addCalendarDay(cur, 1);
    cur = next.dateIso;
    // Пропускаем субботу (6) и воскресенье (0).
    if (next.dow !== 0 && next.dow !== 6) {
      remaining -= 1;
    }
  }
  return {
    dateIso: cur,
    endUtc: endOfCompanyDayUtc(cur, timeZone),
  };
}

/**
 * Возвращает границу «застоя» (`now - hours`): запись, ожидающая действия
 * с момента `<= cutoff`, считается просрочившей ожидание и переходит в красный уровень.
 */
export function staleThresholdCutoff(now: Date = new Date(), hours: number): Date {
  return new Date(now.getTime() - hours * 3_600_000);
}
