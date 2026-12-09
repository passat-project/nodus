import { describe, expect, it } from 'vitest';

import {
  downloadDayGroup,
  downloadExtensionColorClass,
  formatDownloadSize,
  splitFileName,
} from './downloads-format.js';

/** Утилиты форматирования единой панели «Загрузки» (#1358). */

describe('splitFileName', () => {
  it('отделяет расширение с точкой от основы имени файла', () => {
    expect(splitFileName('Опрос — Тест — 10.12.2026.xlsx')).toEqual({
      base: 'Опрос — Тест — 10.12.2026',
      ext: '.xlsx',
    });
    expect(splitFileName('Смета_корпус_Б_раздел_КЖ_испр3_финал.pdf')).toEqual({
      base: 'Смета_корпус_Б_раздел_КЖ_испр3_финал',
      ext: '.pdf',
    });
  });

  it('файл без расширения или со скрытым именем не режет', () => {
    expect(splitFileName('README')).toEqual({ base: 'README', ext: '' });
    expect(splitFileName('.env')).toEqual({ base: '.env', ext: '' });
  });
});

describe('formatDownloadSize', () => {
  it('форматирует байты, килобайты, мегабайты и гигабайты по-русски', () => {
    expect(formatDownloadSize(undefined)).toBeNull();
    expect(formatDownloadSize(-5)).toBeNull();
    expect(formatDownloadSize(512)).toBe('512 Б');
    expect(formatDownloadSize(151_552)).toBe('148 КБ');
    expect(formatDownloadSize(4_404_019)).toBe('4,2 МБ');
    expect(formatDownloadSize(1_610_612_736)).toBe('1,5 ГБ');
  });
});

describe('downloadDayGroup', () => {
  it('различает Сегодня, Вчера и более раннюю дату', () => {
    const now = new Date(2026, 11, 10, 14, 0, 0);
    const today = new Date(2026, 11, 10, 2, 3, 0).getTime();
    const yesterday = new Date(2026, 11, 9, 17, 15, 0).getTime();
    const older = new Date(2026, 11, 5, 11, 0, 0).getTime();

    expect(downloadDayGroup(today, now).label).toBe('Сегодня');
    expect(downloadDayGroup(yesterday, now).label).toBe('Вчера');
    expect(downloadDayGroup(older, now).label).toMatch(/5 дек/);
  });
});

describe('downloadExtensionColorClass', () => {
  it('возвращает семантические токены темы без хардкода', () => {
    expect(downloadExtensionColorClass('xlsx')).toBe('text-success');
    expect(downloadExtensionColorClass('PDF')).toBe('text-destructive');
    expect(downloadExtensionColorClass('docx')).toBe('text-info');
    expect(downloadExtensionColorClass('dwg')).toBe('text-tone-violet');
    expect(downloadExtensionColorClass('zip')).toBe('text-warning');
    expect(downloadExtensionColorClass('txt')).toBe('text-muted-foreground');
  });
});
