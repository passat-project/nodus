import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

import { buildBellVisibilityWhere } from './notification-bell-filter.sql.js';

describe('buildBellVisibilityWhere (#2021)', () => {
  it('возвращает TRUE, если все 6 категорий включены в колокольчике', () => {
    const allOn = {
      direct: { bell: true, push: true },
      mentions: { bell: true, push: true },
      groups: { bell: true, push: true },
      entity_chats: { bell: true, push: true },
      tasks: { bell: true, push: true },
      work_other: { bell: true, push: true },
    };
    expect(buildBellVisibilityWhere(allOn).sql).toBe('TRUE');
  });

  it('на дефолтах исключает только личку и группы/каналы, не затрагивая задачи, чаты задач и urgent', () => {
    const where = buildBellVisibilityWhere(DEFAULT_NOTIFICATION_CATEGORIES);
    expect(where.sql).toContain('NOT (kind = ANY(');
    const flatValues = where.values.flat();
    expect(flatValues).toContain('chat.direct_message');
    expect(flatValues).toContain('chat.group_message');
    expect(flatValues).toContain('chat.channel_post');
    expect(flatValues).not.toContain('urgent.message');
    expect(flatValues).not.toContain('chat.task_message');
    expect(flatValues).not.toContain('action.deadline');
  });

  it('различает смешанные виды step_notice/action.press по source_type, если выключена только одна из tasks/work_other', () => {
    const noTasks = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      tasks: { bell: false, push: true },
      work_other: { bell: true, push: true },
    };
    const sqlNoTasks = buildBellVisibilityWhere(noTasks).sql;
    expect(sqlNoTasks).toContain("source_type <> 'letter'");

    const noOther = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      tasks: { bell: true, push: true },
      work_other: { bell: false, push: true },
    };
    const sqlNoOther = buildBellVisibilityWhere(noOther).sql;
    expect(sqlNoOther).toContain("source_type = 'letter'");
  });
});
