import { describe, expect, it } from 'vitest';

import { groupFieldOptions } from './list-field-options.js';

/**
 * Системные даты письма в выборе группировки (#1355): срок ответа, дата
 * регистрации и дата отправки уже поддержаны сервером (`letterListSqlContext`)
 * и клиентским извлечением ключа (`letterRowValue`) — осталось предложить их
 * в меню панели фильтров.
 */
describe('groupFieldOptions — даты письма (#1355)', () => {
  const letterOptions = groupFieldOptions('letter', undefined);
  const labels = new Map(letterOptions.map((option) => [option.value, option.label]));

  it('предлагает срок ответа, дату регистрации и дату отправки', () => {
    expect(labels.get('deadline')).toBe('Срок ответа');
    expect(labels.get('regDate')).toBe('Дата регистрации');
    expect(labels.get('sentAt')).toBe('Дата отправки');
  });

  it('не добавляет скрытые технические поля письма', () => {
    for (const field of ['regNumber', 'subject', 'createdAt', 'assignmentsCount', 'spentMinutes']) {
      expect(labels.has(field)).toBe(false);
    }
  });

  it('остальные системные поля письма остаются в меню', () => {
    for (const field of [
      'correspondent',
      'project',
      'stage',
      'assignee',
      'executor',
      'resolver',
      'author',
      'signedBy',
      'receiptMethod',
      'sendMethod',
      'type',
    ]) {
      expect(labels.has(field)).toBe(true);
    }
  });
});
