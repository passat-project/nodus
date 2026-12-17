// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { FileTypeIcon } from './file-type-icon.js';

/**
 * FileTypeIcon (#144): ЕДИНАЯ точка маппинга mime → глиф + токен цвета типа
 * (pdf красный, офис синий, таблицы зелёные, архивы оранжевые, медиа
 * фиолетовые); формат без рода — нейтральный File без цветового токена.
 */

const colorOf = (mime: string): string => {
  const { container } = render(<FileTypeIcon mime={mime} />);
  return container.querySelector('svg')?.getAttribute('class') ?? '';
};

describe('FileTypeIcon', () => {
  afterEach(cleanup);

  it.each([
    ['application/pdf', 'text-file-pdf'],
    ['application/msword', 'text-file-doc'],
    ['application/vnd.oasis.opendocument.text', 'text-file-doc'],
    ['text/csv', 'text-file-sheet'],
    ['application/vnd.oasis.opendocument.spreadsheet', 'text-file-sheet'],
    ['application/vnd.ms-powerpoint', 'text-file-slide'],
    [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text-file-slide',
    ],
    ['application/vnd.oasis.opendocument.presentation', 'text-file-slide'],
    ['application/zip', 'text-file-archive'],
    ['image/png', 'text-file-media'],
    ['audio/mpeg', 'text-file-media'],
    ['video/mp4', 'text-file-media'],
  ])('%s → %s', (mime, token) => {
    expect(colorOf(mime)).toContain(token);
  });

  it.each([
    ['Презентация.pptx', 'application/octet-stream', 'text-file-slide'],
    ['Доклад.odp', '', 'text-file-slide'],
    ['Слайды.key', 'application/octet-stream', 'text-file-slide'],
    ['Таблица.xlsx', 'application/octet-stream', 'text-file-sheet'],
    ['Договор.docx', 'application/octet-stream', 'text-file-doc'],
  ])('определяет офисный тип по имени %s при общем MIME %s → %s', (name, mime, token) => {
    const { container } = render(<FileTypeIcon mime={mime} name={name} />);
    expect(container.querySelector('svg')?.getAttribute('class') ?? '').toContain(token);
  });

  it('формат без рода — нейтральный File', () => {
    expect(colorOf('text/plain')).toContain('text-muted-foreground');
    const { container } = render(<FileTypeIcon mime="text/plain" name="readme.txt" />);
    expect(container.querySelector('svg')?.getAttribute('class') ?? '').toContain(
      'text-muted-foreground',
    );
  });
});
