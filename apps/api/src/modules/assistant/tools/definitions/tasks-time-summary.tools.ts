import { z } from 'zod';
import { TIME_SUMMARY_MAX_DAYS, type TimeEntriesSummary } from '@nodus/contracts';

import { defineTool } from '../tool-definition.js';
import { asArray, asTyped, finalize, listBlock, str } from '../projections.js';
import { tasksMeta } from './meta/tasks.meta.js';

/**
 * Сводка трудозатрат сотрудника за период (`tasks.time_summary`, #1855).
 * Отвечает на «в какой задаче больше всего часов за месяц / неделю»,
 * «сколько часов я списал за период» за один read-вызов вместо перебора
 * карточек и циклов `tools.search`. Вынесено в отдельный файл по I5.
 */

const timeSummaryInput = z
  .object({
    /** Начало календарного периода включительно, YYYY-MM-DD. */
    from: z.iso.date(),
    /** Конец календарного периода включительно, YYYY-MM-DD (диапазон ≤ 366 дней). */
    to: z.iso.date(),
    /** Сотрудник (если не передан — текущий пользователь; чужой — только подчинённый или при `task.view_all`). */
    userId: z.uuid().optional(),
    /** Опциональный фильтр по проекту. */
    projectId: z.uuid().optional(),
    /** Сколько топ-задач показать по убыванию часов (по умолчанию 20). */
    limit: z.number().int().min(1).max(50).default(20),
  })
  .refine((v) => v.from <= v.to, {
    message: 'Дата начала периода не может быть позже даты окончания',
  })
  .refine(
    (v) => {
      const start = Date.parse(`${v.from}T00:00:00Z`);
      const end = Date.parse(`${v.to}T00:00:00Z`);
      return (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        end - start <= TIME_SUMMARY_MAX_DAYS * 86_400_000
      );
    },
    { message: `Период не может превышать ${TIME_SUMMARY_MAX_DAYS} дней` },
  );

/** Форматирует минуты в компактный вид «X ч Y мин» (или «Y мин»). */
function formatDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hours === 0) return `${mins} мин`;
  if (mins === 0) return `${hours} ч`;
  return `${hours} ч ${mins} мин`;
}

export const tasksTimeSummaryTool = defineTool({
  ...tasksMeta['tasks.time_summary'],
  id: 'tasks.time_summary',
  title: 'Задачи: сводка трудозатрат',
  description:
    'Сводка списанного времени сотрудника за период (from..to, YYYY-MM-DD): общая сумма часов/минут и топ видимых задач по убыванию трудозатрат. ' +
    'По умолчанию считает по текущему сотруднику; для другого сотрудника передай userId (доступно руководителю для подчинённых или при task.view_all).',
  keywords: [
    'трудозатраты',
    'сводка времени',
    'сколько часов',
    'больше всего часов',
    'списано времени',
    'за месяц',
    'за неделю',
    'time summary',
  ],
  module: 'tasks',
  kind: 'read',
  featureFlag: 'tasks',
  hot: false,
  input: timeSummaryInput,
  api: { method: 'GET', path: '/tasks/time-entries/summary' },
  build: (input) => ({
    path: '/tasks/time-entries/summary',
    query: {
      from: input.from,
      to: input.to,
      limit: String(input.limit),
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
  }),
  project: (data: TimeEntriesSummary) => {
    const summary = asTyped<TimeEntriesSummary>(data);
    if (!summary) return { text: 'Сводка трудозатрат недоступна' };
    const rows = asArray(summary.byTask)
      .map((raw) => {
        const item = asTyped<TimeEntriesSummary['byTask'][number]>(raw);
        if (!item || !str(item.taskId)) return null;
        const parts = [
          `№${item.number} «${item.title}»`,
          `${formatDuration(item.minutes)} (${item.minutes} мин, записей: ${item.entriesCount})`,
          item.projectName ? `проект «${item.projectName}»` : null,
          `id ${item.taskId}`,
        ];
        return parts.filter(Boolean).join(', ');
      })
      .filter((row): row is string => row !== null);
    const header = `Трудозатраты за ${summary.from}..${summary.to}: всего ${formatDuration(summary.totalMinutes)} (${summary.totalMinutes} мин), записей ${summary.totalEntries}, задач ${summary.tasksCount}`;
    if (rows.length === 0) {
      return { text: `${header}\nЗа выбранный период закрытых записей времени нет.` };
    }
    return {
      text: finalize(
        [
          header,
          listBlock('Топ задач по трудозатратам', rows, {
            total: summary.tasksCount,
            maxRows: 50,
          }),
        ].join('\n'),
      ),
    };
  },
});

export const tasksTimeSummaryTools = [tasksTimeSummaryTool];
