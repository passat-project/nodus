import { describe, expect, it, vi } from 'vitest';

import {
  firstNameOf,
  formatDate,
  formatDateTime,
  formatDateWithYear,
  formatDateTimeCompact,
  formatDayMonth,
  formatListTimestamp,
  formatTime,
  formatVideoDuration,
  shortPersonName,
  withoutPatronymic,
  zonedFormatterFactory,
} from './format.js';

/** Форматирование имён (#132): приветствие ПО ИМЕНИ из «Фамилия Имя
 *  [Отчество]» (баг «Добрый день, Климович»); короткая форма для чата. */
describe('firstNameOf', () => {
  it('берёт ИМЯ из «Фамилия Имя Отчество»', () => {
    expect(firstNameOf('Климович Александр Петрович')).toBe('Александр');
    expect(firstNameOf('Климович Александр')).toBe('Александр');
  });
  it('один токен — как есть; пустое — пусто', () => {
    expect(firstNameOf('Администратор')).toBe('Администратор');
    expect(firstNameOf('')).toBe('');
    expect(firstNameOf(null)).toBe('');
    expect(firstNameOf(undefined)).toBe('');
  });
  it('лишние пробелы не мешают и двойная фамилия не обрезается (#1589)', () => {
    expect(firstNameOf('  Климович   Александр  ')).toBe('Александр');
    expect(firstNameOf('Гринюк (Ермакович) Анна')).toBe('Анна');
    expect(firstNameOf('Гринюк (Ермакович) Анна Сергеевна')).toBe('Анна');
  });
});

describe('shortPersonName', () => {
  it('«Имя Фамилия» без отчества; короткие и двойные фамилии не ломает', () => {
    expect(shortPersonName('Климович Александр Петрович')).toBe('Александр Климович');
    expect(shortPersonName('Администратор Системный')).toBe('Администратор Системный');
    expect(shortPersonName('Гринюк (Ермакович) Анна')).toBe('Гринюк (Ермакович) Анна');
    expect(shortPersonName('Гринюк (Ермакович) Анна Сергеевна')).toBe('Анна Гринюк (Ермакович)');
  });
});

describe('formatDateTime / formatDateTimeCompact (#2078: год только при отличии от текущего)', () => {
  const now2026 = new Date(2026, 11, 31, 12, 0);

  it('formatDateTime: текущий год без года, другой год — ДД.ММ.ГГГГ, ЧЧ:ММ', () => {
    expect(formatDateTime(new Date(2026, 8, 3, 17, 0).toISOString(), now2026)).toBe(
      '3 сентября в 17:00',
    );
    expect(formatDateTime(new Date(2027, 1, 12, 17, 0).toISOString(), now2026)).toBe(
      '12.02.2027, 17:00',
    );
    expect(formatDateTime(new Date(2023, 6, 12, 11, 36).toISOString(), now2026)).toBe(
      '12.07.2023, 11:36',
    );
  });

  it('formatDateTimeCompact: текущий год — ДД.ММ, ЧЧ:ММ; другой год — ДД.ММ.ГГГГ, ЧЧ:ММ', () => {
    expect(formatDateTimeCompact(new Date(2026, 10, 12, 14, 5).toISOString(), now2026)).toBe(
      '12.11, 14:05',
    );
    expect(formatDateTimeCompact(new Date(2027, 1, 12, 17, 0).toISOString(), now2026)).toBe(
      '12.02.2027, 17:00',
    );
    expect(formatDateTimeCompact(new Date(2024, 4, 17, 17, 0).toISOString(), now2026)).toBe(
      '17.05.2024, 17:00',
    );
  });
});

describe('formatDate и formatDayMonth — календарные даты YYYY-MM-DD в UTC (W9-20, #2078)', () => {
  const now2026 = new Date(2026, 11, 31, 12, 0);

  it('форматирует date-only строки в UTC без сдвига на −1 день в западных часовых поясах', () => {
    const usedTimeZones: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format');
    const origGetter = descriptor?.get as
      ((this: Intl.DateTimeFormat) => (date?: Date | number) => string) | undefined;
    expect(origGetter).toBeDefined();
    Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
      configurable: true,
      get(this: Intl.DateTimeFormat) {
        usedTimeZones.push(this.resolvedOptions().timeZone);
        return origGetter!.call(this);
      },
    });
    try {
      expect(formatDate('2026-12-01', now2026)).toBe('1 декабря');
      expect(formatDate('2026-01-01', now2026)).toBe('1 января');
      expect(formatDate('2027-02-12', now2026)).toBe('12.02.2027');
      expect(usedTimeZones).toEqual(['UTC', 'UTC', 'UTC']);
    } finally {
      if (descriptor) {
        Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', descriptor);
      }
    }
  });

  it('корректно обрабатывает полную ISO-строку, другой год, битую дату и formatDayMonth (ДР без года)', () => {
    expect(formatDate(new Date(2026, 8, 3, 12, 0).toISOString(), now2026)).toBe('3 сентября');
    expect(formatDate(new Date(2027, 1, 12, 12, 0).toISOString(), now2026)).toBe('12.02.2027');
    expect(formatDate(new Date(2023, 6, 12, 12, 0).toISOString(), now2026)).toBe('12.07.2023');
    expect(formatDate('не дата', now2026)).toBe('Invalid Date');
    expect(formatDayMonth(new Date(1990, 4, 17, 12, 0).toISOString())).toBe('17 мая');
    expect(formatDayMonth('1990-05-17')).toBe('17 мая');
  });
});

describe('formatDateWithYear (#999: дата приёма)', () => {
  it('день, месяц и год без сокращения «г.»', () => {
    expect(formatDateWithYear(new Date(2021, 8, 3, 12).toISOString())).toBe('3 сентября 2021');
  });
});

describe('formatVideoDuration — бейдж длительности и время плеера (#250, #1054)', () => {
  it('минуты и секунды, часы', () => {
    expect(formatVideoDuration(0)).toBe('0:00');
    expect(formatVideoDuration(65_000)).toBe('1:05');
    expect(formatVideoDuration(9_920)).toBe('0:10');
    expect(formatVideoDuration(3_725_000)).toBe('1:02:05');
  });
});

describe('formatListTimestamp — метка списков бесед и уведомлений (#782, модель Битрикс24)', () => {
  // Понедельник 14.09.2026, 12:00 — ЛОКАЛЬНОЕ время: границы дня локальные.
  const now = new Date(2026, 8, 14, 12, 0);
  const at = (y: number, m: number, d: number, h = 10, min = 0) =>
    new Date(y, m - 1, d, h, min).toISOString();

  it('сегодня — время, ночное сообщение (00:05) — тоже «сегодня»', () => {
    expect(formatListTimestamp(at(2026, 9, 14, 14, 25), now)).toBe('14:25');
    expect(formatListTimestamp(at(2026, 9, 14, 0, 5), now)).toBe('00:05');
  });

  it('вчера — строка i18n', () => {
    expect(formatListTimestamp(at(2026, 9, 13, 22), now)).toBe('Вчера');
  });

  it('2–6 дней назад — сокращённый день недели (скользящее окно)', () => {
    expect(formatListTimestamp(at(2026, 9, 12), now)).toBe('Сб');
    expect(formatListTimestamp(at(2026, 9, 8), now)).toBe('Вт');
  });

  it('7+ дней этого года — ДД.ММ, прошлый год — ДД.ММ.ГГГГ', () => {
    expect(formatListTimestamp(at(2026, 9, 7), now)).toBe('07.09');
    expect(formatListTimestamp(at(2025, 9, 3), now)).toBe('03.09.2025');
  });

  it('граница месяца и полуночи — по локальному дню', () => {
    const firstOfOctober = new Date(2026, 9, 1, 9, 0);
    expect(formatListTimestamp(at(2026, 9, 30, 22), firstOfOctober)).toBe('Вчера');
    const midnight = new Date(2026, 8, 14, 0, 0);
    expect(formatListTimestamp(at(2026, 9, 13, 23, 59), midnight)).toBe('Вчера');
    expect(formatListTimestamp(at(2026, 9, 14, 0, 0), midnight)).toBe('00:00');
  });

  it('будущее время (часы разъехались) — время, не дата', () => {
    expect(formatListTimestamp(at(2026, 9, 20), now)).toBe('10:00');
  });
});

describe('withoutPatronymic (#132 р.5: снапшоты старых сообщений)', () => {
  it('третий токен отбрасывается, порядок сохраняется', () => {
    expect(withoutPatronymic('Климович Александр Петрович')).toBe('Климович Александр');
  });

  it('два токена и короче — не трогает', () => {
    expect(withoutPatronymic('Климович Александр')).toBe('Климович Александр');
    expect(withoutPatronymic('Администратор')).toBe('Администратор');
  });

  it('лишние пробелы схлопываются, двойные фамилии сохраняют имя (#1589)', () => {
    expect(withoutPatronymic('  Иванова   Полина   Сергеевна  ')).toBe('Иванова Полина');
    expect(withoutPatronymic('Гринюк (Ермакович) Анна')).toBe('Гринюк (Ермакович) Анна');
    expect(withoutPatronymic('Гринюк (Ермакович) Анна Сергеевна')).toBe('Гринюк (Ермакович) Анна');
    expect(withoutPatronymic('Берг-Иванова Анна')).toBe('Берг-Иванова Анна');
  });
});

describe('formatTime — время в мете строки ленты (#1134: форматтер один на модуль)', () => {
  it('«ЧЧ:ММ» по-русски — ровно как toLocaleTimeString с теми же опциями', () => {
    const iso = '2026-12-01T09:05:00Z';
    expect(formatTime(iso)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatTime(iso)).toBe(
      new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    );
  });

  it('битая дата — строка «Invalid Date», без исключения (форматтер с ней бросает RangeError)', () => {
    expect(formatTime('')).toBe('Invalid Date');
    expect(formatTime('не дата')).toBe('Invalid Date');
    expect(formatListTimestamp('не дата')).toBe('');
  });
});

describe('zonedFormatterFactory — форматтер переживает смену часового пояса', () => {
  it('тот же пояс — тот же экземпляр; пояс сменился — форматтер пересоздан', () => {
    // Intl запоминает пояс на момент создания (ECMA-402), а вкладка живёт
    // днями: переезд или переход на летнее время не должен оставлять метки
    // на старом поясе. Пояс читается замером смещения — подменяем его.
    const offset = vi.spyOn(Date.prototype, 'getTimezoneOffset');
    offset.mockReturnValue(-180);
    const get = zonedFormatterFactory('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const first = get();
    expect(get()).toBe(first);
    offset.mockReturnValue(-240);
    const second = get();
    expect(second).not.toBe(first);
    expect(get()).toBe(second);
    offset.mockRestore();
  });
});
