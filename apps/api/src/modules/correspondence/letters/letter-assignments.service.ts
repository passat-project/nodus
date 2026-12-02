import { Inject, Injectable } from '@nestjs/common';
import type { AuthUser, LetterAssignment, LetterAssignments, UserRef } from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  TASK_ORIGIN_READER,
  type CreatedTaskRow,
  type TaskOriginReader,
} from '../../tasks/ports/task-origin-reader.port.js';
import { LettersQueryService } from './letters-query.service.js';

/** Цвет стадии поручения по умолчанию — как у строки письма без каталога. */
const DEFAULT_STAGE_COLOR = 'neutral';

/**
 * Блок «Поручения» письма (#463): задачи, созданные кнопкой письма
 * (происхождение `record_origins`), и итог блока. Читается только портом
 * задач (I3): видимость — та же функция, что у карточки задачи, поэтому
 * чужое конфиденциальное поручение в блок не попадает. Невидимое письмо —
 * 404 без оракула (та же проверка, что у карточки).
 */
@Injectable()
export class LetterAssignmentsService {
  constructor(
    private readonly query: LettersQueryService,
    @Inject(TASK_ORIGIN_READER) private readonly origins: TaskOriginReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  async list(user: AuthUser, letterId: string): Promise<LetterAssignments> {
    await this.query.visibleRow(user, letterId);
    const rows = await this.origins.createdFrom({ kind: 'letter', id: letterId }, user);
    const assignees = await this.assigneesOf(rows);
    const items = rows.map((row) => this.toAssignment(row, assignees));
    return {
      items,
      // Итог блока — по ВИДИМЫМ смотрящему поручениям: скрытая задача не
      // влияет ни на «закрыто», ни на сумму часов.
      closed: items.filter((item) => item.outcome !== null).length,
      spentMinutes: items.reduce((sum, item) => sum + item.spentWithSubtasks, 0),
    };
  }

  /** Ответственные пачкой — один запрос на страницу поручений. */
  private async assigneesOf(rows: readonly CreatedTaskRow[]): Promise<Map<string, UserRef>> {
    const ids = [...new Set(rows.map((row) => row.assigneeId).filter((id) => id !== null))];
    if (ids.length === 0) return new Map();
    return new Map((await this.profiles.findRefs(ids)).map((ref) => [ref.id, ref]));
  }

  /** Строка порта → строка контракта: стадия — в форме `taskStageSchema`. */
  private toAssignment(
    row: CreatedTaskRow,
    assignees: ReadonlyMap<string, UserRef>,
  ): LetterAssignment {
    return {
      taskId: row.id,
      number: row.number,
      title: row.title,
      stage: {
        id: row.stageId,
        name: row.stageName,
        // Порт не отдаёт порядок стадии: он нужен только сортировке колонок.
        order: 0,
        systemState: row.systemState as LetterAssignment['stage']['systemState'],
        color: (row.stageColor ?? DEFAULT_STAGE_COLOR) as LetterAssignment['stage']['color'],
        outcome: row.outcome,
      },
      outcome: row.outcome,
      assignee: row.assigneeId ? (assignees.get(row.assigneeId) ?? null) : null,
      deadline: row.deadline,
      spentMinutes: row.spentMinutes,
      spentWithSubtasks: row.spentWithSubtasks,
      hasResult: row.hasResult,
    };
  }
}
