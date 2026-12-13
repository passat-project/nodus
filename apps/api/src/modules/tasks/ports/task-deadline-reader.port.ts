import type { InjectionToken } from '@nestjs/common';
import type { AuthUser } from '@nodus/contracts';

export const TASK_DEADLINE_READER: InjectionToken = 'TASK_DEADLINE_READER';

export interface TaskDeadlineReader {
  /** Крайние сроки моих открытых задач в полуоткрытом окне [from, to). */
  listDeadlinesForActor(
    actor: AuthUser,
    from: Date,
    to: Date,
  ): Promise<{ id: string; number: number; title: string; deadline: string }[]>;
}
