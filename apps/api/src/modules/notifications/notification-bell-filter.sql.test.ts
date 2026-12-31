import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

import {
  buildBellVisibilityWhere,
  buildTaskbarVisibilityWhere,
} from './notification-bell-filter.sql.js';

describe('buildBellVisibilityWhere (#2021)', () => {
  it('возвращает TRUE, если все 7 настраиваемых категорий включены в колокольчике', () => {
    const allOn = {
      direct: { bell: true, push: true, taskbar: true },
      mentions: { bell: true, push: true, taskbar: true },
      reactions: { bell: true, push: true, taskbar: true },
      groups: { bell: true, push: true, taskbar: true },
      entity_chats: { bell: true, push: true, taskbar: true },
      tasks: { bell: true, push: true, taskbar: true },
      work_other: { bell: true, push: true, taskbar: true },
    };
    expect(buildBellVisibilityWhere(allOn).sql).toBe('TRUE');
    expect(buildTaskbarVisibilityWhere(allOn).sql).toBe('TRUE');
  });

  it('на дефолтах исключает только личку и обычные группы/каналы, оставляя прямые reply (priority=high), задачи, чаты задач и urgent', () => {
    const where = buildBellVisibilityWhere(DEFAULT_NOTIFICATION_CATEGORIES);
    expect(where.sql).toContain('NOT (kind = ANY(');
    expect(where.sql).toContain("AND priority <> 'high'");
    const flatValues = where.values.flat();
    expect(flatValues).toContain('chat.direct_message');
    expect(flatValues).toContain('chat.group_message');
    expect(flatValues).toContain('chat.channel_post');
    expect(flatValues).not.toContain('urgent.message');
    expect(flatValues).not.toContain('chat.task_message');
    expect(flatValues).not.toContain('action.deadline');
  });

  it('при выключении mentions скрывает и прямые reply (priority=high) в группах и чатах задач', () => {
    const noMentions = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      groups: { bell: true, push: true, taskbar: true },
      entity_chats: { bell: true, push: true, taskbar: true },
      mentions: { bell: false, push: true, taskbar: true },
    };
    const sql = buildBellVisibilityWhere(noMentions).sql;
    expect(sql).toContain("AND priority = 'high'");
  });

  it('различает смешанные виды step_notice/action.press по source_type, если выключена только одна из tasks/work_other', () => {
    const noTasks = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      tasks: { bell: false, push: true, taskbar: false },
      work_other: { bell: true, push: true, taskbar: false },
    };
    const sqlNoTasks = buildBellVisibilityWhere(noTasks).sql;
    expect(sqlNoTasks).toContain("source_type <> 'letter'");

    const noOther = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      tasks: { bell: true, push: true, taskbar: false },
      work_other: { bell: false, push: true, taskbar: false },
    };
    const sqlNoOther = buildBellVisibilityWhere(noOther).sql;
    expect(sqlNoOther).toContain("source_type = 'letter'");
  });
});

describe('buildTaskbarVisibilityWhere (#2081)', () => {
  it('на дефолтах оставляет оперативные чаты (direct/mentions/groups/entity_chats) и исключает реакции, задачи и work_other', () => {
    const where = buildTaskbarVisibilityWhere(DEFAULT_NOTIFICATION_CATEGORIES);
    const flatValues = where.values.flat();
    expect(flatValues).toContain('chat.reaction');
    expect(flatValues).toContain('action.deadline');
    expect(flatValues).toContain('letter.arrived');
    expect(flatValues).toContain('step_notice');
    expect(flatValues).not.toContain('urgent.message');
    expect(flatValues).not.toContain('chat.direct_message');
    expect(flatValues).not.toContain('chat.group_message');
    expect(flatValues).not.toContain('chat.task_message');
    expect(flatValues).not.toContain('chat.mention');
  });

  it('при выключении groups и включении mentions оставляет прямые reply (priority=high) в группах', () => {
    const custom = {
      ...DEFAULT_NOTIFICATION_CATEGORIES,
      groups: { bell: false, push: true, taskbar: false },
      mentions: { bell: true, push: true, taskbar: true },
    };
    const where = buildTaskbarVisibilityWhere(custom);
    expect(where.sql).toContain("AND priority <> 'high'");
  });
});
