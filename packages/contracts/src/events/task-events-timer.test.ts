import { describe, expect, it } from 'vitest';

import {
  TASK_EVENTS,
  taskTimerPausedPayloadSchema,
  taskTimerResumedPayloadSchema,
} from './task-events.js';

const base = {
  taskId: crypto.randomUUID(),
  number: 7,
  audience: [crypto.randomUUID()],
  entryId: crypto.randomUUID(),
  userId: crypto.randomUUID(),
};

describe('события паузы/продолжения таймера (#1049)', () => {
  it('имена попадают в каталог TASK_EVENTS', () => {
    expect(TASK_EVENTS.TIMER_PAUSED).toBe('task.timer_paused');
    expect(TASK_EVENTS.TIMER_RESUMED).toBe('task.timer_resumed');
  });

  it('payload паузы и продолжения проходит схему', () => {
    expect(taskTimerPausedPayloadSchema.safeParse(base).success).toBe(true);
    expect(taskTimerResumedPayloadSchema.safeParse(base).success).toBe(true);
  });

  it('без entryId/userId payload отклоняется', () => {
    const noEntry = { ...base } as Partial<typeof base>;
    delete noEntry.entryId;
    const noUser = { ...base } as Partial<typeof base>;
    delete noUser.userId;
    expect(taskTimerPausedPayloadSchema.safeParse(noEntry).success).toBe(false);
    expect(taskTimerResumedPayloadSchema.safeParse(noUser).success).toBe(false);
  });

  it('audience обязательна — личная адресация владельцу таймера', () => {
    const noAudience = { ...base } as Partial<typeof base>;
    delete noAudience.audience;
    expect(taskTimerPausedPayloadSchema.safeParse(noAudience).success).toBe(false);
  });
});
