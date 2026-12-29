import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthUser, TaskCounters } from '@nodus/contracts';

import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { ViewerResolver, visibleTasksSql } from '../access/task-visibility.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { TaskCountersRepository } from './task-counters.repository.js';

/**
 * Единый источник счётчиков раздела «Задачи» (#438, #1416, #1676, #2028):
 * - 4-уровневый счётчик на левой рейке и в мобильном меню (`buckets`):
 *   красный `important` = просроченные (`mode=my_overdue`), серый `normal` =
 *   незакрытые задачи с непрочитанными сообщениями в чате (`mode=my_unread`);
 * - раздельные счётчики ролей в переключателе экрана (`byRole`);
 * - `unreadMessages` 1:1 с режимом `mode=my_unread` («Требует внимания»);
 * - `actionRequired` 1:1 с режимом `mode=my_actions` («Требует действия»).
 */
@Injectable()
export class TaskCountersService {
  constructor(
    private readonly countersRepo: TaskCountersRepository,
    private readonly viewers: ViewerResolver,
    @Optional() @Inject(CHAT_MESSAGE_ACCESS) private readonly chatAccess?: ChatMessageAccess,
  ) {}

  /** `GET /api/v1/tasks/counters` — полная сводка счётчиков задач пользователя. */
  async counters(user: AuthUser): Promise<TaskCounters> {
    const [viewer, unreadTaskIds] = await Promise.all([
      this.viewers.resolve(user),
      this.chatAccess?.unreadTaskIds ? this.chatAccess.unreadTaskIds(user.id) : Promise.resolve([]),
    ]);
    const visible = visibleTasksSql(viewer, 'all');
    const now = new Date();
    return this.countersRepo.countSummary(visible, user.id, now, unreadTaskIds);
  }

  /** `POST /api/v1/tasks/:id/view` — гасит серую точку наблюдателя для задачи (#1416). */
  async markViewed(user: AuthUser, taskId: string): Promise<void> {
    const viewer = await this.viewers.resolve(user);
    const visible = visibleTasksSql(viewer, 'all');
    const ok = await this.countersRepo.markViewedIfVisible(visible, taskId, user.id);
    if (!ok) throw DomainException.notFound('Task not found');
  }
}
