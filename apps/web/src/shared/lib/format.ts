import { ui } from '@nodus/contracts';

import { localDayDiff } from './local-day.js';

/** Размер файла человеком (чип вложения): «367 КБ», «2,4 МБ».
 *  Единицы — из i18n (I15); ЕДИНЫЙ порог КБ/МБ на весь продукт (аудит #45:
 *  локальный formatSize письма делил по 1000 — один файл показывал разный
 *  размер в чате и в письме). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${ui.common.sizeB}`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} ${ui.common.sizeKb}`;
  return `${(kb / 1024).toFixed(1).replace('.', ',')} ${ui.common.sizeMb}`;
}

/** Объём хранилища человеком (Б / КБ / МБ / ГБ / ТБ, #1238): для дашборда и таблиц диска. */
export function formatStorageBytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024) return `${Math.round(safe)} ${ui.common.sizeB}`;
  const kb = safe / 1024;
  if (kb < 1024) return `${Math.round(kb)} ${ui.common.sizeKb}`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1).replace('.', ',')} ${ui.common.sizeMb}`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(gb >= 100 ? 0 : 1).replace('.', ',')} ${ui.common.sizeGb}`;
  return `${(gb / 1024).toFixed(2).replace('.', ',')} ${ui.common.sizeTb}`;
}

/** Длительность ролика человеком: M:SS (у роликов от часа — H:MM:SS).
 *  Один формат на весь продукт: бейдж плитки чата и время в полосе
 *  управления кинозала (#1054). */
export function formatVideoDuration(durationMs: number): string {
  const total = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Часы:минуты для трудозатрат (I14): 95 → «1:35». */
export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** Безопасное форматирование через кэшированный Intl-форматтер (#1431). */
function formatWith(
  iso: string,
  getFormatter: () => Intl.DateTimeFormat,
  fallback: (d: Date) => string,
): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? fallback(date) : getFormatter().format(date);
}

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
};
const DATE_OPTIONS: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
/** Паттерн календарной даты без времени (`YYYY-MM-DD`). */
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Опции календарной даты в UTC: исключает сдвиг на −1 день в западных часовых поясах. */
const DATE_UTC_OPTIONS: Intl.DateTimeFormatOptions = { ...DATE_OPTIONS, timeZone: 'UTC' };
const dateUtcFormat = new Intl.DateTimeFormat('ru-RU', DATE_UTC_OPTIONS);
const LIST_DAY_MONTH_YEAR_UTC_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
};
const listDayMonthYearUtcFormat = new Intl.DateTimeFormat('ru-RU', LIST_DAY_MONTH_YEAR_UTC_OPTIONS);
const DATE_TIME_COMPACT_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};
const DATE_TIME_SHORT_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};
const LIST_DAY_MONTH_OPTIONS: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit' };
const LIST_DAY_MONTH_YEAR_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
};

const dateTimeFormat = zonedFormatterFactory('ru-RU', DATE_TIME_OPTIONS);
const dateFormat = zonedFormatterFactory('ru-RU', DATE_OPTIONS);
const dateTimeCompactFormat = zonedFormatterFactory('ru-RU', DATE_TIME_COMPACT_OPTIONS);
const dateTimeShortFormat = zonedFormatterFactory('ru-RU', DATE_TIME_SHORT_OPTIONS);
const listDayMonthFormat = zonedFormatterFactory('ru-RU', LIST_DAY_MONTH_OPTIONS);
const listDayMonthYearFormat = zonedFormatterFactory('ru-RU', LIST_DAY_MONTH_YEAR_OPTIONS);

/** Дата/время в русской деловой форме: в текущем году — «3 сентября, 17:00»,
 *  в другом году — «03.09.2027, 17:00» (#2078). */
export function formatDateTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime()) && date.getFullYear() !== now.getFullYear()) {
    return dateTimeShortFormat().format(date);
  }
  return formatWith(iso, dateTimeFormat, (d) => d.toLocaleString('ru-RU', DATE_TIME_OPTIONS));
}

/** Дата без года (строго «3 сентября», например день рождения #999).
 *  Календарные строки `YYYY-MM-DD` форматируются в UTC. */
export function formatDayMonth(iso: string): string {
  if (DATE_ONLY_RE.test(iso)) {
    return formatWith(
      iso,
      () => dateUtcFormat,
      (d) => d.toLocaleDateString('ru-RU', DATE_UTC_OPTIONS),
    );
  }
  return formatWith(iso, dateFormat, (d) => d.toLocaleDateString('ru-RU', DATE_OPTIONS));
}

/** Дата в русской деловой форме: в текущем году — «3 сентября»,
 *  в другом году — «03.09.2027» (#2078). Календарные строки `YYYY-MM-DD` форматируются в UTC. */
export function formatDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (DATE_ONLY_RE.test(iso)) {
    if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() !== now.getFullYear()) {
      return listDayMonthYearUtcFormat.format(date);
    }
    return formatWith(
      iso,
      () => dateUtcFormat,
      (d) => d.toLocaleDateString('ru-RU', DATE_UTC_OPTIONS),
    );
  }
  if (!Number.isNaN(date.getTime()) && date.getFullYear() !== now.getFullYear()) {
    return listDayMonthYearFormat().format(date);
  }
  return formatWith(iso, dateFormat, (d) => d.toLocaleDateString('ru-RU', DATE_OPTIONS));
}

/** Дата с годом для кадровых полей, где год несёт смысл (дата приёма —
 *  стаж): «3 сентября 2021». Год берётся у того же локального дня, что и
 *  день/месяц; «г.» не дописывается (#999). */
export function formatDateWithYear(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return `${date.toLocaleDateString('ru-RU', DATE_OPTIONS)} ${date.getFullYear()}`;
  }
  return `${dateFormat().format(date)} ${date.getFullYear()}`;
}

/**
 * Форматтер по требованию — с памятью, но не дольше часового пояса.
 * `toLocaleTimeString` строит свой `Intl.DateTimeFormat` на каждый вызов
 * (~0,3 мс), а лента зовёт «время» на каждую строку (#1134: возвращение в
 * беседу — сотни вызовов за один рендер), поэтому форматтер один на модуль.
 * Но `Intl` запоминает часовой пояс на момент создания (ECMA-402: без опции
 * `timeZone` берётся пояс по умолчанию), а вкладка живёт днями — при смене
 * пояса (переезд, переход на летнее/зимнее время) форматтер пересоздаётся,
 * иначе метки одной сессии показывали бы разное время. Замер смещения —
 * 0,09 мкс против 31 мкс построения форматтера (Chromium 156).
 */
export function zonedFormatterFactory(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): () => Intl.DateTimeFormat {
  let format = new Intl.DateTimeFormat(locale, options);
  let offset = new Date().getTimezoneOffset();
  return () => {
    const current = new Date().getTimezoneOffset();
    if (current !== offset) {
      offset = current;
      format = new Intl.DateTimeFormat(locale, options);
    }
    return format;
  };
}

/** Опции времени и форматтер — один на модуль. */
const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const timeFormat = zonedFormatterFactory('ru-RU', TIME_OPTIONS);

export function formatTime(iso: string): string {
  const date = new Date(iso);
  // Битая дата: форматтер бросит RangeError — а раньше выходила строка.
  return Number.isNaN(date.getTime())
    ? date.toLocaleTimeString('ru-RU', TIME_OPTIONS)
    : timeFormat().format(date);
}

/** Компактная дата/время для тесных карточек (канбан, превью ссылки, многодневный лог):
 *  в текущем году — «12.11, 14:00», в другом году — «12.11.2027, 14:00» (#2078). */
export function formatDateTimeCompact(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime()) && date.getFullYear() !== now.getFullYear()) {
    return dateTimeShortFormat().format(date);
  }
  return formatWith(iso, dateTimeCompactFormat, (d) =>
    d.toLocaleString('ru-RU', DATE_TIME_COMPACT_OPTIONS),
  );
}

/** Короткая дата «ДД.ММ» (или «ДД.ММ.ГГГГ» для другого года) для диапазона дат в пачке логов. */
export function formatDayShort(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.getFullYear() === now.getFullYear()
    ? listDayMonthFormat().format(date)
    : listDayMonthYearFormat().format(date);
}

/** Метка времени в СПИСКАХ (беседы, уведомления; модель Битрикс24, вердикт
 *  владельца 11.11.2026): сегодня — «14:25», вчера — «Вчера», 2–6 дней
 *  назад — сокращённый день недели («Ср»), 7+ дней этого года — «03.09»,
 *  прошлые годы — «03.09.2025». «Последние 7 дней» — скользящее окно,
 *  границы дня — локальные (не UTC, #782); `now` инжектируется для
 *  детерминированных тестов. */
export function formatListTimestamp(iso: string, now: Date = new Date()): string {
  const day = new Date(iso);
  // Защита от битой ISO-строки (W16-30): иначе `Intl.DateTimeFormat.format(Invalid Date)` бросает RangeError.
  if (Number.isNaN(day.getTime()) || Number.isNaN(now.getTime())) return '';
  const diffDays = localDayDiff(iso, now);
  // Сегодня и «будущее» (расхождение часов пользователя и сервера) — время.
  if (diffDays <= 0) return formatTime(iso);
  if (diffDays === 1) return ui.common.dateYesterday;
  if (diffDays < 7) {
    // Сокращённые дни недели — из i18n (I15): «Пн», «Вт», … (getDay: 0 — Вс).
    return ui.common.weekdaysShort[(day.getDay() + 6) % 7] ?? '';
  }
  const sameYear = day.getFullYear() === now.getFullYear();
  return sameYear ? listDayMonthFormat().format(day) : listDayMonthYearFormat().format(day);
}

/** Компактная дата/время для таблиц (моно-колонки): «03.09.2026, 17:00». */
export function formatDateTimeShort(iso: string): string {
  return formatWith(iso, dateTimeShortFormat, (d) =>
    d.toLocaleString('ru-RU', DATE_TIME_SHORT_OPTIONS),
  );
}

/** Русская плюральная форма числа: plural(5, ['письмо','письма','писем']) → 'писем'.
 *  Формы передаются из i18n (I15), не хардкодом в компонентах. */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const abs = Math.abs(n) % 100;
  const digit = abs % 10;
  if (abs > 10 && abs < 20) return forms[2] ?? '';
  if (digit > 1 && digit < 5) return forms[1] ?? '';
  if (digit === 1) return forms[0] ?? '';
  return forms[2] ?? '';
}

/** Паттерн отчества в последнем токене исторических ФИО (без скобок, #1589). */
const PATRONYMIC_TOKEN_RE =
  /^(?!.*[()]).*(?:ович|евич|овна|евна|ична|инична|улы|оглы|кызы)$|^(?:ильич|кузьмич|фомич|лукич|никитич|саввич|яковлевич)$/i;

/** Разбивает ФИО и отделяет отчество только если последний токен действительно отчество (#1589). */
function splitWithoutPatronymic(displayName: string): {
  tokens: string[];
  hadPatronymic: boolean;
} {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3) {
    return { tokens: parts, hadPatronymic: false };
  }
  const last = parts[parts.length - 1] ?? '';
  if (PATRONYMIC_TOKEN_RE.test(last)) {
    return { tokens: parts.slice(0, -1), hadPatronymic: true };
  }
  return { tokens: parts, hadPatronymic: false };
}

/** Короткое имя человека для компактных строк (просмотры чата, вердикт
 *  раунда 4: «имя фамилия, без отчества»). Полное имя в справочнике —
 *  «Фамилия Имя [Отчество]», включая двойные фамилии («Гринюк (Ермакович) Анна»).
 *  Если в строке 3+ слов было отчество — переставляет в «Имя Фамилия»;
 *  современные формы без отчества (включая двойные фамилии) сохраняет целиком. */
export function shortPersonName(displayName: string): string {
  const { tokens, hadPatronymic } = splitWithoutPatronymic(displayName);
  if (tokens.length === 0) return '';
  if (!hadPatronymic || tokens.length < 2) return tokens.join(' ');
  const firstName = tokens[tokens.length - 1] ?? '';
  const lastName = tokens.slice(0, -1).join(' ');
  return `${firstName} ${lastName}`;
}

/** Имя из «Фамилия [ВтораяФамилия] Имя [Отчество]» — приветствия по имени (#132, #1589).
 *  Единственный токен возвращается как есть. */
export function firstNameOf(displayName: string | null | undefined): string {
  if (!displayName) return '';
  const { tokens } = splitWithoutPatronymic(displayName);
  if (tokens.length === 0) return '';
  return tokens[tokens.length - 1] ?? '';
}

/** «Фамилия [ВтораяФамилия] Имя [Отчество]» → «Фамилия [ВтораяФамилия] Имя» (#132 р.5, #1589):
 *  сохраняет двойные фамилии (в т.ч. в скобках вроде «Гринюк (Ермакович) Анна»),
 *  убирает только отчество из старых снапшотов сообщений. */
export function withoutPatronymic(displayName: string): string {
  const { tokens } = splitWithoutPatronymic(displayName);
  return tokens.join(' ');
}
