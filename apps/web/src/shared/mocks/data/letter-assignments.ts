import type { LetterAssignment, LetterAssignments } from '@nodus/contracts';

import { isoIn } from './dates.js';
import { lid } from './letter-ids.js';
import { tid } from './task-item-factory.js';
import { stageDone, stageInProgress, stageNew } from './task-stages.js';
import { userIds, userRef } from './users.js';

/** Поручения письма (#463): мок `GET /letters/:id/assignments` — проекция
 *  задач, созданных кнопками письма (происхождение `letter`). Демо —
 *  Вх-2026/115 («Замечания по разделу КЖ»): резолюция породила три поручения
 *  (цепочка «Письмо → Резолюция → Поручение» в tasks.ts) — два в работе,
 *  одно с итогом. У остальных писем поручений нет. */

/** Поручения резолюции Вх-2026/115: те же задачи, что в цепочке tasks.ts. */
const RESOLUTION_ASSIGNMENTS: LetterAssignment[] = [
  {
    taskId: tid(5),
    number: 105,
    title: 'Подготовить ответ заказчику по замечаниям',
    stage: { ...stageDone, outcome: 'success' },
    outcome: 'success',
    assignee: userRef(userIds.klimovich),
    deadline: isoIn(-1),
    spentMinutes: 120,
    spentWithSubtasks: 120,
    hasResult: true,
  },
  {
    taskId: tid(12),
    number: 112,
    title: 'Уточнить анкеровку арматуры в узлах КЖ-14 и КЖ-18',
    stage: stageInProgress,
    outcome: null,
    assignee: userRef(userIds.matorin),
    deadline: isoIn(1),
    spentMinutes: 90,
    spentWithSubtasks: 90,
    hasResult: false,
  },
  {
    taskId: tid(13),
    number: 113,
    title: 'Проверить ведомость расхода стали по маркам',
    stage: stageNew,
    outcome: null,
    assignee: userRef(userIds.klevantovich),
    deadline: isoIn(3),
    spentMinutes: 0,
    spentWithSubtasks: 0,
    hasResult: false,
  },
];

const demoLetterAssignments: Record<string, LetterAssignments> = {
  [lid(3)]: {
    items: RESOLUTION_ASSIGNMENTS,
    closed: RESOLUTION_ASSIGNMENTS.filter((item) => item.outcome !== null).length,
    // Сумма часов видимых поручений вместе с подзадачами (как сервер).
    spentMinutes: RESOLUTION_ASSIGNMENTS.reduce((sum, item) => sum + item.spentWithSubtasks, 0),
  },
};

/** Поручения письма: по умолчанию пусто — «Поручений ещё нет». */
export function letterAssignmentsOf(letterId: string): LetterAssignments {
  return demoLetterAssignments[letterId] ?? { items: [], closed: 0, spentMinutes: 0 };
}
