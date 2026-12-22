import { describe, expect, it } from 'vitest';

import { fitColumnWidths, type FitColumn } from './fit-columns.js';

/**
 * #937: раскладка ширин журнала — колонка под текст, свободная ширина зоны
 * раздаётся колонкам без ручной ширины. Тесты держат правила, на которых
 * стоит UX: содержимое не обрезается (кроме гибкой колонки при переполнении),
 * ручные ширины не сбиваются, пустой полосы справа нет, фиксированная
 * числовая колонка не меняется при ресайзе соседа.
 */

const BREATHING = 24;

const column = (over: Partial<FitColumn> & Pick<FitColumn, 'id'>): FitColumn => ({
  locked: false,
  flex: false,
  base: 120,
  content: 80,
  min: 48,
  max: 640,
  ...over,
});

const widths = (list: FitColumn[], available: number) =>
  fitColumnWidths(list, available, BREATHING);

describe('fitColumnWidths', () => {
  it('ширина колонки — содержимое плюс воздух', () => {
    const result = widths([column({ id: 'subject', content: 300 })], 0);
    expect(result).toEqual({ subject: 324 });
  });

  it('содержимое сверх maxWidth обрезается пределом поля', () => {
    const result = widths([column({ id: 'subject', content: 5000, max: 640 })], 2000);
    expect(result).toEqual({ subject: 640 });
  });

  it('пустая колонка не уже своего minWidth', () => {
    const result = widths([column({ id: 'files', content: 0, min: 88 })], 0);
    expect(result).toEqual({ files: 88 });
  });

  it('колонку с ручной шириной раскладка не меняет', () => {
    const result = widths(
      [column({ id: 'counterparty', locked: true, base: 400, content: 100 })],
      0,
    );
    expect(result).toEqual({ counterparty: 400 });
  });

  it('свободное место занимается: сумма ширин = ширине зоны', () => {
    const result = widths(
      [column({ id: 'a', content: 100 }), column({ id: 'b', content: 200 })],
      800,
    );
    const sum = Object.values(result).reduce((acc, w) => acc + w, 0);
    expect(sum).toBe(800);
    // Больше запаса до maxWidth — больше прибавка.
    expect(result.b!).toBeGreaterThan(result.a!);
  });

  it('переполнение не сжимает колонки ниже содержимого — уходит в скролл', () => {
    const result = widths(
      [column({ id: 'a', content: 300 }), column({ id: 'b', content: 400 })],
      400,
    );
    expect(result).toEqual({ a: 324, b: 424 });
  });

  it('гибкая колонка забирает свободное место, фиксированная не растёт', () => {
    const result = widths(
      [
        column({ id: 'name', flex: true, content: 300, min: 180, max: 640 }),
        column({ id: 'holders', content: 130, min: 128, max: 128 }),
      ],
      700,
    );
    expect(result).toEqual({ name: 572, holders: 128 });
  });

  it('при переполнении сжимается гибкая колонка, фиксированная стоит', () => {
    const result = widths(
      [
        column({ id: 'name', flex: true, content: 900, min: 180, max: 800 }),
        column({ id: 'holders', content: 130, min: 128, max: 128 }),
      ],
      504,
    );
    expect(result).toEqual({ name: 376, holders: 128 });
    expect(Object.values(result).reduce((total, width) => total + width, 0)).toBe(504);
  });

  it('гибкая колонка сжимается только до min — дальше скролл', () => {
    const result = widths(
      [
        column({ id: 'name', flex: true, content: 900, min: 180, max: 800 }),
        column({ id: 'holders', content: 130, min: 128, max: 128 }),
      ],
      200,
    );
    expect(result).toEqual({ name: 180, holders: 128 });
  });

  it('ручную ширину гибкой колонки раскладка не сжимает', () => {
    const result = widths(
      [
        column({ id: 'name', flex: true, locked: true, base: 800, content: 900, max: 800 }),
        column({ id: 'holders', content: 130, min: 128, max: 128 }),
      ],
      504,
    );
    expect(result).toEqual({ name: 800, holders: 128 });
  });

  it('возврат ручной ширины гибкой колонки меньше зоны дотягивает её до края без пустой полосы (#1151)', () => {
    const result = widths(
      [
        column({
          id: 'name',
          flex: true,
          locked: true,
          base: 240,
          content: 200,
          min: 180,
          max: 640,
        }),
        column({ id: 'holders', content: 130, min: 128, max: 128 }),
      ],
      504,
    );
    expect(result).toEqual({ name: 376, holders: 128 });
  });

  it('неизмеренная зона (0/NaN) оставляет колонки по содержимому', () => {
    const list = [column({ id: 'a', content: 100 })];
    expect(widths(list, 0)).toEqual({ a: 124 });
    expect(widths(list, Number.NaN)).toEqual({ a: 124 });
  });

  it('свободное место не меняет ширину, заданную человеком', () => {
    const result = widths(
      [
        column({ id: 'auto', content: 100, max: 200 }),
        column({ id: 'manual', locked: true, base: 300, max: 500 }),
      ],
      700,
    );
    // «Свободная» упёрлась в свой предел, но ручную ширину раскладка не трогает.
    expect(result.auto).toBe(200);
    expect(result.manual).toBe(300);
  });

  it('все колонки на максимуме: остаток не раздувает их сверх предела', () => {
    const result = widths([column({ id: 'a', content: 100, max: 124 })], 2000);
    expect(result).toEqual({ a: 124 });
  });

  it('ручная ширина не выходит за minWidth..maxWidth поля', () => {
    const result = widths([column({ id: 'a', locked: true, base: 20, min: 48, max: 200 })], 0);
    expect(result).toEqual({ a: 48 });
  });

  it('ручная ширина может превышать авто-max в пределах manualMax (#1764)', () => {
    const result = widths(
      [
        column({ id: 'manual', locked: true, base: 1400, min: 160, max: 800, manualMax: 4000 }),
        column({ id: 'auto', content: 1200, min: 160, max: 800, manualMax: 4000 }),
      ],
      2500,
    );
    expect(result.manual).toBe(1400);
    expect(result.auto).toBe(800);
  });
});
