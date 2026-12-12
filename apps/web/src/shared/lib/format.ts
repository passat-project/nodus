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

/** Дата/время в русской деловой форме: «3 сентября, 17:00». */
export function formatDateTime(iso: string): string {
  return formatWith(iso, dateTimeFormat, (d) => d.toLocaleString('ru-RU', DATE_TIME_OPTIONS));
}

export function formatDate(iso: string): string {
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

/** Компактная дата/время для тесных карточек (превью ссылки, многодневный лог): «12.11, 14:00». */
export function formatDateTimeCompact(iso: string): string {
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
  const diffDays = localDayDiff(iso, now);
  // Сегодня и «будущее» (расхождение часов пользователя и сервера) — время.
  if (diffDays <= 0) return formatTime(iso);
  if (diffDays === 1) return ui.common.dateYesterday;
  const day = new Date(iso);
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

/** Короткое имя человека для компактных строк (просмотры чата, вердикт
 *  раунда 4: «имя фамилия, без отчества»). Полное имя в справочнике —
 * «Фамилия Имя Отчество»; здесь — «Имя Фамилия». Короткие формы (два токена
 *  и менее) не трогаем («Администратор Системный»). */
export function shortPersonName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/);
  if (parts.length < 3) return displayName;
  return `${parts[1]} ${parts[0]}`;
}

/** Имя из «Фамилия Имя [Отчество]» — приветствия по имени (#132: раньше
 *  split(' ')[0] давал ФАМИЛИЮ — «Добрый день, Климович»). Единственный
 *  токен возвращается как есть. */
export function firstNameOf(displayName: string | null | undefined): string {
  if (!displayName) return '';
  const parts = displayName.trim().split(/\s+/);
  return parts[1] ?? parts[0] ?? '';
}

/** «Фамилия Имя Отчество» → «Фамилия Имя» (#132 р.5): отчества убраны из UI,
 *  но СТАРЫЕ снапшоты сообщений (UserRef.displayName вшит в реплаи,
 *  пересылки, просмотры, typing) не мигрируются — фронт чистит НАВСЕГДА.
 *  Правило простое: ≥3 токенов → третий отбрасывается; короткие формы
 *  («Имя Фамилия», «Администратор») не трогаем. */
export function withoutPatronymic(displayName: string): string {
  const parts = displayName.trim().split(/\s+/);
  if (parts.length < 3) return displayName;
  return `${parts[0]} ${parts[1]}`;
}
