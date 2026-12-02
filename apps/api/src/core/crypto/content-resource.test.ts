import { describe, expect, it } from 'vitest';

import { contentResourceId } from './content-resource.js';

/** Ресурс подписи контента файла (#1007): версия и office — отдельные сегменты. */
describe('contentResourceId (#1007)', () => {
  it('без опций — id файла (совместимо с прежними ссылками)', () => {
    expect(contentResourceId('f1')).toBe('f1');
    expect(contentResourceId('f1', {})).toBe('f1');
  });

  it('версия и office входят в ресурс подписи раздельно', () => {
    expect(contentResourceId('f1', { version: 2 })).toBe('f1:v2');
    expect(contentResourceId('f1', { office: true })).toBe('f1:office');
    expect(contentResourceId('f1', { version: 2, office: true })).toBe('f1:v2:office');
  });
});
