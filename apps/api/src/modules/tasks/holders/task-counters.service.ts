import { Injectable } from '@nestjs/common';
import type { AuthUser, TaskCounters } from '@nodus/contracts';

import { ViewerResolver, visibleTasksSql } from '../access/task-visibility.js';
import { TaskCountersRepository } from './task-counters.repository.js';

/**
 * Единый источник счётчика раздела «Задачи» (#438):
 * - значок «Задачи» в левой рейке (`actionRequired`);
 * - 1:1 с режимом `mode=my_actions` на канбане и в списке.
 */
@Injectable()
export class TaskCountersService {
  constructor(
    private readonly countersRepo: TaskCountersRepository,
    private readonly viewers: ViewerResolver,
  ) {}

  /** `GET /api/v1/tasks/counters` — количество задач, требующих действия пользователя. */
  async counters(user: AuthUser): Promise<TaskCounters> {
    const viewer = await this.viewers.resolve(user);
    const visible = visibleTasksSql(viewer, 'all');
    const actionRequired = await this.countersRepo.countActionRequired(visible, user.id);
    return { actionRequired };
  }
}
