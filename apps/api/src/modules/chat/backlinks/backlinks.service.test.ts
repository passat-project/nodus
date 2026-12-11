import { describe, expect, it } from 'vitest';

import { buildBacklinkSnippet } from './backlinks.service.js';

describe('buildBacklinkSnippet (#1395)', () => {
  it('очищает markdown-разметку и сохраняет короткий текст с токеном целиком', () => {
    expect(buildBacklinkSnippet('Проверить **задачу** и _срочно_ ответить')).toBe(
      'Проверить задачу и срочно ответить',
    );
  });

  it('обрезает длинный текст до 240 символов, не разрывая токен portal:// на границе', () => {
    const prefix = 'Обсуждение по разделу '.repeat(10); // 220 символов
    const token = 'portal://task/11111111-1111-4111-8111-111111111111';
    const result = buildBacklinkSnippet(`${prefix}${token} и продолжение текста`);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toContain('portal://');
    expect(result.length).toBeLessThanOrEqual(241);
  });
});
