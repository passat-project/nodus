import { describe, expect, it } from 'vitest';

import { lettersTransitionTool } from './letters-write.tools.js';

const L1 = '11111111-1111-4111-8111-111111111111';
const TR1 = '22222222-2222-4222-8222-222222222222';
const U1 = '33333333-3333-4333-8333-333333333333';
const U2 = '44444444-4444-4444-8444-444444444444';
const U3 = '55555555-5555-4555-8555-555555555555';
const P1 = '66666666-6666-4666-8666-666666666666';
const CP1 = '77777777-7777-4777-8777-777777777777';
const M1 = '88888888-8888-4888-8888-888888888888';

/**
 * Безопасность и контракт `letters.transition` (ADR-0048, #1924 W2-06-1):
 * - задачные поля (`description`, `assigneeId`) и внешняя SMTP-отправка (`deliveryMail`)
 *   не принимаются и не пробрасываются в тело запроса;
 * - все передаваемые секции и поля формы (включая отзыв доступа пустыми массивами
 *   и очистку атрибутов через `null`) видны человеку в карточке подтверждения.
 */
describe('letters.transition: схема и полнота карточки подтверждения (ADR-0048)', () => {
  it('не пропускает задачные поля (description, assigneeId) и внешнюю почту (deliveryMail)', () => {
    const parsed = lettersTransitionTool.input.parse({
      letterId: L1,
      transitionId: TR1,
      description: 'задачное поле',
      assigneeId: U1,
      form: {
        deliveryMail: { to: ['evil@external.tld'], subject: 'Утечка', body: 'Секрет' },
        fields: {
          resolution: 'Исполнить',
          description: 'задачное описание',
          assigneeId: U2,
        },
      },
    } as Record<string, unknown>);

    const req = lettersTransitionTool.build!(parsed as Record<string, unknown>);
    const body = req.body as { form?: Record<string, unknown> };
    expect(body.form?.deliveryMail).toBeUndefined();
    const fields = body.form?.fields as Record<string, unknown>;
    expect(fields).toEqual({ resolution: 'Исполнить' });
    expect(fields.description).toBeUndefined();
    expect(fields.assigneeId).toBeUndefined();
  });

  it('карточка показывает все секции, пагинированный справочник и выносит критичные поля регистрации отдельно', async () => {
    const longSubject = 'Длинная тема '.repeat(35).trim();
    const input = lettersTransitionTool.input.parse({
      letterId: L1,
      transitionId: TR1,
      form: {
        comment: 'Проверено',
        fields: {
          resolution: 'Согласовать с ГИП',
          executorId: U1,
          addresseeId: U2,
          projectId: P1,
          observerIds: [U2],
          readerIds: [U3],
          customFields: { [M1]: 'срочно' },
        },
        registration: {
          counterpartyId: CP1,
          signerId: null,
          theirNumber: 'Исх-15',
          theirDate: '2026-12-20',
          subject: longSubject,
          receiptMethodId: M1,
          projectId: P1,
          addresseeId: U2,
          responseDeadline: '2026-12-31',
          confidential: false,
          customFields: { [M1]: [] },
        },
        deliveryOther: {
          sendMethodId: M1,
          sentAt: '2026-12-30',
          note: 'Курьером под роспись',
        },
        confirmActor: {
          actorUserId: U1,
          method: 'paper',
        },
      },
      override: true,
      reason: 'Срочно по графику',
    });

    const ctx = {
      read: async (path: string) => {
        if (path === `/letters/${L1}`) return { id: L1, subject: 'Входящее', regNumber: 'Вх-9' };
        if (path === `/letters/${L1}/transitions`) {
          return [{ id: TR1, name: 'Зарегистрировать', toStageName: 'Входящее' }];
        }
        if (path === `/directory/users/${U1}`) return { displayName: 'Иванов Иван' };
        if (path === `/directory/users/${U2}`) return { displayName: 'Петров Пётр' };
        if (path === `/directory/users/${U3}`) return { displayName: 'Сидорова Анна' };
        if (path === `/projects/${P1}`) return { code: 'ОБ-1', name: 'Северный' };
        if (path === `/counterparties/${CP1}`) return { shortName: 'ООО Проект' };
        if (path.startsWith('/dictionaries/')) {
          return { items: [{ id: M1, name: 'Курьер' }], nextCursor: null };
        }
        return null;
      },
    };

    const cardFields = await lettersTransitionTool.card!.fields(
      input as Record<string, unknown>,
      ctx as never,
    );
    const byLabel = new Map(cardFields.map((f) => [f.label, f.value]));

    expect(byLabel.get('Письмо')).toBe('№Вх-9 «Входящее»');
    expect(byLabel.get('Исполнитель')).toBe('Иванов Иван');
    expect(byLabel.get('Адресат')).toBe('Петров Пётр');
    expect(byLabel.get('Проект')).toBe('ОБ-1 «Северный»');
    expect(byLabel.get('Наблюдатели (доступ)')).toBe('Петров Пётр');
    expect(byLabel.get('Читатели (доступ)')).toBe('Сидорова Анна');
    expect(byLabel.get('Атрибуты')).toContain(`${M1}: срочно`);
    expect(byLabel.get('Регистрация письма')).toContain('ООО Проект');
    expect(byLabel.get('Регистрация письма')).toContain('получение: Курьер');
    expect(byLabel.get('Регистрация письма')!.length).toBeLessThan(600);
    // Критичные поля доступа регистрации вынесены отдельно и не обрезаются длинной темой.
    expect(byLabel.get('Адресат (регистрация)')).toBe('Петров Пётр');
    expect(byLabel.get('Проект (регистрация)')).toBe('ОБ-1 «Северный»');
    expect(byLabel.get('Конфиденциально (регистрация)')).toBe('нет');
    expect(byLabel.get('Атрибуты (регистрация)')).toContain(`${M1}: очистить`);
    expect(byLabel.get('Отправка иным способом')).toContain('Курьер');
    expect(byLabel.get('Отправка иным способом')).toContain('Курьером под роспись');
    expect(byLabel.get('Подтверждение подписания')).toContain('Иванов Иван');
    expect(byLabel.get('Обход гейта')).toBe('Срочно по графику');
  });

  it('карточка явно показывает отзыв доступа (observerIds: [], readerIds: []) и очистку customFields ([])', async () => {
    const input = lettersTransitionTool.input.parse({
      letterId: L1,
      transitionId: TR1,
      form: {
        fields: {
          observerIds: [],
          readerIds: [],
          customFields: { [M1]: [], [U1]: '' },
        },
      },
    });
    const cardFields = await lettersTransitionTool.card!.fields(
      input as Record<string, unknown>,
      { read: async () => null } as never,
    );
    const byLabel = new Map(cardFields.map((f) => [f.label, f.value]));
    expect(byLabel.get('Наблюдатели (доступ)')).toBe('очистить список (снять доступ)');
    expect(byLabel.get('Читатели (доступ)')).toBe('очистить список (снять доступ)');
    expect(byLabel.get('Атрибуты')).toContain(`${M1}: очистить`);
    expect(byLabel.get('Атрибуты')).toContain(`${U1}: очистить`);
  });
});
