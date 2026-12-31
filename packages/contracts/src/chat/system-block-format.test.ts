import { describe, expect, it } from 'vitest';

import { formatSystemBlockText } from './system-block-format.js';
import {
  isQuietUnreadSystemBlock,
  isSystemActorMessage,
  type SystemBlock,
} from './system-block.schemas.js';

/** Сокращённый вызов `formatSystemBlockText` без повторения `kind: 'system'`. */
const fmt = (block: Omit<SystemBlock, 'kind'>, fallback?: string) =>
  formatSystemBlockText({ kind: 'system', ...block } as SystemBlock, fallback);

describe('formatSystemBlockText (#733)', () => {
  it('возвращает обрезанный fallbackText для null и legacy', () => {
    expect(formatSystemBlockText(null, '  Старая строка  ')).toBe('Старая строка');
    expect(fmt({ event: 'legacy' }, '  Лог  ')).toBe('Лог');
  });

  it('форматирует события групповых чатов', () => {
    expect(fmt({ event: 'chat_members_added', userNames: ['Иван'] })).toBe(
      'Добавил участника: Иван',
    );
    expect(fmt({ event: 'chat_members_added', userNames: ['Иван', 'Ольга'], extraCount: 3 })).toBe(
      'Добавил участников: Иван, Ольга и ещё 3',
    );
    expect(fmt({ event: 'chat_members_added', userNames: [] }, 'Фолбэк')).toBe('Фолбэк');
    expect(fmt({ event: 'chat_member_removed', userName: 'Пётр' })).toBe('Исключил из чата: Пётр');
    expect(fmt({ event: 'chat_member_removed' })).toBe('Исключил из чата');
    expect(fmt({ event: 'chat_member_left' })).toBe('Покинул чат');
    expect(fmt({ event: 'chat_member_role_changed', userName: 'Анна', role: 'admin' })).toBe(
      'Назначил модератором: Анна',
    );
    expect(fmt({ event: 'chat_member_role_changed', userName: 'Анна', role: 'owner' })).toBe(
      'Новый владелец чата: Анна',
    );
    expect(fmt({ event: 'chat_member_role_changed', role: 'member' })).toBe('Снял роль модератора');
    expect(fmt({ event: 'chat_renamed', title: 'Объект 42' })).toBe(
      'Изменил название чата на «Объект 42»',
    );
    expect(fmt({ event: 'chat_renamed' })).toBe('Изменил название чата на');
    expect(fmt({ event: 'chat_avatar_changed', action: 'set' })).toBe('Обновил фото чата');
    expect(fmt({ event: 'chat_avatar_changed', action: 'removed' })).toBe('Удалил фото чата');
    expect(fmt({ event: 'chat_message_pinned', excerpt: 'Важное' })).toBe(
      'Закрепил сообщение: «Важное»',
    );
    expect(fmt({ event: 'chat_message_pinned' })).toBe('Закрепил сообщение');
  });

  it('форматирует смену этапа, действия и изменения полей', () => {
    expect(
      fmt({
        event: 'stage_changed',
        entity: 'task',
        transitionName: 'Взять в работу',
        fromStageName: 'Новая',
        toStageName: 'В работе',
      }),
    ).toBe('Взять в работу · Новая → В работе');
    expect(
      fmt({ event: 'stage_changed', entity: 'project', automatic: true, toStageName: 'Завершён' }),
    ).toBe('Автоматически · Завершён');
    expect(fmt({ event: 'stage_changed', entity: 'letter' })).toBe('Статус');
    expect(
      fmt({ event: 'action_pressed', entity: 'task', actionName: 'Согласовать', stageName: 'Пр.' }),
    ).toBe('Действие: Согласовать · Пр.');
    expect(fmt({ event: 'action_pressed', entity: 'letter', actionName: 'Напомнить' })).toBe(
      'Действие: Напомнить',
    );

    expect(fmt({ event: 'fields_changed', entity: 'task', items: [] }, 'Запасной')).toBe(
      'Запасной',
    );
    expect(
      fmt({
        event: 'fields_changed',
        entity: 'task',
        items: [{ label: 'Шифр', from: 'АР', to: 'КР', source: 'custom_field' }],
      }),
    ).toBe('«Шифр»: АР → КР');
    expect(
      fmt({
        event: 'fields_changed',
        entity: 'task',
        items: [{ label: 'Крайний срок', to: '20.12', source: 'field' }],
      }),
    ).toBe('Указал Крайний срок: 20.12');
    expect(
      fmt({
        event: 'fields_changed',
        entity: 'task',
        items: [{ label: 'Крайний срок', to: null, source: 'field' }],
      }),
    ).toBe('Снял Крайний срок');
    expect(
      fmt({
        event: 'fields_changed',
        entity: 'task',
        items: [{ label: 'Описание', source: 'field' }],
      }),
    ).toBe('Изменил описание');
    expect(
      fmt({
        event: 'fields_changed',
        entity: 'project',
        items: [
          { label: 'Название', from: 'А', to: 'Б', source: 'field' },
          { label: 'Приоритет', to: 'Высокий', source: 'field' },
          { label: 'Срок', to: null, source: 'field' },
          { label: 'Договор', source: 'custom_field' },
        ],
      }),
    ).toBe('Изменил поля: «Название» (А → Б), «Приоритет» (Высокий), «Срок» (снято), «Договор»');
  });

  it('форматирует участников, просрочку, результат, письма и архив проекта', () => {
    expect(fmt({ event: 'assignee_changed', fromName: 'Иван', toName: 'Ольга' })).toBe(
      'Ответственный: Иван → Ольга',
    );
    expect(fmt({ event: 'assignee_changed', toName: 'Ольга' })).toBe('Ответственный: Ольга');
    expect(
      fmt({ event: 'participants_changed', entity: 'project', action: 'joined', userNames: ['И'] }),
    ).toBe('И · Вступил в проект');
    expect(
      fmt({ event: 'participants_changed', entity: 'project', action: 'left', userNames: ['И'] }),
    ).toBe('И · Покинул проект');
    expect(
      fmt({
        event: 'participants_changed',
        entity: 'project',
        action: 'role_changed',
        userNames: ['И'],
        roleLabel: 'ГИП',
      }),
    ).toBe('Изменил роль: И (ГИП)');
    expect(
      fmt({
        event: 'participants_changed',
        entity: 'task',
        action: 'added',
        userNames: ['Полина'],
        roleLabel: 'наблюдатель',
      }),
    ).toBe('Добавил: Полина (наблюдатель)');
    expect(
      fmt({
        event: 'participants_changed',
        entity: 'task',
        action: 'removed',
        userNames: ['Полина'],
      }),
    ).toBe('Убрал: Полина');

    const now2026 = new Date('2026-12-20T10:00:00Z');
    expect(fmt({ event: 'task_deadline_soon' })).toBe('Скоро срок задачи');
    expect(
      formatSystemBlockText(
        { kind: 'system', event: 'task_deadline_soon', deadline: '2026-12-21T14:00:00Z' },
        '',
        now2026,
      ),
    ).toBe('Скоро срок задачи · срок 21.12 17:00');
    // Стык годов: срок 2027 года (и 31.12 22:30 UTC = 01.01.2027 01:30 в Минске) показывает полный год (#2078).
    expect(
      formatSystemBlockText(
        { kind: 'system', event: 'task_deadline_soon', deadline: '2026-12-31T22:30:00Z' },
        '',
        now2026,
      ),
    ).toBe('Скоро срок задачи · срок 01.01.2027 01:30');
    expect(fmt({ event: 'task_overdue' })).toBe('Задача просрочена');
    expect(
      formatSystemBlockText(
        { kind: 'system', event: 'task_overdue', deadline: '2026-12-12T15:00:00Z' },
        '',
        now2026,
      ),
    ).toBe('Задача просрочена · срок 12.12 18:00');
    expect(
      formatSystemBlockText(
        { kind: 'system', event: 'task_overdue', deadline: '2024-05-17T14:00:00Z' },
        '',
        now2026,
      ),
    ).toBe('Задача просрочена · срок 17.05.2024 17:00');
    expect(fmt({ event: 'task_overdue', deadline: 'bad-date' })).toBe(
      'Задача просрочена · срок bad-date',
    );
    expect(fmt({ event: 'task_result_set', excerpt: 'Чертежи' })).toBe(
      'Добавил результат задачи: «Чертежи»',
    );
    expect(fmt({ event: 'task_result_set' })).toBe('Добавил результат задачи');
    expect(
      fmt({
        event: 'task_result_set',
        targetMessageId: '11111111-1111-4111-8111-111111111111',
        excerpt: 'Согласовано',
      }),
    ).toBe('Добавил результат на основании сообщения: «Согласовано»');

    expect(fmt({ event: 'letter_lifecycle', action: 'registered', regNumber: 'ВХ-102' })).toBe(
      'Письмо зарегистрировано · ВХ-102',
    );
    expect(fmt({ event: 'letter_lifecycle', action: 'registered' })).toBe(
      'Письмо зарегистрировано',
    );
    expect(fmt({ event: 'letter_lifecycle', action: 'sent', regNumber: 'ИСХ-44' })).toBe(
      'Письмо отправлено · ИСХ-44',
    );
    expect(fmt({ event: 'letter_lifecycle', action: 'sent' })).toBe('Письмо отправлено');
    expect(fmt({ event: 'letter_lifecycle', action: 'closed_unregistered' })).toBe(
      'Письмо закрыто без регистрации',
    );
    expect(
      fmt({ event: 'letter_press', transitionName: 'Согласовать', pressState: 'submitted' }),
    ).toBe('Согласовать · сдал отметку');
    expect(
      fmt({ event: 'letter_press', transitionName: 'Согласовать', pressState: 'returned' }),
    ).toBe('Согласовать · вернул на доработку');
    expect(fmt({ event: 'project_archived', archived: true })).toBe('Проект перенесён в архив');
    expect(fmt({ event: 'project_archived', archived: false })).toBe(
      'Проект восстановлен из архива',
    );
    expect(
      fmt({
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [{ fileId: '11111111-1111-4111-8111-111111111111', name: 'Смета.xlsx' }],
      }),
    ).toBe('Прикрепил файл к задаче: Смета.xlsx');
    expect(
      fmt({
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [
          { fileId: '11111111-1111-4111-8111-111111111111', name: 'Смета.xlsx' },
          { fileId: '22222222-2222-4222-8222-222222222222', name: 'План.pdf' },
        ],
      }),
    ).toBe('Прикрепил файлы к задаче: Смета.xlsx, План.pdf');
    expect(
      fmt({
        event: 'task_files_changed',
        entity: 'task',
        action: 'removed',
        files: [{ fileId: '11111111-1111-4111-8111-111111111111', name: 'Смета.xlsx' }],
      }),
    ).toBe('Удалил файл задачи: Смета.xlsx');
    expect(
      fmt({
        event: 'company_member_joined',
        userName: 'Гринюк (Ермакович) Анна',
        positionName: 'ГИП',
        departmentName: 'Отдел АР',
      }),
    ).toBe('В команде новый сотрудник: Гринюк (Ермакович) Анна (ГИП, Отдел АР)');
    expect(fmt({ event: 'company_member_joined', userName: 'Иванов Пётр' })).toBe(
      'В команде новый сотрудник: Иванов Пётр',
    );
    expect(isQuietUnreadSystemBlock({ kind: 'system', event: 'company_member_joined' })).toBe(true);
    expect(isQuietUnreadSystemBlock({ kind: 'system', event: 'chat_renamed' })).toBe(false);
    expect(isQuietUnreadSystemBlock(null)).toBe(false);
    expect(
      isSystemActorMessage('system', { kind: 'system', event: 'company_member_joined' }, undefined),
    ).toBe(true);
    expect(isSystemActorMessage('system', { kind: 'system', event: 'legacy' }, undefined)).toBe(
      true,
    );
    expect(
      isSystemActorMessage('system', { kind: 'system', event: 'task_overdue' }, undefined),
    ).toBe(true);
    expect(isSystemActorMessage('system', { kind: 'system', event: 'chat_renamed' }, 'u-1')).toBe(
      false,
    );
  });
});
