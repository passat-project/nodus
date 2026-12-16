import { describe, expect, it } from 'vitest';

import { buildDeclarativePushPayload } from './web-push-payload.js';

/** Проверяет перенос subject_title в заголовок Web Push и маскировку приватного содержимого (#1626). */
describe('buildDeclarativePushPayload — subject_title (#1626)', () => {
  it('использует subject_title как заголовок пуша задачи и скрывает его при masked: true (#1626)', () => {
    /** Открытый payload пуша для задачи с указанным subject_title и причиной. */
    const taskPush = buildDeclarativePushPayload({
      row: {
        id: 'n-task-1',
        priority: 'high',
        kind: 'task.deadline_changed',
        source_type: 'task',
        source_id: 'task-1',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        subject_title: 'Разработать платформу NormaCore',
        preview: 'Срок изменён: до 22.12 17:00',
        urgent_text: null,
      },
      actorName: 'Иван Петров',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
      masked: false,
    });
    expect(taskPush.notification.title).toBe('Разработать платформу NormaCore');
    expect(taskPush.notification.body).toBe('Срок изменён: до 22.12 17:00 · Иван Петров');

    /** Маскированный payload пуша, который не должен раскрывать subject_title. */
    const maskedPush = buildDeclarativePushPayload({
      row: {
        id: 'n-task-2',
        priority: 'high',
        kind: 'task.deadline_changed',
        source_type: 'task',
        source_id: 'task-2',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        subject_title: 'Секретная задача',
        preview: 'Срок изменён: до 22.12 17:00',
        urgent_text: null,
      },
      actorName: 'Иван Петров',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
      masked: true,
    });
    expect(JSON.stringify(maskedPush)).not.toContain('Секретная задача');
  });
});
