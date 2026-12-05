import { describe, expect, it } from 'vitest';

import {
  joinHyphenatedLineBreaks,
  normalizeCyrillicHomoglyphs,
  normalizeOcrText,
  stripControlChars,
} from './file-text.normalize.js';

describe('file-text.normalize (#1250): защита от ошибок OCR', () => {
  it('склеивает разорванные дефисом переносы строк со строчной буквы и не ломает коды/цифры', () => {
    expect(joinHyphenatedLineBreaks('проектирова-\nние объекта')).toBe('проектирование объекта');
    expect(joinHyphenatedLineBreaks('согласова-\r\nния сметы')).toBe('согласования сметы');
    expect(joinHyphenatedLineBreaks('ГОСТ-\n2020 и 72-\n18П')).toBe('ГОСТ-\n2020 и 72-\n18П');
  });

  it('заменяет латинские омоглифы внутри кириллических слов (включая заглавные и подряд)', () => {
    expect(normalizeCyrillicHomoglyphs('Дoгoвop пoстaвки и Cогласование')).toBe(
      'Договор поставки и Согласование',
    );
    expect(normalizeCyrillicHomoglyphs('Aкт выпoлненных pабот в Mинске')).toBe(
      'Акт выполненных работ в Минске',
    );
    expect(normalizeCyrillicHomoglyphs('Kонтракт, Hаименование, Tребования, Bывод, Eдиница')).toBe(
      'Контракт, Наименование, Требования, Вывод, Единица',
    );
  });

  it('не трогает чистую латиницу, URL, email и инженерные коды с цифрами', () => {
    const sample =
      'AutoCAD 2026 PDF DIN ISO https://nodus.by/docs/A1-test user@passatproekt.by NLK-ZCB-2024/02 А12C-01';
    expect(normalizeCyrillicHomoglyphs(sample)).toBe(sample);
  });

  it('полный normalizeOcrText вырезает C0, склеивает переносы и нормализует омоглифы', () => {
    const dirty = 'Дoгo\u0000вop\u0001 под-\nряда \u0002№ 14/2026 AutoCAD';
    expect(normalizeOcrText(dirty)).toBe('Договор подряда № 14/2026 AutoCAD');
    expect(stripControlChars('a\u0000b\u0001c\u0002d\ne\tf')).toBe('abcd\ne\tf');
  });
});
