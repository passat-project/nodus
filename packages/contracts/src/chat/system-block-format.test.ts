import { describe, expect, it } from 'vitest';

import {
  CHAT_SYSTEM_AUTHOR_ID,
  formatSystemBlockText,
  isSystemActorMessage,
  systemBlockSchema,
} from '../index.js';

describe('systemBlockSchema & formatSystemBlockText (#733)', () => {
  it('валидирует и форматирует события групповых чатов', () => {
    const added = systemBlockSchema.parse({
      kind: 'system',
      event: 'chat_members_added',
      userNames: ['Иванов', 'Петров'],
      extraCount: 3,
    });
    expect(formatSystemBlockText(added)).toBe('Добавил участников: Иванов, Петров и ещё 3');

    const addedOne = systemBlockSchema.parse({
      kind: 'system',
      event: 'chat_members_added',
      userNames: ['Иванов'],
    });
    expect(formatSystemBlockText(addedOne)).toBe('Добавил участника: Иванов');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'chat_member_removed',
          userName: 'Петров',
        }),
      ),
    ).toBe('Исключил из чата: Петров');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'chat_member_role_changed',
          userName: 'Петров',
          role: 'admin',
        }),
      ),
    ).toBe('Назначил модератором: Петров');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'chat_renamed',
          title: 'Рабочий чат',
        }),
      ),
    ).toBe('Изменил название чата на «Рабочий чат»');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'chat_avatar_changed',
          action: 'removed',
        }),
      ),
    ).toBe('Удалил фото чата');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'chat_message_pinned',
          targetMessageId: '00000000-0000-4000-8000-000000000001',
          excerpt: 'Важное решение',
        }),
      ),
    ).toBe('Закрепил сообщение: «Важное решение»');
  });

  it('форматирует события задач, писем, проектов и папок', () => {
    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'stage_changed',
          entity: 'task',
          transitionName: 'Взял в работу',
          fromStageName: 'Новая',
          toStageName: 'В работе',
        }),
      ),
    ).toBe('Взял в работу · Новая → В работе');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'fields_changed',
          entity: 'task',
          items: [{ label: 'Шифр', from: 'АР', to: 'КР', source: 'custom_field' }],
        }),
      ),
    ).toBe('«Шифр»: АР → КР');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'fields_changed',
          entity: 'project',
          items: [
            { label: 'Крайний срок', from: '15.12', to: '20.12', source: 'field' },
            { label: 'Приоритет', to: 'Высокий', source: 'field' },
          ],
        }),
      ),
    ).toBe('Изменил поля: «Крайний срок» (15.12 → 20.12), «Приоритет» (Высокий)');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'task_overdue',
          systemActor: true,
          deadline: '2026-12-12T15:00:00Z',
        }),
      ),
    ).toBe('Задача просрочена · срок 12.12 18:00');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'letter_lifecycle',
          action: 'registered',
          regNumber: 'Вх-123',
        }),
      ),
    ).toBe('Письмо зарегистрировано · Вх-123');

    expect(
      formatSystemBlockText(
        systemBlockSchema.parse({
          kind: 'system',
          event: 'project_archived',
          archived: true,
        }),
      ),
    ).toBe('Проект перенесён в архив');

    // Исторический режим без блока возвращает готовый fallback-текст.
    expect(formatSystemBlockText(null, '  Оксана Левчук создала задачу  ')).toBe(
      'Оксана Левчук создала задачу',
    );
  });

  it('корректно отличает системного актора от человека', () => {
    expect(isSystemActorMessage('system', null, 'u1')).toBe(true);
    expect(isSystemActorMessage('system', { kind: 'system', event: 'legacy' }, 'u1')).toBe(true);
    expect(isSystemActorMessage('system', { kind: 'system', event: 'task_overdue' }, 'u1')).toBe(
      true,
    );
    expect(
      isSystemActorMessage(
        'system',
        { kind: 'system', event: 'stage_changed', automatic: true },
        'u1',
      ),
    ).toBe(true);
    expect(isSystemActorMessage('text', null, CHAT_SYSTEM_AUTHOR_ID)).toBe(true);
    expect(isSystemActorMessage('system', { kind: 'system', event: 'chat_renamed' }, 'u1')).toBe(
      false,
    );
    expect(isSystemActorMessage('text', null, 'u1')).toBe(false);
  });
});
