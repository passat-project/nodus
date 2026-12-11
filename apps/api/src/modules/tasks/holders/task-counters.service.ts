import { Injectable } from '@nestjs/common';
import {
  COUNTER_THRESHOLDS,
  workdayDeadlineCutoff,
  type AuthUser,
  type TaskCounters,
} from '@nodus/contracts';

import { ViewerResolver, visibleTasksSql } from '../access/task-visibility.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { TaskCountersRepository } from './task-counters.repository.js';

/**
 * Единый источник счётчиков раздела «Задачи» (#438, #1416):
 * - 4-уровневый счётчик на левой рейке и в мобильном меню (`buckets`);
 * - раздельные счётчики ролей в переключателе экрана (`byRole`);
 * - 1:1 с режимом `mode=my_actions` (`actionRequired`) и просроченными (`overdue`).
 */
@Injectable()
export class TaskCountersService {
  constructor(
    private readonly countersRepo: TaskCountersRepository,
    private readonly viewers: ViewerResolver,
  ) {}

  /** `GET /api/v1/tasks/counters` — полная сводка счётчиков задач пользователя. */
  async counters(user: AuthUser): Promise<TaskCounters> {
    const viewer = await this.viewers.resolve(user);
    const visible = visibleTasksSql(viewer, 'all');
    const now = new Date();
    const { endUtc } = workdayDeadlineCutoff(now, COUNTER_THRESHOLDS.TASK_DEADLINE_SOON_HOURS);
    return this.countersRepo.countSummary(visible, user.id, now, endUtc);
  }

  /** `POST /api/v1/tasks/:id/view` — гасит серую точку наблюдателя для задачи (#1416). */
  async markViewed(user: AuthUser, taskId: string): Promise<void> {
    const viewer = await this.viewers.resolve(user);
    const visible = visibleTasksSql(viewer, 'all');
    const ok = await this.countersRepo.markViewedIfVisible(visible, taskId, user.id);
    if (!ok) throw DomainException.notFound('Task not found');
  }
}
