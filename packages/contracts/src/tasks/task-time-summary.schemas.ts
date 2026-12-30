import { z } from 'zod';

/** Календарная дата работы, YYYY-MM-DD (день сотрудника, не момент). */
const summaryDateSchema = z.iso.date();

/** Максимальный диапазон дат в одном запросе сводки трудозатрат (#1855). */
export const TIME_SUMMARY_MAX_DAYS = 366;

/**
 * Query-параметры сводки трудозатрат сотрудника за период (`GET /tasks/time-entries/summary`, #1855).
 * Вынесены в отдельный модуль контрактов, чтобы не попадать в стартовый JS-бандл `@nodus/web`
 * при tree-shaking (используются только сервером и инструментами ИИ-ассистента).
 */
export const timeEntriesSummaryQuerySchema = z
  .object({
    /** Начало календарного периода включительно, YYYY-MM-DD. */
    from: summaryDateSchema,
    /** Конец календарного периода включительно, YYYY-MM-DD. */
    to: summaryDateSchema,
    /** Сотрудник (по умолчанию — текущий; чужой допускается только для подчинённых или при `task.view_all`). */
    userId: z.uuid().optional(),
    /** Опциональный фильтр по проекту (скрытый закрытый проект не раскрывается). */
    projectId: z.uuid().optional(),
    /** Сколько топ-задач вернуть (по убыванию списанных минут). */
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine((value) => value.from <= value.to, {
    message: 'Дата начала периода не может быть позже даты окончания',
  })
  .refine(
    (value) => {
      const start = Date.parse(`${value.from}T00:00:00Z`);
      const end = Date.parse(`${value.to}T00:00:00Z`);
      return (
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        end - start <= TIME_SUMMARY_MAX_DAYS * 86_400_000
      );
    },
    { message: `Период сводки трудозатрат не может превышать ${TIME_SUMMARY_MAX_DAYS} дней` },
  );
export type TimeEntriesSummaryQuery = z.infer<typeof timeEntriesSummaryQuerySchema>;

/** Строка сводки трудозатрат по одной видимой задаче (#1855). */
export const timeEntriesSummaryTaskSchema = z.object({
  taskId: z.uuid(),
  number: z.number().int(),
  title: z.string(),
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  minutes: z.number().int().min(0),
  entriesCount: z.number().int().min(1),
});
export type TimeEntriesSummaryTask = z.infer<typeof timeEntriesSummaryTaskSchema>;

/** Сводка закрытых и ручных трудозатрат сотрудника за период (#1855). */
export const timeEntriesSummarySchema = z.object({
  userId: z.uuid(),
  from: summaryDateSchema,
  to: summaryDateSchema,
  totalMinutes: z.number().int().min(0),
  totalEntries: z.number().int().min(0),
  tasksCount: z.number().int().min(0),
  byTask: z.array(timeEntriesSummaryTaskSchema),
});
export type TimeEntriesSummary = z.infer<typeof timeEntriesSummarySchema>;
