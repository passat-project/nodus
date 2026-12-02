import { describe, expect, it } from 'vitest';

import { ruCorrespondenceOutgoing } from '../i18n/ru-correspondence-outgoing.js';

describe('ruCorrespondenceOutgoing форматёры (#464)', () => {
  it('replySubjectPrefix собирает заголовок ответа для всех комбинаций полей', () => {
    const fn = ruCorrespondenceOutgoing.outgoing.replySubjectPrefix;
    expect(fn('12/А', '01.12.2026', 'Запрос')).toBe('На № 12/А от 01.12.2026. Запрос');
    expect(fn('12/А', null, null)).toBe('На № 12/А');
    expect(fn(null, null, 'Тема')).toBe('Тема');
    expect(fn(null, null, null)).toBe('Ответное письмо');
  });

  it('sendMailDefaultBody собирает текст письма с номером/датой и без них', () => {
    const fn = ruCorrespondenceOutgoing.outgoing.sendMailDefaultBody;
    expect(fn('Исх-2026/1', '01.12.2026')).toBe(
      'Направляем исходящее письмо № Исх-2026/1 от 01.12.2026.',
    );
    expect(fn('Исх-2026/1', null)).toBe('Направляем исходящее письмо № Исх-2026/1.');
    expect(fn(null, null)).toBe('Направляем исходящее письмо.');
  });
});
