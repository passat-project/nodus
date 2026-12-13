import { Injectable } from '@nestjs/common';
import { statesOfPhase, type AuthUser } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import type { TaskDeadlineReader } from './task-deadline-reader.port.js';

@Injectable()
export class TaskDeadlineReaderProvider implements TaskDeadlineReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly viewers: ViewerResolver,
  ) {}

  async listDeadlinesForActor(actor: AuthUser, from: Date, to: Date) {
    if (!(await this.flags.isEnabled('tasks'))) return [];
    const viewer = await this.viewers.resolve(actor);
    // Внешний участник сбора видит задачу, но её срок не относится к его календарю.
    const rows = await this.prisma.task.findMany({
      where: {
        ...visibleTasksWhere({ ...viewer, pressTaskIds: [] }, 'mine'),
        systemState: { in: [...statesOfPhase('open')] },
        deadline: { gte: from, lt: to },
      },
      select: { id: true, number: true, title: true, deadline: true },
      orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    return rows.flatMap(({ deadline, ...task }) =>
      deadline ? [{ ...task, deadline: deadline.toISOString() }] : [],
    );
  }
}
